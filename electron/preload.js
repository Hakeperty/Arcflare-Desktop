// The whole surface the UI has: invoke a named channel, listen to a named
// event. Nothing else from Node or Electron reaches the page.

const { contextBridge, ipcRenderer } = require("electron");

const CHANNELS = new Set([
  "sys:info", "settings:get", "settings:set",
  "setup:state", "setup:find", "setup:folder", "setup:install", "setup:done",
  "models:list", "models:load", "models:unload",
  "chat:send", "chat:stop", "edit:plan",
  "rc:start", "rc:stop", "rc:status", "rc:say", "rc:clear",
  "agent:open", "agent:recent", "agent:state", "agent:list", "agent:send", "agent:stop", "agent:answer", "agent:auto", "agent:clear", "agent:close",
  "projects:list", "projects:save", "projects:remove", "projects:post", "projects:reply", "projects:mark", "projects:seen", "projects:done",
  "projects:stop", "projects:again", "projects:answer",
  "sessions:list", "sessions:read",
  "update:status", "update:check", "update:install",
  "gen:status", "gen:setup", "gen:3d", "gen:tts", "gen:video",
  "image:models", "image:generate", "comfy:status",
  "jobs:list", "jobs:cancel",
  "game:recent", "game:open", "game:make", "game:write", "game:check", "game:play",
  "arclab:check",
  "arcproof:state", "arcproof:install", "arcproof:offer",
  "hub:catalogue", "hub:install",
  "arcs:list", "arcs:use", "arcs:install",
  "store:list", "store:skillAdd", "store:skillRemove", "store:mcpAdd", "store:mcpRemove", "skills:list", "skills:set",
  "harness:list", "harness:launch",
  "files:pick", "files:saveAs", "files:writeBytes", "files:reveal", "files:openStudio", "files:list",
  "open:external",
]);
const EVENTS = new Set(["model:progress", "model:loaded", "model:unloaded", "chat:delta", "job:update", "rc:status", "rc:turn", "update:status", "agent:item", "agent:delta", "agent:status", "project:thread"]);

contextBridge.exposeInMainWorld("arc", {
  platform: process.platform,
  invoke(channel, ...args) {
    if (!CHANNELS.has(channel)) return Promise.reject(new Error(`unknown channel ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  },
  on(event, fn) {
    if (!EVENTS.has(event)) throw new Error(`unknown event ${event}`);
    const listener = (_e, payload) => fn(payload);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
});
