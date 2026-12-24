// Getting ArcProof from the app: what the Game tab and Settings are told, and the job that installs it. The engine's own checks
// of a download are tested in the engine; here a stand-in for GitHub's releases answers.

import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fakeRelease } from "./_arcproof-release.mjs";

const tmp = mkdtempSync(join(tmpdir(), "arcflare-arcproof-"));
const home = join(tmp, "home");
process.env.ARCFLARE_HOME = home;
const require = createRequire(import.meta.url);
const eng = require("../electron/engine.js");
const ap = require("arcflare/lib/arcproof-install");
const create = require("../electron/arcproof.js");
const linux = { skip: !(process.platform === "linux" && process.arch === "x64") && "the stand-in for the compiler is for Linux on x86-64" };

let hub;
before(async () => { hub = await fakeRelease(); ap.SOURCE.api = hub.api; });
after(() => { hub.close(); rmSync(tmp, { recursive: true, force: true }); });

const make = (o = {}) => create({ eng, home, cfg: () => ({}), enabled: () => true, platform: "linux", arch: "x64", ...o });
const ended = async (id) => {
  for (let i = 0; i < 500; i++) { const j = eng.jobs().find((x) => x.id === id); if (j.state !== "running") return j; await sleep(10); }
  return assert.fail("the job did not end");
};
const clean = () => rmSync(join(home, "arcproof"), { recursive: true, force: true });

test("each system is offered what there is for it", async () => {
  clean();
  hub.set("0.1.0");
  const s = await make().state();
  assert.equal(s.release.version, "0.1.0");
  assert.ok(s.release.bytes > 0);
  assert.equal(s.canLook, true);
  // Windows: the sentence stays until a release has a compiler for it, and then it is offered by itself.
  let win = await make({ platform: "win32" }).state();
  assert.equal(win.release, null);
  assert.match(win.note, /no ArcProof compiler for Windows yet/);
  hub.set("0.2.0", { names: ["arcproof-linux-x64", "arcproof-win32-x64.exe"] });
  const w = make({ platform: "win32" });
  win = await w.state();
  assert.deepEqual([win.release.version, win.note], ["0.2.0", null]);
  assert.match(w.missing(), /install it here, or choose it in Settings/);
  // macOS and ARM: GitHub is not even asked.
  hub.asked.length = 0;
  for (const [platform, arch, name] of [["darwin", "arm64", "macOS"], ["linux", "arm64", "this computer"]]) {
    const mac = await make({ platform, arch }).state(true);
    assert.deepEqual([mac.release, mac.canLook], [null, false]);
    assert.match(mac.note, new RegExp(`no ArcProof compiler for ${name} yet`));
  }
  assert.deepEqual(hub.asked, []);
});

test("GitHub is asked by itself only when update checks are on, and not each time", async () => {
  clean();
  hub.set("0.1.0");
  hub.asked.length = 0;
  const off = make({ enabled: () => false });
  let s = await off.state();
  assert.deepEqual([s.release, s.canLook, s.note, hub.asked.length], [null, true, null, 0]);
  s = await off.state(true);
  assert.equal(s.release.version, "0.1.0", "asked for by a person it looks anyway");
  const on = make();
  hub.asked.length = 0;
  await on.state(); await on.state();
  assert.equal(hub.asked.length, 1);
});

test("without a release, or offline, it says so in plain words", async () => {
  clean();
  hub.set(null);
  const a = make();
  assert.match((await a.state()).note, /no release to download yet/);
  const api = ap.SOURCE.api;
  ap.SOURCE.api = "http://127.0.0.1:1";
  try {
    const b = make();
    assert.equal((await b.state()).error, null, "a check nobody asked for fails in silence");
    assert.match((await b.state(true)).error, /cannot be reached\. Are you offline/);
  } finally { ap.SOURCE.api = api; }
});

test("it installs as a job, is offered an update later, and a second press joins the first", linux, async () => {
  clean();
  hub.set("0.1.0");
  const a = make();
  const first = a.install();
  assert.equal(a.install().id, first.id);
  assert.equal((await a.state()).job, first.id, "a screen that opens now finds it");
  const j = await ended(first.id);
  assert.deepEqual([j.state, j.kind, j.result.version, j.progress], ["done", "download", "0.1.0", 100]);
  let s = await a.state(true);
  assert.deepEqual([s.installed, s.version, s.byHand, s.update, s.job], [true, "0.1.0", false, false, null]);
  assert.equal(s.compiler, join(home, "arcproof", "bin", "arcproof"), "the game tab uses it");
  hub.set("0.2.0");
  s = await a.state(true);
  assert.deepEqual([s.update, s.release.version], [true, "0.2.0"]);
  await ended(a.install().id);
  assert.equal((await a.state()).version, "0.2.0");
});

test("a download that is cancelled or broken changes nothing", linux, async () => {
  clean();
  hub.set("0.1.0", { slow: true });
  const a = make();
  const j = a.install();
  await sleep(200);
  eng.cancelJob(j.id);
  assert.equal((await ended(j.id)).state, "cancelled");
  await sleep(200);
  assert.ok(!existsSync(join(home, "arcproof")));
  hub.set("0.1.0", { broken: true });
  const k = await ended(a.install().id);
  assert.equal(k.state, "failed");
  assert.match(k.error, /checksum/);
  assert.ok(!existsSync(join(home, "arcproof")));
});

test("a compiler that was put there by hand is said to be so, and is not called old", linux, async () => {
  clean();
  const exe = join(home, "arcproof", "bin", "arcproof");
  mkdirSync(join(exe, ".."), { recursive: true });
  writeFileSync(exe, "mine");
  hub.set("0.1.0");
  const s = await make().state();
  assert.deepEqual([s.installed, s.byHand, s.version, s.update, s.compiler], [true, true, null, false, exe]);
  assert.equal(readFileSync(exe, "utf8"), "mine");
  // One that is chosen in Settings and gone is not replaced behind the person's back.
  const gone = await make({ cfg: () => ({ arcproof: "/no/such/arcproof" }) }).state();
  assert.deepEqual([gone.compiler, gone.chosen], [null, "/no/such/arcproof"]);
});

test("the chat and the agent say once that ArcProof can be installed, under the first request for a new program", () => {
  clean();
  rmSync(join(home, "arcproof-offered"), { force: true });
  assert.equal(make({ platform: "darwin", arch: "arm64" }).offer("Write a tool that counts words"), false, "no compiler is made for it");
  const a = make();
  assert.equal(a.offer("What is the capital of France?"), false);
  assert.equal(a.offer("Write a Python script that renames files"), false, "another language named");
  const proj = mkdtempSync(join(tmp, "proj-"));
  writeFileSync(join(proj, "package.json"), "{}");
  assert.equal(a.offer("Write a tool that counts words", proj), false, "a project in another language");
  assert.equal(a.offer("Write a tool that counts words"), true);
  assert.equal(a.offer("Make a game"), false, "once, for the CLI and the app together");
  assert.ok(existsSync(join(home, "arcproof-offered")));
  assert.ok(!existsSync(join(home, "arcproof")), "nothing is downloaded");
  rmSync(join(home, "arcproof-offered"), { force: true });
});
