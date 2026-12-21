"""Run with Python, playwright, aiohttp and Chromium. No Foundry server or external network."""
import asyncio, shutil, os
from aiohttp import web
from pathlib import Path
from urllib.parse import unquote, urlparse
from playwright.async_api import async_playwright

root = Path(__file__).resolve().parents[1]
async def main():
    app = web.Application()
    app.router.add_static('/assets/', root/'assets')
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner,"127.0.0.1",0)
    await site.start()
    base = f"http://127.0.0.1:{runner.addresses[0][1]}/"
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"), args=["--no-sandbox"])
        errors=[]
        async def client(slow):
            page = await browser.new_page()
            page.on("console", lambda m: print(m.type,m.text[:320]) if m.type in ["error","warning"] else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            async def serve(route):
                path=unquote(urlparse(route.request.url).path).lstrip('/')
                if not path:
                    return await route.fulfill(content_type="text/html",body="<html><body></body></html>")
                if path.startswith('modules/screens-and-pause/'):
                    path=path[len('modules/screens-and-pause/'):]
                file=(root/path).resolve()
                if not file.is_relative_to(root) or not file.is_file():
                    return await route.abort()
                if path=="scripts/transitions/main.js":
                    return await route.fulfill(content_type="text/javascript",body=file.read_text()+"\nexport {beginLocalTransition, completeLocalActivation, initializeStartupTransition};")
                if slow and path.endswith('brush-full.svg'):
                    await asyncio.sleep(1.7)
                if path.endswith(".webm"):
                    return await route.continue_()
                await route.fulfill(path=file)
            await page.route("**/*",serve)
            await page.goto(base)
            await page.evaluate("""async slow=>{
              document.addEventListener("error",e=>console.warn(e.target.src,e.target.error?.message),true);
              window.events={}; window.Hooks={once(){},on:(k,f)=>events[k]=f};
              window.canvas={scene:{id:"A"},ready:false};
              window.foundry={applications:{api:{ApplicationV2:class{},HandlebarsApplicationMixin:c=>c}},
                utils:{deepClone:o=>structuredClone(o),mergeObject:(a,b)=>Object.assign(a,b),randomID:()=>"id"}};
              const config=structuredClone((await import('/scripts/pause/defaults.js')).DEFAULT_CONFIG);
              config.text.font={family:"Arial",source:"local",size:32};
              config.text.sync=false;
              config.textBackground.enabled=true;
              config.backgroundImage.source='/assets/background%20image/desert.webp';
              config.media.source='/assets/main_media/1.webm';
              window.game={settings:{get:(m,k)=>k==="config"?config:k==="transitionType"?"custom:fade-through-black":"all"},paused:false,user:{isGM:!slow},modules:new Map()};
              const render=await import('/scripts/pause/render.js');
              window.frames=[]; window.cfg=config; window.starts=0; window.painted=false;
              const pause={...render,createCompositionSnapshot:async()=>{
                await new Promise(resolve=>window.release=resolve);return null;
              },playTransitionCompositionEntrance:async()=>{
                const c=document.querySelector(".ap-brush-canvas");
                painted=c.width>0 && c.getContext("2d").getImageData(0,0,c.width,c.height).data.some(x=>x);
                frames.push([document.querySelector(".ap-background-current img")?.naturalWidth,
                  ...[...document.querySelectorAll(".ap-media video")].map(v=>v.readyState),performance.now()-window.t0]);
                starts++;render.setTransitionCompositionOpacity(1);
              },playTransitionCompositionExit:async()=>{}};
              game.modules.set('screens-and-pause',{active:true,api:{pause}});
              window.gst=await import('/scripts/transitions/main.js');
              window.cover=()=>document.getElementById('global-scene-transitions-blackout').style.display;
              window.opts={transactionId:"ab",targetSceneId:"B",fadeOutMs:0,fadeInMs:0,
                pauseTransfers:{text:true,textBackground:true,mainMedia:true,backgroundImage:true}};
              await gst.beginLocalTransition(opts);
              window.ready=id=>events.canvasReady({scene:{id}});
            }""",slow)
            return page
        fast,slow=await asyncio.gather(client(False),client(True))
        await fast.evaluate('()=>{window.done=ready("B")}')
        await slow.evaluate('()=>ready("A")')
        await slow.evaluate('()=>gst.completeLocalActivation(opts)')
        await asyncio.sleep(.2)
        assert await fast.evaluate('cover()')=='block'
        for page in [fast,slow]: await page.evaluate('window.t0=performance.now();release()')
        await asyncio.sleep(1.2)
        assert await slow.evaluate('[cover(),starts]')==['block',0]
        await fast.wait_for_function('cover()==="none"',timeout=22000)
        print(await fast.evaluate("frames"),errors,flush=True)
        assert await fast.evaluate('[starts,painted]')==[1,True]
        await slow.wait_for_function('starts>0',timeout=22000)
        assert await slow.evaluate('[cover(),starts,painted]')==['block',1,True]
        print(await slow.evaluate('frames'))
        await slow.evaluate('ready("B")')
        assert await slow.evaluate('cover()')=='none'
        for page in [fast,slow]:
            frame, = await page.evaluate("frames")
            width,primary,shadow,elapsed=frame
            assert width==2048 and min(primary,shadow)>=2,frame
            if page is slow: assert elapsed>=1650
        # On entry the canvas can already be ready before the media list.
        await fast.evaluate("""async()=>{
            cfg.media.source=""; cfg.backgroundImage.source="";
            canvas.ready=true;
            await gst.initializeStartupTransition();
        }""")
        await asyncio.sleep(.2)
        assert await fast.evaluate('[cover(),starts]')==['block',1]
        await fast.evaluate('release()')
        await fast.wait_for_function('cover()==="none"',timeout=5000)
        assert await fast.evaluate("[starts,painted]")==[2,True]
        assert not errors, errors
        print("PASS independent clients, early canvas, delayed SVG, mismatched scene, activation and blackout")
        await browser.close()
    await runner.cleanup()

if __name__=="__main__":
    asyncio.run(main())
