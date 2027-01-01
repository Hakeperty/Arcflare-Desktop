// ArcFlare desktop — main process.
//
// The window, the IPC surface the UI talks through, and a file protocol for
// showing generated images, meshes and audio. The renderer runs sandboxed with
// no Node access; everything it can do is listed in preload.js.

const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, nativeTheme, session } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { Readable } = require("stream");
const { parseRange, TYPES } = require("./range");

const eng = require("./engine");
const image = require("./image");
const remote = require("./remote")(eng);
const agents = require("./agent")(eng);
const savedSessions = require("./sessions");
const { writeExport } = require("./files");
const game = require("./game");
const arclab = require("./arclab");
const { applyPatch } = require("./settings");
const updater = require("./updater")({
  send: (ch, p) => send(ch, p),
  // On unless switched off in Settings; stored in the shared config.json.
  enabled: () => serve.loadConfig().desktopUpdates !== false,
});
const serve = require("arcflare/lib/serve");

const DEV_URL = process.env.ARCFLARE_DEV_URL;
let win = null;

// ------------------------------------------------------------ file access ----
//
// arcfile://local/?p=<path> — readable only if the app made it (studio
// folder, generator output) or the person picked it in a dialog. A renderer
// that can read any path is a renderer that can read ~/.ssh.

protocol.registerSchemesAsPrivileged([
  { scheme: "arcfile", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const granted = new Set();
function grant(p) { if (p) granted.add(path.resolve(p)); return p; }

function allowed(p) {
  if (typeof p !== "string" || !p) return false;
  const abs = path.resolve(p);
  if (granted.has(abs)) return true;
  // Compare real paths, so a symlink in the studio folder can't point outside it.
  let real;
  try { real = fs.realpathSync(abs); } catch { return false; }
  const roots = [eng.studioDir(), path.join(serve.HOME, "gen", "out")];
  return roots.some((r) => {
    let rr;
    try { rr = fs.realpathSync(r); } catch { return false; }
    return real === rr || real.startsWith(rr + path.sep);
  });
}

/** An input path from the renderer must be one the app may already read. */
function requireAllowed(p, what) {
  if (p == null || p === "") return;
  if (!allowed(p)) throw new Error(`choose the ${what} again (the app can only use files you picked or it made)`);
}

/** Only web links leave the app, so a page can't open file:, smb: or app-handler URLs. */
function openWeb(url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  shell.openExternal(u.toString());
  return true;
}

function fileFromUrl(u) {
  // arcfile://local/?p=<encoded absolute path>
  return new URL(u).searchParams.get("p") || "";
}

// ------------------------------------------------------------------ window ----

function createWindow() {
  nativeTheme.themeSource = "dark";
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#0b0b0a",
    title: "ArcFlare",
    show: false,
    // Our own title bar, with the OS's window controls kept (overlay on
    // Windows/Linux, traffic lights inset on macOS).
    titleBarStyle: "hidden",
    titleBarOverlay: process.platform === "darwin" ? undefined : { color: "#0b0b0a", symbolColor: "#a09d93", height: 36 },
    trafficLightPosition: { x: 14, y: 11 },
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  // Never leave the window invisible: if the page has not painted in a few
  // seconds, show it anyway so an error is visible rather than nothing at all.
  setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) win.show(); }, 4000);
  win.webContents.on("did-fail-load", (_e, code, desc, url) => console.error(`[load] ${code} ${desc} ${url}`));
  win.webContents.on("render-process-gone", (_e, d) => console.error(`[renderer] gone: ${d.reason}`));
  win.webContents.on("console-message", (e) => {
    const { level, message, lineNumber, sourceId } = e;
    if (level === "error" || level === "warning" || level === 3 || level === 2) console.error(`[page] ${message} (${sourceId}:${lineNumber})`);
  });
  // Links open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { openWeb(url); return { action: "deny" }; });
  // The app is one page: any navigation away from it is a link for the browser.
  const home = DEV_URL ? new URL(DEV_URL).origin : pathToFileURL(path.join(__dirname, "..", "dist", "index.html")).toString();
  win.webContents.on("will-navigate", (e, url) => {
    if (DEV_URL ? sameOrigin(url, home) : url.split(/[?#]/)[0] === home) return;
    e.preventDefault();
    openWeb(url);
  });
  if (DEV_URL) win.loadURL(DEV_URL);
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
}

function sameOrigin(url, origin) {
  try { return new URL(url).origin === origin; } catch { return false; }
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Engine events → renderer.
for (const ev of ["model:progress", "model:loaded", "model:unloaded", "chat:delta", "job:update", "rc:status", "rc:turn", "agent:item", "agent:delta", "agent:status", "project:thread"]) {
  eng.bus.on(ev, (p) => {
    if (ev === "job:update" && p.state === "done" && p.result && p.result.file) grant(p.result.file);
    send(ev, p);
  });
}

// --------------------------------------------------------------------- ipc ----

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e) {
      return { ok: false, error: e.message, log: e.log || null };
    }
  });
}

