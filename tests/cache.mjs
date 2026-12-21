import assert from "node:assert/strict";
import {resolveSource, clearSourceCache} from "../scripts/pause/source.js";
import {preloadVisualSource, clearVisualSourceCache, isVisualSourceWarm} from "../scripts/pause/resource-cache.js";

const requests = [];
globalThis.foundry = {applications:{apps:{FilePicker:{
  browse: () => new Promise(resolve => requests.push(resolve))
}}}};
const cfg = {source:"images/*"};
const old = resolveSource(cfg);
clearSourceCache();
const current = resolveSource(cfg);
requests[1]({files:["new.webp"]});
await current;
requests[0]({files:["old.webp"]});
await old;
assert.deepEqual((await resolveSource(cfg)).files, ["new.webp"]);

const images = [];
globalThis.HTMLVideoElement = class {};
globalThis.Image = class extends EventTarget {
  constructor() {super(); images.push(this);}
  naturalWidth = 100;
};
const load = () => preloadVisualSource("test.webp");
const failed = load();
images[0].dispatchEvent(new Event("error"));
assert.equal(await failed,false);
const prior = load();
assert.equal(images.length,2);
clearVisualSourceCache();
const fresh = load();
assert.equal(load(),fresh);
images[1].dispatchEvent(new Event("load"));
assert.equal(await prior,false);
assert.equal(isVisualSourceWarm("test.webp"),false);
images[2].dispatchEvent(new Event("load"));
assert.equal(await fresh,true);
assert.equal(isVisualSourceWarm("test.webp"),true);
console.log("PASS stale folder and asset requests, retry, shared preload");
