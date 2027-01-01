// The studio's game tab: a folder with an ArcProof game. Reads and saves its text files, runs the compiler on it and
// starts what it built. Everything happens in a folder the person picked; names from the page are checked here, and
// programs are started without a shell, so nothing in a name or a file can become a command.

const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const IS_WIN = process.platform === "win32";
const MAX_FILE = 1024 * 1024;
const MAX_FILES = 300;
const MAX_OUTPUT = 4 * 1024 * 1024;
const PROGRAM = path.join("build", IS_WIN ? "game.exe" : "game");

/** art.txt, levels/<name>.level, and .arcp files up to three folders deep. No part starts with a dot or a dash. */
const PART = "[A-Za-z0-9_][A-Za-z0-9_.-]*";
const NAME = new RegExp(`^(art\\.txt|levels/${PART}\\.level|(${PART}/){0,3}${PART}\\.arcp)$`);
const goodName = (name) => typeof name === "string" && name.length <= 200 && NAME.test(name);

/** The real place of a game file. Refused when a link in the folder leads out of it. */
function placeOf(folder, name) {
  if (!goodName(name)) throw new Error("a game file is art.txt, levels/name.level or name.arcp, with letters, digits, - and _");
  const root = fs.realpathSync(folder);
  const p = path.join(root, ...name.split("/"));
  for (let at = p; at !== root; at = path.dirname(at)) {
    const st = fs.lstatSync(at, { throwIfNoEntry: false });
    if (st && st.isSymbolicLink()) throw new Error(`${name} is a link, and the game tab only uses files in the game's own folder`);
  }
  return p;
}

function readText(p, name) {
  if (fs.statSync(p).size > MAX_FILE) throw new Error(`${name} is larger than 1 MB`);
  return fs.readFileSync(p, "utf8");
}

/** Every text file of the game, by name with / between the parts. */
function readGame(folder) {
  const files = {};
  const walk = (dir, depth) => {
    for (const e of fs.readdirSync(path.join(folder, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const name = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory() && depth < 3 && !/^(\.|build$|node_modules$)/.test(e.name)) walk(name, depth + 1);
      else if (e.isFile() && goodName(name)) {
        if (Object.keys(files).length >= MAX_FILES) throw new Error(`this folder has more than ${MAX_FILES} game files: pick the folder of one game`);
        files[name] = readText(path.join(folder, name), name);
      }
    }
  };
  walk("", 0);
  return { folder, files };
}

/** Save one file. `before` is what the page last saw on disk (null: no file yet), so a change made elsewhere is never lost unseen. */
function writeGame(folder, name, text, before) {
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_FILE) throw new Error(`${name} must be text of at most 1 MB`);
  const p = placeOf(folder, name);
  const now = fs.existsSync(p) ? readText(p, name) : null;
  if (before !== undefined && now !== before && now !== text) throw new Error(`${name} was changed outside the game tab`);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  // Written beside its place first, so a full disk never leaves half a file.
  const part = `${p}.part`;
  fs.rmSync(part, { force: true });
  fs.writeFileSync(part, text, { flag: "wx" });
  fs.renameSync(part, p);
}

const TEMPLATE = path.join(__dirname, "game-template");

/** A game to start from: "lanternfall", with pictures and a level, or "first", 50 lines. Both bring the library. Never over an existing one. */
function makeGame(folder, kind) {
  if (kind !== "lanternfall" && kind !== "first") throw new Error("no such game to start from");
  const { files } = readGame(path.join(TEMPLATE, kind));
  for (const [name, text] of Object.entries(readGame(path.join(TEMPLATE, "library")).files)) files[`library/${name}`] = text;
  const taken = Object.keys(files).find((f) => fs.existsSync(placeOf(folder, f)));
  if (taken) throw new Error(`this folder already has ${taken}`);
  for (const [name, text] of Object.entries(files)) writeGame(folder, name, text, null);
  return readGame(folder);
}

/** The compiler: chosen in Settings, the one that ArcFlare keeps in its home folder for the chat and the agent, or `arcproof` on PATH. Always a full path, so a program in the game's folder is never taken for it. */
function findCompiler(cfg = {}, home = "") {
  const found = () => {
    const r = spawnSync(IS_WIN ? "where" : "which", ["arcproof"], { encoding: "utf8", windowsHide: true });
    return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null;
  };
  const isFile = (p) => !!p && path.isAbsolute(p) && !!fs.statSync(p, { throwIfNoEntry: false })?.isFile();
  if (cfg.arcproof) return isFile(cfg.arcproof) ? cfg.arcproof : null;
  const own = path.join(home, "arcproof", "bin", IS_WIN ? "arcproof.exe" : "arcproof");
  if (isFile(own)) return own;
  const p = found();
  return isFile(p) ? p : null;
}