/** Which of ArcFlare's tools the agent gets, from the shared settings file. */
function agentTools(c) {
  try {
    const run = require("arcflare/lib/agent/run");
    if (typeof run.toolSwitches === "function") return run.toolSwitches(c);
  } catch { /* older engine */ }
  const machine = c.machine !== false;
  return { machine, desktop: machine, web: false };
}

handle("sys:info", () => eng.systemInfo());
require("./setup")(handle, eng); // first-run wizard: setup:state/find/folder/install/done

handle("settings:get", () => {
  const c = serve.loadConfig();
  return {
    llamaServer: c.llamaServer || "",
    memoryProfile: c.memoryProfile || serve.DEFAULT_PROFILE,
    studioVram: c.studioVram || "auto",
    sdcpp: c.sdcpp || "",
    imageModelsDir: c.imageModelsDir || "",
    comfyUrl: c.comfyUrl || "http://127.0.0.1:8188",
    genPython: c.genPython || "",
    arcproof: c.arcproof || "",
    arclab: c.arclab || "",
    stopServerOnQuit: c.stopServerOnQuit !== false,
    desktopUpdates: c.desktopUpdates !== false,
    // The agent's three tool switches. The CLI reads and writes the same three
    // (arcflare mcp enable|disable [desktop|web]), so the two never disagree.
    tools: agentTools(c),
    arc: c.arc || null,
  };
});
handle("settings:set", (patch) => {
  serve.saveConfig(applyPatch(serve.loadConfig(), patch, serve.MEMORY_PROFILES));
  return true;
});

handle("models:list", () => eng.listModels());
handle("models:load", (id, opts) => eng.loadModel(id, opts));
handle("models:unload", () => eng.unloadModel());

handle("chat:send", (requestId, payload) => eng.chat(requestId, payload));
handle("chat:stop", (requestId) => eng.stopChat(requestId));

// Updates (see updater.js).
handle("update:status", () => updater.status());
handle("update:check", () => updater.check());
handle("update:install", () => updater.install());

// Control from your phone (see remote.js).
handle("rc:start", () => remote.start());
handle("rc:stop", () => remote.stop());
handle("rc:status", () => remote.status());
handle("rc:say", (text) => remote.say(text));
handle("rc:clear", () => remote.clear());

