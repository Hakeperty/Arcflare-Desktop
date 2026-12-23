// A stand-in for GitHub's releases of ArcProof. Its compiler is a script, so it only starts on Linux and macOS.

import { createHash } from "node:crypto";
import http from "node:http";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const TEXTS = { "guide.md": "GUIDE\n", LICENSE: "Free to use.\n", "skills/arcproof/SKILL.md": "---\nname: arcproof\ndescription: x\n---\nSKILL\n", "library/math.arcp": "// math\n" };
/** Proves everything but the wrong program that arcflare/lib/arcproof-install.js tries it with. */
const program = (version) => Buffer.from(`#!${process.execPath}
const proven = require("fs").readFileSync(process.argv[3], "utf8").includes("return b;"); // ${version}
console.log(JSON.stringify({ proven, problems: [] }));
`);

/** { api, asked, close, set }. set(null): no release yet. set("0.1.0", { slow, names, broken }): this one, whose download stops half way when slow. */
export async function fakeRelease() {
  let now = null;
  const asked = [];
  const s = http.createServer((q, res) => {
    asked.push(q.url);
    const file = now?.files[q.url.slice(1)];
    if (file) return now.slow ? res.write(file.subarray(0, 10)) : res.end(file);
    if (!now) res.statusCode = 404;
    res.end(JSON.stringify(now ? { tag_name: `v${now.version}`, assets: now.assets } : {}));
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const api = `http://127.0.0.1:${s.address().port}`;
  const set = (version, { slow = false, names = ["arcproof-linux-x64"], broken = false } = {}) => {
    if (!version) { now = null; return; }
    const exe = program(version);
    const files = Object.fromEntries(names.map((n) => [n, exe]));
    files["arcproof-texts.json"] = Buffer.from(JSON.stringify({ format: 1, version, compilers: Object.fromEntries(names.map((n) => [n, sha(exe)])), files: TEXTS }));
    now = { version, slow, files, assets: Object.entries(files).map(([name, b]) => ({ name, size: b.length, digest: `sha256:${broken ? "0".repeat(64) : sha(b)}`, browser_download_url: `${api}/${name}` })) };
  };
  return { api, asked, set, close: () => { s.closeAllConnections(); s.close(); } };
}
