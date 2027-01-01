// npm run test:smoke — launch the built app and visit every view.
//
// Drives the real Electron app over the Chrome DevTools Protocol (Node's
// built-in WebSocket; no Playwright). For each view: click it in the sidebar,
// check the title bar says so and the view rendered, and fail on any uncaught
// exception, console error, or the renderer going away. Works with no model
// and no llama.cpp: the app runs against a throwaway ARCFLARE_HOME and home
// folder, so it never sees or touches the real ~/.arcflare.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { fakeRelease } from "./_arcproof-release.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const electronBin = createRequire(import.meta.url)("electron");
const TIMEOUT = Number(process.env.SMOKE_TIMEOUT_MS || 120000);

if (!existsSync(join(root, "dist", "index.html"))) {
  console.error("dist/ is missing: run `npx vite build` first (npm run test:smoke does).");
  process.exit(1);
}

// ------------------------------------------------------------- sandbox ----

const tmp = mkdtempSync(join(tmpdir(), "arcflare-smoke-"));
const home = join(tmp, "home");
const arcHome = join(tmp, "arcflare");
for (const d of [home, arcHome, join(tmp, "appdata"), join(tmp, "config")]) mkdirSync(d, { recursive: true });
// First-run setup already done, so the welcome flow doesn't cover the views.
writeFileSync(join(arcHome, "config.json"), JSON.stringify({ setupDone: true }));
// An empty folder that was picked for a game before, so the game tab can be used without a file dialog.
const gameDir = join(tmp, "my-game");
mkdirSync(gameDir);
writeFileSync(join(arcHome, "desktop-game-folders.json"), JSON.stringify([gameDir]));

const env = {
  ...process.env,
  ARCFLARE_HOME: arcHome,
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(tmp, "appdata"),
  XDG_CONFIG_HOME: join(tmp, "config"),
  ARCFLARE_NO_UPDATE_CHECK: "1",
  ELECTRON_ENABLE_LOGGING: "1",
};
delete env.ARCFLARE_FORCE_SETUP;
delete env.ARCFLARE_DEV_URL;
delete env.ELECTRON_RUN_AS_NODE;

// ArcProof comes from a stand-in for GitHub's releases.
const hub = await fakeRelease();
hub.set("0.1.0");
const preload = join(tmp, "arcproof-source.cjs");
writeFileSync(preload, `require(${JSON.stringify(createRequire(import.meta.url).resolve("arcflare/lib/arcproof-install"))}).SOURCE.api = ${JSON.stringify(hub.api)};`);

const args = ["-r", preload, ".", "--remote-debugging-port=0", `--user-data-dir=${join(tmp, "userdata")}`];
if (process.platform === "linux") args.push("--no-sandbox", "--disable-gpu");

// ------------------------------------------------------------- launch ----

const problems = [];
const mainLog = [];
const app = spawn(electronBin, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });

let wsUrlResolve;
const devtools = new Promise((r) => { wsUrlResolve = r; });
const onOutput = (chunk) => {
  for (const line of String(chunk).split(/\r?\n/)) {
    if (!line.trim()) continue;
    mainLog.push(line);
    const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(line);
    if (m) wsUrlResolve(m[1]);
    // main.js reports page errors, failed loads and renderer crashes on stderr.
    if (/^\[(page|load|renderer)\]/.test(line)) problems.push(`main process: ${line}`);
    if (/Uncaught|UnhandledPromiseRejection|Error: Cannot find module/.test(line)) problems.push(`main process: ${line}`);
  }
};
app.stdout.on("data", onOutput);
app.stderr.on("data", onOutput);
app.on("exit", (code) => { if (!finished) problems.push(`app exited early (code ${code})`); });

let finished = false;
let ws;

function killApp() {
  if (app.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
  else app.kill("SIGKILL");
}

const deadline = setTimeout(() => {
  console.error(`smoke test timed out after ${TIMEOUT} ms`);
  console.error(mainLog.slice(-30).join("\n"));
  killApp();
  process.exit(1);
}, TIMEOUT);

// ---------------------------------------------------------------- CDP ----

let nextId = 0;
const waiting = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  waiting.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`page threw: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ""}`);
  return r.result?.value;
}
async function until(expression, what, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await evaluate(expression).catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(150);
  }
}