// The coding agent, on a folder the person picked (see agent.js).
// Folders picked for the agent are remembered, so they reopen without the
// dialog after a restart; anything else has to come through the picker.
const RECENT = path.join(serve.HOME, "desktop-agent-folders.json");
function recentFolders(file = RECENT) { try { return JSON.parse(fs.readFileSync(file, "utf8")).filter((x) => typeof x === "string"); } catch { return []; } }
function rememberFolder(dir, file = RECENT) {
  const list = [dir, ...recentFolders(file).filter((f) => f !== dir)].slice(0, 8);
  try { fs.mkdirSync(serve.HOME, { recursive: true }); fs.writeFileSync(file, JSON.stringify(list, null, 2)); } catch { /* not fatal */ }
}
handle("agent:recent", () => recentFolders().filter((f) => fs.existsSync(f)));
function agentFolder(folder) {
  const dir = path.resolve(String(folder || ""));
  if (!granted.has(dir) && !recentFolders().includes(dir)) throw new Error("pick the folder with the folder button");
  return dir;
}
handle("agent:open", (folder, opts) => {
  const dir = agentFolder(folder);
  const r = agents.open(dir, opts || {});
  rememberFolder(dir);
  return r;
});
// Every session on this computer, read-only: the app's live ones, then the saved
// command-line and phone ones (see sessions.js; the renderer sends no paths).
handle("sessions:list", async () => {
  const live = agents.list().map((l) => {
    const s = agents.state(l.sessionId);
    const first = s.items.find((i) => i.kind === "user");
    return { source: "app", id: l.sessionId, title: first ? String(first.text).replace(/\s+/g, " ").slice(0, 120) : "", folder: l.folder, model: s.model, updated: new Date().toISOString() };
  });
  return [...live, ...(await savedSessions.list(serve.HOME))];
});
handle("sessions:read", (source, id) => savedSessions.read(serve.HOME, source, id));
handle("agent:state", (id) => agents.state(id));
handle("agent:list", () => agents.list());
handle("agent:send", (id, text) => agents.send(id, text));
handle("agent:stop", (id) => agents.stop(id));
handle("agent:answer", (id, approvalId, allow, always) => agents.answer(id, approvalId, allow, always));
handle("agent:auto", (id, on) => agents.setAuto(id, on));
handle("agent:clear", (id) => agents.clear(id));
handle("agent:close", (id) => agents.close(id));

// Projects: a main chat whose messages become threads that take turns (see projects.js).
const projects = require("./projects")(eng, agents, { file: path.join(serve.HOME, "desktop-projects.json"), tools: () => agentTools(serve.loadConfig()) });
handle("projects:list", () => projects.list());
handle("projects:save", (id, p = {}) => {
  // A folder the project has already was picked for it earlier.
  const had = id && projects.list().projects.some((x) => x.id === id && x.folder === p.folder);
  return projects.save(id, { ...p, folder: p.folder ? (had ? p.folder : agentFolder(p.folder)) : null });
});
handle("projects:remove", (id) => projects.remove(id));
handle("projects:post", (id, text) => projects.post(id, text));
handle("projects:reply", (id, thread, text) => projects.reply(id, thread, text));
handle("projects:mark", (id, thread, message, mark) => projects.mark(id, thread, message, mark));
handle("projects:seen", (id, thread) => projects.seen(id, thread));
handle("projects:done", (id, thread, on) => projects.done(id, thread, on));
handle("projects:stop", (id, thread) => projects.stop(id, thread));
handle("projects:again", (id, thread) => projects.again(id, thread));
handle("projects:answer", (id, thread, approval, decision) => projects.answer(id, thread, approval, decision));

handle("edit:plan", (req) => eng.planEdit(req));

handle("gen:status", () => eng.genStatus());
handle("gen:setup", (id, opts = {}) => {
  requireAllowed(opts.torchFrom, "Python to borrow torch from"); // the CLI runs it
  return eng.genSetup(id, opts);
});
// Inputs must already be readable (picked or made by the app); passing a path
// here never grants it. Output always lands in the studio folder.
handle("gen:3d", (opts = {}) => {
  requireAllowed(opts.image, "image");
  return eng.generate3d({ ...opts, out: undefined });
});
handle("gen:tts", (opts = {}) => {
  requireAllowed(opts.ref, "reference audio");
  return eng.speak({ ...opts, out: undefined });
});

handle("gen:video", (opts = {}) => {
  requireAllowed(opts.image, "starting picture");
  // Only these reach the engine: the size and frame count stay at each model's own defaults.
  return eng.video({ model: String(opts.model || ""), prompt: String(opts.prompt || ""), image: opts.image, out: undefined });
});