/** Why there is no compiler. `released`: there is one to download for this system. Without one nobody should go looking for it. */
const noCompiler = (platform = process.platform, arch = process.arch, released = false) => released || (platform === "linux" && arch === "x64")
  ? "the ArcProof compiler was not found: install it here, or choose it in Settings, under studio"
  : `games can only be checked and played on Linux (x86-64) for now: there is no ArcProof compiler for ${platform === "win32" ? "Windows" : platform === "darwin" ? "macOS" : "this computer"} yet. Painting, writing and saving work here`;

/** Run a program in the folder; resolves with how it ended and what it said. Cancelling ends it and all it started. */
function run(program, args, folder, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("cancelled"));
    const child = spawn(program, args, { cwd: folder, shell: false, windowsHide: true, detached: !IS_WIN, stdio: ["ignore", "pipe", "pipe"] });
    const said = { stdout: "", stderr: "" };
    for (const s of ["stdout", "stderr"]) child[s].setEncoding("utf8").on("data", (d) => { said[s] = (said[s] + d).slice(-MAX_OUTPUT); });
    const stop = () => {
      if (IS_WIN) return child.kill();
      try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ }
    };
    signal?.addEventListener("abort", stop, { once: true });
    child.on("error", (e) => { signal?.removeEventListener("abort", stop); reject(new Error(`could not start ${path.basename(program)}: ${e.message}`)); });
    child.on("close", (code, killedBy) => { signal?.removeEventListener("abort", stop); resolve({ code, killedBy, ...said }); });
  });
}

const str = (v) => (typeof v === "string" ? v.slice(0, 2000) : "");

/** What `check --json` said, as { proven, problems: [{ file, line, column, code, text, hint, example }] }. */
function readCheck(folder, out) {
  let r;
  try { r = JSON.parse(out.stdout); } catch { throw new Error(`the compiler did not answer as expected: ${(out.stderr || out.stdout).trim().slice(-600) || `ended with ${out.code}`}`); }
  const root = fs.realpathSync(folder);
  const problems = (Array.isArray(r.problems) ? r.problems : []).map((p) => {
    const name = path.relative(root, path.resolve(root, str(p.file) || "main.arcp")).split(path.sep).join("/");
    const values = Object.entries(p.example && typeof p.example === "object" ? p.example : {}).map(([k, v]) => `${k} = ${v}`).join(", ");
    return {
      file: goodName(name) ? name : null, line: Number(p.line) || 1, column: Number(p.column) || 1,
      code: str(p.code), text: str(p.text), hint: str(p.hint), example: values.slice(0, 500),
    };
  });
  return { proven: r.proven === true && problems.length === 0, problems };
}

async function check(compiler, folder, signal) {
  placeOf(folder, "main.arcp");
  return readCheck(folder, await run(compiler, ["check", "main.arcp", "--json"], folder, signal));
}

/** Prove, build and start the game, with art.txt and one level when it has them. Resolves when it ends, or with the problems when it is not proven. */
async function play(compiler, folder, level, signal, onStage = () => {}) {
  if (level && !/^levels\//.test(String(level))) throw new Error("choose a level to play");
  const inputs = level ? ["art.txt", level] : [];
  for (const name of ["main.arcp", ...inputs]) if (!fs.existsSync(placeOf(folder, name))) throw new Error(`the game has no ${name}`);
  const root = fs.realpathSync(folder);
  const program = path.join(root, PROGRAM);
  for (const p of [path.dirname(program), program]) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("build is a link, and a game is only built in its own folder");
  }
  fs.mkdirSync(path.dirname(program), { recursive: true });
  // The last program goes first, so a build that fails can never start an old one.
  fs.rmSync(program, { force: true });
  onStage("proving and building");
  const built = await run(compiler, ["build", "main.arcp", "-o", PROGRAM], root, signal);
  if (signal?.aborted) throw new Error("cancelled");
  if (built.code !== 0) {
    const r = await check(compiler, root, signal);
    if (r.proven) throw new Error(`the build failed: ${(built.stderr || built.stdout).trim().slice(-600)}`);
    return r;
  }
  onStage("playing");
  const ended = await run(program, inputs, root, signal);
  if (ended.code !== 0 && !signal?.aborted) {
    throw Object.assign(new Error(`the game stopped with ${ended.killedBy || ended.code}`), { stderr: (ended.stderr + ended.stdout).slice(-2000) });
  }
  return { proven: true, problems: [] };
}

module.exports = { goodName, placeOf, readGame, writeGame, makeGame, findCompiler, noCompiler, run, check, play };
