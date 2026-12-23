// The game tab's main-process side: which files it touches, and how it runs the compiler and the game. The compiler here is a small script.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const game = require("../electron/game.js");
const tmp = mkdtempSync(join(tmpdir(), "arcflare-game-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const posix = { skip: process.platform === "win32" && "needs links and #! scripts" };
let n = 0;
const folder = () => { const d = join(tmp, `g${++n}`); mkdirSync(d); return d; };
const script = (text) => { const p = join(tmp, `s${++n}`); writeFileSync(p, `#!/bin/sh\n${text}\n`); chmodSync(p, 0o755); return p; };

test("a new game is made in an empty folder, and never over a game that is there", () => {
  const d = folder();
  assert.deepEqual(Object.keys(game.makeGame(d, "lanternfall").files).filter((f) => !f.startsWith("library/")).sort(), ["art.txt", "levels/hill1.level", "levels/hill2.level", "main.arcp"]);
  writeFileSync(join(d, "main.arcp"), "mine");
  assert.throws(() => game.makeGame(d, "lanternfall"), /already has/);
  assert.equal(readFileSync(join(d, "main.arcp"), "utf8"), "mine");
  assert.throws(() => game.makeGame(folder(), "../lanternfall"), /no such game/);
});

test("every file that a new game uses is there", () => {
  for (const kind of ["lanternfall", "first"]) {
    const { files } = game.makeGame(folder(), kind);
    for (const [name, text] of Object.entries(files)) {
      for (const [, used] of name.endsWith(".arcp") ? text.matchAll(/^use "(.+)";/gm) : []) assert.ok(files[name.startsWith("library/") ? `library/${used}` : used], `${name} uses ${used}`);
    }
  }
});

test("only names of game files are written", () => {
  const d = folder();
  for (const name of ["../x.arcp", "/etc/x.arcp", "a/../../x.arcp", ".hidden.arcp", "levels/../x.level", "x.level", "run.sh", "build/game", "-o.arcp", "a\\b.arcp", "main.arcp\n", "", null]) {
    assert.throws(() => game.writeGame(d, name, "x"), /a game file is/, String(name));
  }
  game.writeGame(d, "lib/deep/er/a.arcp", "x", null);
  assert.deepEqual(Object.keys(game.readGame(d).files), ["lib/deep/er/a.arcp"]);
});

test("a file changed outside is not overwritten unseen", () => {
  const d = folder();
  game.writeGame(d, "main.arcp", "one", null);
  writeFileSync(join(d, "main.arcp"), "elsewhere");
  assert.throws(() => game.writeGame(d, "main.arcp", "two", "one"), /changed outside/);
  assert.throws(() => game.writeGame(d, "main.arcp", "two", null), /changed outside/);
  game.writeGame(d, "main.arcp", "two");
  assert.equal(readFileSync(join(d, "main.arcp"), "utf8"), "two");
  assert.ok(!existsSync(join(d, "main.arcp.part")));
});

test("links that lead out of the folder are neither read nor written", posix, () => {
  const d = folder(), out = folder();
  writeFileSync(join(out, "secret.arcp"), "secret");
  symlinkSync(join(out, "secret.arcp"), join(d, "a.arcp"));
  symlinkSync(out, join(d, "levels"));
  assert.deepEqual(game.readGame(d).files, {});
  assert.throws(() => game.writeGame(d, "a.arcp", "x"), /link/);
  assert.throws(() => game.writeGame(d, "levels/x.level", "x"), /link/);
  assert.equal(readFileSync(join(out, "secret.arcp"), "utf8"), "secret");
});

test("problems of the compiler are read, and a strange answer is told", posix, async () => {
  const d = folder();
  game.makeGame(d, "lanternfall");
  const said = { proven: false, problems: [{ file: "main.arcp", line: 4, column: 2, code: "AP0303", text: "not proven", hint: "h", example: { x: 5 } }, { file: "/etc/passwd", line: 1 }] };
  const r = await game.check(script(`echo '${JSON.stringify(said)}'; exit 1`), d);
  assert.equal(r.proven, false);
  assert.deepEqual(r.problems[0], { file: "main.arcp", line: 4, column: 2, code: "AP0303", text: "not proven", hint: "h", example: "x = 5" });
  assert.equal(r.problems[1].file, null);
  await assert.rejects(game.check(script("echo no idea >&2; exit 3"), d), /no idea/);
});

test("play builds, then starts the game with the art and the level; a failed build never starts an old one", posix, async () => {
  const d = folder();
  game.makeGame(d, "lanternfall");
  const good = script(`[ "$1" = build ] && printf '#!/bin/sh\\necho "$@" > played\\n' > "$4" && chmod +x "$4"`);
  const stages = [];
  assert.deepEqual(await game.play(good, d, "levels/hill1.level", undefined, (s) => stages.push(s)), { proven: true, problems: [] });
  assert.equal(readFileSync(join(d, "played"), "utf8"), "art.txt levels/hill1.level\n");
  assert.deepEqual(stages, ["proving and building", "playing"]);
  await game.play(good, d, "");
  assert.equal(readFileSync(join(d, "played"), "utf8"), "\n");
  rmSync(join(d, "played"));
  const bad = script(`[ "$1" = check ] && echo '{"proven":false,"problems":[{"line":1,"text":"no"}]}'; exit 1`);
  assert.equal((await game.play(bad, d, "levels/hill1.level")).problems[0].file, "main.arcp");
  assert.ok(!existsSync(join(d, "played")) && !existsSync(join(d, "build", "game")));
  await assert.rejects(game.play(good, d, "levels/none.level"), /has no levels\/none/);
  await assert.rejects(game.play(good, d, "main.arcp"), /choose a level/);
});

test("a game that crashes is told, and stop ends a running game", posix, async () => {
  const d = folder();
  game.makeGame(d, "lanternfall");
  const makes = (body) => script(`printf '#!/bin/sh\\n${body}\\n' > "$4" && chmod +x "$4"`);
  await assert.rejects(game.play(makes("exit 7"), d, "levels/hill1.level"), /stopped with 7/);
  const ac = new AbortController(), start = Date.now();
  await game.play(makes("sleep 30"), d, "levels/hill1.level", ac.signal, (s) => { if (s === "playing") setTimeout(() => ac.abort(), 100); });
  assert.ok(Date.now() - start < 5000);
});

test("the compiler is only taken from a full path to a file", () => {
  assert.equal(game.findCompiler({ arcproof: "arcproof" }), null);
  assert.equal(game.findCompiler({ arcproof: tmp }), null);
  const p = script("");
  assert.equal(game.findCompiler({ arcproof: p }), p);
  const own = join(tmp, "arcproof", "bin", process.platform === "win32" ? "arcproof.exe" : "arcproof");
  mkdirSync(join(own, ".."), { recursive: true });
  writeFileSync(own, "");
  assert.equal(game.findCompiler({}, tmp), own);
  assert.equal(game.findCompiler({ arcproof: p }, tmp), p);
});

test("without a compiler, only Linux on x86-64 is sent to Settings", () => {
  assert.match(game.noCompiler("linux", "x64"), /install it here, or choose it in Settings/);
  assert.match(game.noCompiler("win32", "x64", true), /install it here/, "once there is one for Windows");
  for (const [platform, arch, name] of [["win32", "x64", "Windows"], ["darwin", "arm64", "macOS"], ["linux", "arm64", "this computer"]]) {
    const said = game.noCompiler(platform, arch);
    assert.match(said, new RegExp(`no ArcProof compiler for ${name} yet`));
    assert.doesNotMatch(said, /Settings/);
  }
});
