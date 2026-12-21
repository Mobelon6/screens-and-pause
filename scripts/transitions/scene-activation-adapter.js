/**
 * Classify a world activation before Scene.view/canvasTearDown when v14 exposes
 * that edge. The protected core method is confined to this one compatibility
 * adapter; a public updateScene hook remains available if the method changes.
 */
export function installSceneActivationClassifier(markActivation) {
  const SceneClass = foundry?.documents?.Scene;
  const prototype = SceneClass?.prototype;
  const original = prototype?._onActivate;
  let coreInstalled = false;
  let lastCoreActivation = null;

  if (typeof original === "function") {
    try {
      if (original.__screensAndPauseActivationWrapped) {
        coreInstalled = true;
      } else {
        function onActivate(active, operation) {
          if (active && this?.id && canvas?.scene?.id !== this.id) {
            lastCoreActivation = { id: this.id, at: Date.now() };
            markActivation(this.id);
          }
          return original.call(this, active, operation);
        }
        onActivate.__screensAndPauseActivationWrapped = true;
        onActivate.__screensAndPauseOriginal = original;
        prototype._onActivate = onActivate;
        coreInstalled = prototype._onActivate === onActivate;
      }
    } catch (error) {
      console.warn("screens-and-pause | Scene activation adapter unavailable", error);
    }
  }

  // This public hook also covers a core method which still exists but has
  // stopped invoking the protected callback. Ignore a duplicate notification.
  Hooks.on("updateScene", (scene, changes) => {
    if (changes?.active !== true || !scene?.id) return;
    if (lastCoreActivation?.id === scene.id && Date.now() - lastCoreActivation.at < 10000) {
      lastCoreActivation = null;
      return;
    }
    if (canvas?.scene?.id !== scene.id) markActivation(scene.id);
  });
  return coreInstalled ? "core-adapter-with-hook" : "updateScene-fallback";
}
