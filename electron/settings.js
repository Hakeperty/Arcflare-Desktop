// What the renderer may change in the shared config.json, checked here so it can be tested without Electron.

const STRINGS = ["llamaServer", "memoryProfile", "studioVram", "sdcpp", "imageModelsDir", "comfyUrl", "genPython", "arcproof", "arclab"];
const FLAGS = ["stopServerOnQuit", "desktopUpdates", "setupDone", "machine", "desktop", "web"];
const CHOICES = { studioVram: ["auto", "keep"] };

/** Apply a settings patch to config c (in place); unknown keys are ignored, bad values throw. */
function applyPatch(c, patch, profiles) {
  if (patch != null && (typeof patch !== "object" || Array.isArray(patch))) throw new Error("settings must be an object");
  const choices = { ...CHOICES, memoryProfile: Object.keys(profiles) };
  for (const [k, v] of Object.entries(patch || {})) {
    if (STRINGS.includes(k)) {
      if (typeof v !== "string") throw new Error(`${k} must be text`);
      // A stored value the form sends back unchanged is let through, so one odd entry cannot block saving the rest.
      if (choices[k] && v !== c[k] && !choices[k].includes(v)) throw new Error(`${k} must be one of: ${choices[k].join(", ")}`);
      if (k === "comfyUrl" && v && !/^https?:\/\/[^\s]+$/i.test(v)) throw new Error("the ComfyUI address must start with http:// or https://");
      c[k] = v;
    } else if (FLAGS.includes(k)) {
      if (typeof v !== "boolean") throw new Error(`${k} must be on or off`);
      c[k] = v;
    }
  }
  return c;
}

module.exports = { applyPatch };