handle("image:models", () => image.listImageModels(serve.loadConfig()));
handle("image:generate", (opts = {}) => {
  const c = serve.loadConfig();
  requireAllowed(opts.initImage, "starting image");
  image.checkSeed(opts.seed);
  if (opts.backend === "engine") {
    return eng.picture({ model: String(opts.model || ""), prompt: String(opts.prompt || ""), size: `${opts.width}x${opts.height}`, seed: opts.seed });
  }
  if (opts.backend === "comfy") requireAllowed(opts.workflow, "workflow");
  else if (!image.listImageModels(c).models.some((m) => m.path === opts.model) && !allowed(opts.model)) {
    throw new Error("pick an image model from the list");
  }
  const out = eng.stamp("image", "png");
  const needGb = opts.lowVram ? 2 : 6;
  if (opts.backend === "comfy") {
    if (!opts.workflow) throw new Error("pick a ComfyUI workflow (API format .json)");
    return eng.studioJob("image", "Image · ComfyUI", (o) => image.comfyRun(c.comfyUrl || "http://127.0.0.1:8188",
      opts.workflow, { prompt: opts.prompt, negative: opts.negative || "", seed: opts.seed ?? Math.floor(Math.random() * 2 ** 31) },
      out, o), 0);
  }
  return eng.studioJob("image", `Image · ${path.basename(opts.model || "")}`, (o) => image.sdGenerate(c, { ...opts, out }, o), needGb);
});
handle("comfy:status", () => image.comfyStatus(serve.loadConfig().comfyUrl || "http://127.0.0.1:8188"));

// The game tab, on a folder the person picked (see game.js). As for the agent, picked folders are remembered.
const GAMES = path.join(serve.HOME, "desktop-game-folders.json");
function gameFolder(folder) {
  const dir = path.resolve(String(folder || ""));
  if (!granted.has(dir) && !recentFolders(GAMES).includes(dir)) throw new Error("pick the folder with the folder button");
  return dir;
}
function compiler() {
  const p = game.findCompiler(serve.loadConfig(), serve.HOME);
  if (!p) throw new Error(arcproof.missing());
  return p;
}
const arcproof = require("./arcproof")({ eng, home: serve.HOME, cfg: serve.loadConfig, 
  enabled: () => { const c = serve.loadConfig(); return c.desktopUpdates !== false && !require("arcflare/lib/update").disabled(c); } });
handle("arcproof:state", (asked) => arcproof.state(asked));
handle("arcproof:install", () => arcproof.install());
handle("arcproof:offer", (text, cwd) => arcproof.offer(text, cwd));
handle("game:recent", () => recentFolders(GAMES).filter((f) => fs.existsSync(f)));
handle("game:open", (folder) => {
  const r = game.readGame(gameFolder(folder));
  rememberFolder(r.folder, GAMES);
  return r;
});
handle("game:make", (folder, kind) => game.makeGame(gameFolder(folder), kind));
handle("game:write", (folder, name, text, before) => game.writeGame(gameFolder(folder), name, text, before));
handle("game:check", (folder) => {
  const dir = gameFolder(folder), arc = compiler();
  return eng.studioJob("game", `Check · ${path.basename(dir)}`, (o) => { o.onEvent({ event: "stage", stage: "proving" }); return game.check(arc, dir, o.signal); }, null);
});
handle("game:play", (folder, level) => {
  const dir = gameFolder(folder), arc = compiler();
  return eng.studioJob("game", `Play · ${path.basename(dir)}`, (o) => game.play(arc, dir, level, o.signal, (stage) => o.onEvent({ event: "stage", stage })), null);
});

// The flow's circuit check (see arclab.js).
handle("arclab:check", (text) => {
  const folder = arclab.findArcLab(serve.loadConfig());
  return eng.studioJob("board", "Check circuit · ArcLab", (o) => {
    o.onEvent({ event: "stage", stage: "checking the circuit" });
    return arclab.check(folder, text, eng.stamp("board", "tsx"), o.signal);
  }, null);
});

handle("jobs:list", () => eng.jobs());
handle("jobs:cancel", (id) => eng.cancelJob(id));

handle("arcs:list", (refresh) => eng.arcList(refresh));
handle("arcs:use", (id) => eng.arcUse(id));
handle("arcs:install", (id, accept) => eng.arcInstall(id, accept));

handle("store:list", (refresh) => eng.storeList(refresh));
handle("store:skillAdd", (id) => eng.storeSkillAdd(id));
handle("store:skillRemove", (id) => eng.storeSkillRemove(id));
handle("skills:list", () => eng.skillsList());
handle("skills:set", (name, on) => eng.skillSet(name, on));
handle("store:mcpAdd", (id, extra, accept) => eng.storeMcpAdd(id, extra, accept));
handle("store:mcpRemove", (id) => eng.storeMcpRemove(id));