async function connect() {
  const browserWs = await Promise.race([devtools, sleep(30000).then(() => null)]);
  if (!browserWs) throw new Error("the app never opened a DevTools port");
  const port = new URL(browserWs).port;
  // The page target appears once the window has loaded dist/index.html.
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      page = targets.find((t) => t.type === "page" && /index\.html/.test(t.url));
    } catch { /* not up yet */ }
    if (!page) await sleep(200);
  }
  if (!page) throw new Error("no app window appeared");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", j, { once: true }); });
  ws.addEventListener("message", (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) {
      const w = waiting.get(d.id);
      waiting.delete(d.id);
      if (d.error) w.reject(new Error(d.error.message)); else w.resolve(d.result);
      return;
    }
    if (d.method === "Runtime.exceptionThrown") {
      const e = d.params.exceptionDetails;
      problems.push(`uncaught: ${e.exception?.description ?? e.text}`);
    } else if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") {
      problems.push(`console.error: ${d.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
    } else if (d.method === "Log.entryAdded" && d.params.entry.level === "error") {
      problems.push(`log error: ${d.params.entry.text} ${d.params.entry.url ?? ""}`);
    } else if (d.method === "Inspector.targetCrashed") {
      problems.push("renderer crashed");
    }
  });
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Inspector.enable").catch(() => {});
}

// --------------------------------------------------------------- views ----

const VIEWS = ["home", "chat", "projects", "agent", "studio", "models", "harnesses", "jobs", "settings"];
const STUDIO_TABS = ["image", "3d model", "speech", "video", "flow", "game"];
const results = [];

const clickNav = (label) => evaluate(`(() => {
  const b = [...document.querySelectorAll(".sidebar .nav")].find((x) => x.textContent.replace(/\\^\\d|⌘\\d/, "").trim().replace(/^\\//, "").trim().startsWith(${JSON.stringify(label)}));
  if (!b) return false;
  b.click();
  return true;
})()`);

const viewOk = (label) => `(() => {
  const app = document.querySelector(".app");
  const title = document.querySelector(".titlebar");
  const main = document.querySelector("main.main");
  return !!app && !!title && title.textContent.includes("// " + ${JSON.stringify(label)}) && !!main && main.innerText.trim().length > 20;
})()`;

async function checkView(label) {
  const before = problems.length;
  if (!(await clickNav(label))) throw new Error(`no sidebar entry for "${label}"`);
  await until(viewOk(label), `the ${label} view`);
  await sleep(400); // let effects run and first IPC calls settle
  if (!(await evaluate(viewOk(label)))) throw new Error(`${label} view disappeared after rendering`);
  const errs = problems.slice(before);
  results.push({ name: label, ok: errs.length === 0, errs });
  // A numbered page eyebrow ("[ 07 ]") is the view's sidebar shortcut; a stale one points at the wrong key.
  const nums = await evaluate(`(() => {
    const nav = [...document.querySelectorAll(".sidebar .nav")].find((x) => x.textContent.replace(/\\^\\d|⌘\\d/, "").trim().replace(/^\\//, "").trim().startsWith(${JSON.stringify(label)}));
    const eyebrow = document.querySelector("main .view-head")?.textContent.match(/^\\[\\s*(\\d+)\\s*\\]/);
    return eyebrow ? [Number(eyebrow[1]), Number(nav.querySelector(".k").textContent.replace(/\\D/g, ""))] : null;
  })()`);
  if (nums && nums[0] !== 0) {
    const ok = nums[0] === nums[1];
    results.push({ name: `${label} page number matches its shortcut`, ok, errs: ok ? [] : [`page says ${nums[0]}, shortcut is ${nums[1]}`] });
  }
}

async function checkStudioTab(tab) {
  const before = problems.length;
  const clicked = await evaluate(`(() => {
    const t = [...document.querySelectorAll("main .tab")].find((x) => x.textContent.trim().toLowerCase() === ${JSON.stringify(tab)});
    if (!t) return false;
    t.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`no studio tab "${tab}"`);
  await until(`(() => { const t = [...document.querySelectorAll("main .tab")].find((x) => x.textContent.trim().toLowerCase() === ${JSON.stringify(tab)}); return !!t && t.className.split(/\\s+/).includes("on"); })()`, `the ${tab} tab to be active`);
  await sleep(500);
  if (!(await evaluate(viewOk("studio")))) throw new Error(`studio broke on the ${tab} tab`);
  results.push({ name: `studio › ${tab}`, ok: problems.length === before, errs: problems.slice(before) });
}

/** SMOKE_SHOTS=<folder> keeps pictures of the screens that are named here, to look at. */
async function shot(name) {
  if (!process.env.SMOKE_SHOTS) return;
  mkdirSync(process.env.SMOKE_SHOTS, { recursive: true });
  writeFileSync(join(process.env.SMOKE_SHOTS, `${name}.png`), Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
}

// ----------------------------------------------------------------- run ----

let failed = false;
try {
  await connect();
  await until(`document.querySelectorAll(".sidebar .nav").length >= ${VIEWS.length}`, "the sidebar");
  results.push({ name: "startup", ok: problems.length === 0, errs: problems.slice() });
  for (const v of VIEWS) {
    await checkView(v);
    if (v === "studio") for (const t of STUDIO_TABS) await checkStudioTab(t);
  }
  // The chat's own buttons, on a saved chat: no model is needed for them.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  // Before the page's own code: the app saves its chats as it closes, over anything written earlier.
  await send("Page.enable");
  const seed = await send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("arcflare.chats", JSON.stringify([
    { id: "a", title: "Boats", system: "", created: 1, turns: [{ id: "1", role: "user", content: "Name a boat" }, { id: "2", role: "assistant", content: "Vasa" }] },
    { id: "b", title: "Bread", system: "", created: 2, turns: [] }]))` });
  await send("Page.reload");
  await sleep(500);
  await until(`document.querySelectorAll(".sidebar .nav").length >= ${VIEWS.length}`, "the sidebar after a reload");
  await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: seed.identifier });
  await clickNav("chat");
  await until(viewOk("chat"), "the chat view");
  // A real mouse click: copying needs one.
  const press = async (label) => {
    const at = await evaluate(`(() => { const b = [...document.querySelectorAll("main button")].find((x) => x.offsetParent && x.textContent.trim() === ${JSON.stringify(label)}); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 });
    await sleep(300);
  };
  const chatCheck = async (name, expression) => { const ok = await evaluate(expression); results.push({ name: `chat › ${name}`, ok, errs: ok ? [] : [`${expression} is false`] }); };
  await press("copy");
  await chatCheck("copy an answer", `[...document.querySelectorAll("main button")].some((x) => x.textContent.trim() === "copied")`);
  const composer = `document.querySelector('main textarea[placeholder^="Load"], main textarea[placeholder^="Message"]')`;
  await evaluate(`(() => { const e = ${composer}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(e, "half written"); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await press("edit");
  await chatCheck("edit a question", `${composer}.value === "Name a boat" && /Editing/.test(document.querySelector("main").textContent)`);
  await press("cancel");
  await chatCheck("cancelling an edit brings back the message being written", `${composer}.value === "half written"`);
  await evaluate(`(() => { const d = new DataTransfer(); d.items.add(new File(["milk"], "list.txt")); ${composer}.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: d })); return true; })()`);
  await sleep(300);
  await chatCheck("attach a dropped file", `!!document.querySelector('main [aria-label="Remove list.txt"]')`);
  await press("+ new chat");
  await chatCheck("an attached file stays out of other chats", `!document.querySelector('main [aria-label="Remove list.txt"]')`);
  await evaluate(`(() => { const e = document.querySelector('main input[type="search"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(e, "vasa"); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await sleep(300);
  await chatCheck("search finds text inside a chat", `!!document.querySelector('main [aria-label="Delete Boats"]') && !document.querySelector('main [aria-label="Delete Bread"]')`);
  // A project is made and a message posted; with no model its thread waits and says why.
  await clickNav("projects");
  const fill = (label, text) => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(label)}); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value").set.call(e, ${JSON.stringify(text)}); e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await press("make a project");
  await fill("main form input", "Boat");
  await press("make it");
  await until(`!!document.querySelector('main [aria-label="Post in Boat"]')`, "the new project");
  await fill('main [aria-label="Post in Boat"]', "Name the boat");
  await press("post");
  await until(`/No model is loaded/.test(document.querySelector(".proj-hold")?.textContent)`, "the reason that the thread waits");
  await evaluate(`document.querySelector(".proj-card").click(), true`);
  await sleep(200);
  await press("stop");
  await until(`/stopped/.test(document.querySelector(".proj-thread .chip")?.textContent)`, "the thread to stop");
  results.push({ name: "projects › make one, post, and stop a waiting thread", ok: true, errs: [] });
  // The engine's own image model is one of the Image tab's choices, with its set-up button and sign-in note.
  await clickNav("studio");
  await checkStudioTab("image");
  await until(`[...document.querySelectorAll("main button")].some((x) => x.textContent.trim() === "FLUX.1 schnell")`, "the FLUX.1 schnell choice");
  await evaluate(`[...document.querySelectorAll("main button")].find((x) => x.textContent.trim() === "FLUX.1 schnell").click(), true`);
  await sleep(300);
  const fluxOk = await evaluate(`(() => { const t = document.querySelector("main").textContent; const g = [...document.querySelectorAll("main button")].find((x) => x.textContent.trim() === "generate"); return /set up \\(NVIDIA\\)/.test(t) && /sign in to Hugging Face/.test(t) && !/negative prompt/i.test(t) && !!g && g.disabled; })()`);
  results.push({ name: "studio › image › FLUX.1 schnell", ok: fluxOk, errs: fluxOk ? [] : ["the set-up button, sign-in note or disabled generate button is missing"] });
  // A game is made in an empty folder, a level painted with the mouse, undone, painted again and saved.
  await checkStudioTab("game");
  const gameCheck = (name, ok, err) => results.push({ name: `studio › game › ${name}`, ok, errs: ok ? [] : [err] });
  const gameButton = (label) => `[...document.querySelectorAll("main button")].find((x) => x.offsetParent && x.textContent.trim() === ${JSON.stringify(label)})`;
  const levelRows = () => readFileSync(join(gameDir, "levels", "hill1.level"), "utf8").split("\n").slice(2);
  await until(`!!${gameButton("my-game")}`, "the recent game folder");
  await press("my-game");
  await until(`!!${gameButton("start from Lanternfall")}`, "the offer to make a game");
  await press("start from Lanternfall");
  await until(`!!document.querySelector("canvas.game-canvas")`, "the level");
  const cell = async (x, y) => {
    const at = await evaluate(`(() => { const r = document.querySelector("canvas.game-canvas").getBoundingClientRect(); return [r.x + ${x} * 16 + 8, r.y + ${y} * 16 + 8]; })()`);
    return { x: at[0], y: at[1] };
  };
  const stroke = async (from, to) => {
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...(await cell(...from)) });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, ...(await cell(...to)) });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...(await cell(...to)) });
    await sleep(200);
  };
  await stroke([3, 2], [9, 2]);
  await press("save");
  gameCheck("paint a stroke and save it", levelRows()[2].startsWith("...#######.."), `the row is ${levelRows()[2]}`);
  await press("undo");
  await press("save");
  gameCheck("undo takes back the whole stroke", /^\.+$/.test(levelRows()[2]), `the row is ${levelRows()[2]}`);
  await stroke([5, 3], [5, 3]);
  await clickNav("home");
  await clickNav("studio");
  await checkStudioTab("game");
  await until(`!!${gameButton("save")}`, "the unsaved change after leaving the studio");
  writeFileSync(join(gameDir, "levels", "hill1.level"), "level 1 1\n.\n");
  await press("save");
  await until(`!!${gameButton("save over them")}`, "the warning that the file changed");
  gameCheck("a level changed elsewhere is not overwritten", readFileSync(join(gameDir, "levels", "hill1.level"), "utf8") === "level 1 1\n.\n", "it was overwritten");
  await press("save over them");
  gameCheck("an unsaved change outlives leaving the studio", levelRows()[3][5] === "#", `the row is ${levelRows()[3]}`);
  await press("art.txt");
  await until(`!!document.querySelector('canvas[aria-label^="Tile #"]')`, "the tile being drawn");
  await press("draw in steps");
  await until(`!!${gameButton("next: big shapes")}`, "the steps of a drawing");
  gameCheck("drawing in steps says that it needs a chat model", await evaluate(`${gameButton("next: big shapes")}.disabled && /Load one under Models/.test(document.querySelector(".game-steps").textContent)`), "it does not");
  await press("close");
  await press("main.arcp");
  gameCheck("the program is shown as text", await evaluate(`document.querySelector(".game-text textarea").value.includes("fn main(")`), "the program text is missing");
  // The compiler that the game needs is offered where it is missing, with its size and where it comes from, and then the offer goes away.
  if (process.platform === "linux" && process.arch === "x64") {
    const offer = `document.querySelector("main [data-arcproof]")`;
    await until(`!!${gameButton("look for ArcProof")}`, "the offer to look for ArcProof");
    gameCheck("nothing is looked for by itself when update checks are off", hub.asked.length === 0, `asked for ${hub.asked}`);
    await press("look for ArcProof");
    await until(`!!${gameButton("install ArcProof 0.1.0")}`, "the offer to install ArcProof");
    gameCheck("the offer says how large ArcProof is and where it comes from", await evaluate(`/\\d\\.\\d MB, from github\\.com\\/Hakeperty\\/ArcProof/.test(${offer}.textContent)`), "it does not");
    await shot("arcproof-offer");
    await press("install ArcProof 0.1.0");
    await until(`!${offer}`, "the offer to go away once ArcProof is installed");
    gameCheck("ArcProof is installed with one press", existsSync(join(arcHome, "arcproof", "bin", "arcproof")), "there is no compiler");
    hub.set("0.2.0");
    await clickNav("settings");
    await until(`/ArcProof 0\\.1\\.0 is here/.test(${offer}?.textContent)`, "ArcProof in Settings");
    gameCheck("Settings says which ArcProof is here", await evaluate(`/ArcProof 0\\.1\\.0 is here, and it is the newest/.test(${offer}.textContent)`), "it does not");
    await evaluate(`${offer}.scrollIntoView({ block: "center" }), true`);
    await press("check for a new one");
    await until(`!!${gameButton("update to ArcProof 0.2.0")}`, "the offer to update ArcProof");
    await shot("arcproof-settings");
    await press("update to ArcProof 0.2.0");
    await until(`/ArcProof 0\\.2\\.0 is here/.test(${offer}.textContent)`, "the updated ArcProof");
    gameCheck("Settings updates ArcProof", /"version": "0\.2\.0"/.test(readFileSync(join(arcHome, "arcproof", "installed.json"), "utf8")), "the old one is still there");
  }
  // Keyboard switching (Ctrl+1 → home) goes through the same state.
  await evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", ctrlKey: true })), true`);
  await until(viewOk("home"), "Ctrl+1 to show home");
  results.push({ name: "ctrl+1 shortcut", ok: true, errs: [] });
  // A <video> seeks with Range requests; the app's file protocol must answer them with 206.
  const clip = join(arcHome, "gen", "out", "range.bin");
  mkdirSync(dirname(clip), { recursive: true });
  writeFileSync(clip, Buffer.from(Array.from({ length: 100 }, (_, i) => i)));
  const got = await evaluate(`fetch("arcfile://local/?p=" + encodeURIComponent(${JSON.stringify(clip)}), { headers: { Range: "bytes=10-19" } })
    .then(async (r) => [r.status, r.headers.get("content-range"), Array.from(new Uint8Array(await r.arrayBuffer())).join(",")])`);
  const want = [206, "bytes 10-19/100", "10,11,12,13,14,15,16,17,18,19"];
  const rangeOk = JSON.stringify(got) === JSON.stringify(want);
  results.push({ name: "file protocol answers a byte range", ok: rangeOk, errs: rangeOk ? [] : [`got ${JSON.stringify(got)}`] });
  // Flow fits its graph to the canvas; a bigger window must give a bigger fit, not a tiny graph in a corner.
  const zoom = () => evaluate(`(() => { const s = [...document.querySelectorAll("main span")].find((x) => / nodes · \\d+%$/.test(x.textContent)); return s ? Number(s.textContent.match(/(\\d+)%$/)[1]) : null; })()`);
  await clickNav("studio");
  await evaluate(`[...document.querySelectorAll("main .tab")].find((x) => x.textContent.trim().toLowerCase() === "flow").click(), true`);
  await send("Emulation.setDeviceMetricsOverride", { width: 900, height: 650, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  const small = await zoom();
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  const big = await zoom();
  await send("Emulation.clearDeviceMetricsOverride", {});
  const fitOk = small !== null && big !== null && big > small;
  results.push({ name: "flow refits when the window grows", ok: fitOk, errs: fitOk ? [] : [`zoom ${small}% at 900x650, ${big}% at 1600x1000`] });
  // The panda on the home banner must not cover the text, down to the smallest window (980).
  await clickNav("home");
  const covered = [];
  for (const width of [980, 1060, 1101, 1360]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: false });
    await sleep(200);
    if (await evaluate(`(() => { const panda = document.querySelector(".banner-panda").getBoundingClientRect(), r = document.createRange();
      r.selectNodeContents(document.querySelector(".banner p"));
      return panda.width > 0 && Math.max(...[...r.getClientRects()].map((x) => x.right)) > panda.left; })()`)) covered.push(`the panda covers the banner text at ${width}px`);
  }
  results.push({ name: "home banner text stays clear of the panda", ok: !covered.length, errs: covered });
  await send("Emulation.clearDeviceMetricsOverride", {});
  // While a dialog is open, Tab stays in it instead of walking the hidden page behind.
  await evaluate(`[...document.querySelectorAll(".titlebar button")].find((x) => x.textContent.toLowerCase().includes("phone")).click(), true`);
  await until(`!!document.querySelector("[role=dialog]")`, "the phone panel");
  const outside = [];
  for (let i = 0; i < 6; i++) {
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    const at = await evaluate(`(() => { const el = document.activeElement; return el === document.body || el.closest("[role=dialog]") ? "" : el.textContent.trim() || el.tagName; })()`);
    if (at) outside.push(`Tab reached "${at.slice(0, 40)}" behind the dialog`);
  }
  results.push({ name: "keyboard focus stays in an open dialog", ok: !outside.length, errs: outside });
} catch (e) {
  failed = true;
  results.push({ name: "run", ok: false, errs: [String(e && e.message || e)] });
}
finished = true;

// Anything that arrived after the per-view windows still counts.
const reported = new Set(results.flatMap((r) => r.errs));
const late = problems.filter((p) => !reported.has(p));
if (late.length) results.push({ name: "late errors", ok: false, errs: late });

for (const r of results) {
  console.log(`${r.ok ? "ok  " : "FAIL"} ${r.name}`);
  for (const e of r.errs) console.log(`     ${e.slice(0, 400)}`);
}
failed = failed || results.some((r) => !r.ok);
console.log(failed ? `\nsmoke: FAILED (${results.filter((r) => !r.ok).length} of ${results.length})` : `\nsmoke: ${results.length} checks passed`);
if (failed) console.log("\nlast app output:\n" + mainLog.slice(-25).join("\n"));

clearTimeout(deadline);
try { ws?.close(); } catch { /* closing anyway */ }
killApp();
hub.close();
await sleep(300);
try { rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows may hold a file briefly */ }
process.exit(failed ? 1 : 0);