handle("hub:catalogue", (refresh) => eng.hubCatalogue(refresh));
handle("hub:install", (slug, accept) => eng.hubInstall(slug, accept));

handle("harness:list", () => eng.harnessList());
handle("harness:launch", (id, modelId) => eng.launchHarness(id, modelId));

handle("files:pick", async (opts = {}) => {
  const r = await dialog.showOpenDialog(win, {
    properties: [opts.directory ? "openDirectory" : "openFile"],
    filters: opts.filters || [],
    title: opts.title,
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return grant(r.filePaths[0]);
});
handle("files:saveAs", async (src, opts = {}) => {
  if (!allowed(src)) throw new Error("not a file this app created or opened");
  const r = await dialog.showSaveDialog(win, { defaultPath: path.basename(src), filters: opts.filters || [] });
  if (r.canceled || !r.filePath) return null;
  fs.copyFileSync(src, r.filePath);
  return r.filePath;
});
handle("files:writeBytes", (name, bytes) => {
  // For edited meshes: the renderer exports a .glb; it lands in the studio folder.
  return grant(writeExport(eng.studioDir(), name, bytes));
});
handle("files:reveal", (p) => { if (allowed(p)) shell.showItemInFolder(path.resolve(p)); return true; });
handle("files:openStudio", () => shell.openPath(eng.studioDir()));
handle("files:list", (kind) => {
  const ext = { image: /\.(png|jpe?g|webp)$/i, mesh: /\.glb$/i, audio: /\.wav$/i, video: /\.mp4$/i }[kind] || /.*/;
  const dir = eng.studioDir();
  return fs.readdirSync(dir)
    .filter((f) => ext.test(f))
    .flatMap((f) => {
      const p = path.join(dir, f);
      // A file deleted between the listing and here is skipped, not a failed listing.
      try { const st = fs.statSync(p); return [{ path: p, name: f, bytes: st.size, mtime: st.mtimeMs }]; } catch { return []; }
    })
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 200);
});
handle("open:external", (url) => {
  if (!openWeb(url)) throw new Error("only web links");
  return true;
});

// --------------------------------------------------------------- lifecycle ----

app.whenReady().then(() => {
  protocol.handle("arcfile", (req) => {
    const p = fileFromUrl(req.url);
    // One stat, so a file removed between a check and the read cannot throw here.
    const st = allowed(p) ? fs.statSync(p, { throwIfNoEntry: false }) : null;
    if (!st) return new Response("not allowed", { status: 403 });
    // net.fetch drops Range for file: URLs, and a <video> cannot seek without 206 replies.
    const size = st.size;
    const r = parseRange(req.headers.get("range"), size);
    if (!r) return net.fetch(pathToFileURL(p).toString());
    if (r === "bad") return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(p, r)), { status: 206, headers: {
      "Content-Type": TYPES[path.extname(p).toLowerCase()] || "application/octet-stream",
      "Content-Length": String(r.end - r.start + 1), "Content-Range": `bytes ${r.start}-${r.end}/${size}`, "Accept-Ranges": "bytes" } });
  });
  // Electron grants every permission by default; the page only needs to copy text.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === "clipboard-sanitized-write"));
  createWindow();
  updater.start();
  // macOS keeps the app running with no window; closing it stopped the update checks, so start them again.
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) { createWindow(); updater.start(); } });
});

app.on("window-all-closed", () => {
  updater.stop();
  // A new window has no way back to a session of the agent screen, so they end with the window.
  agents.shutdown({ threads: false });
  // macOS keeps the app running with no window: phone control, studio jobs, project
  // threads and the model keep going, and a reopened window picks them up. Quit stops them.
  if (process.platform === "darwin") return;
  projects.shutdown();
  agents.shutdown();
  remote.shutdown();
  // llama-server is started detached so the CLI can share it; the app stops it
  // on quit unless the person chose to keep it (Settings).
  eng.shutdown({ stopServer: serve.loadConfig().stopServerOnQuit !== false });
  app.quit();
});

app.on("before-quit", () => {
  projects.shutdown();
  remote.shutdown();
  agents.shutdown();
  eng.shutdown({ stopServer: serve.loadConfig().stopServerOnQuit !== false });
});
