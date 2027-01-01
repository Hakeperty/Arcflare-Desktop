// The flow's circuit check: taking the design out of an answer, what ArcLab's folder needs, and reading how the check ended.
// ArcLab here is a small script; test with the real one by choosing its folder in Settings.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const arclab = require("../electron/arclab.js");
const tmp = mkdtempSync(join(tmpdir(), "arcflare-arclab-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const linux = { skip: process.platform !== "linux" && "ArcLab only runs on Linux" };
let n = 0;
/** A folder that looks like ArcLab's, whose check is this Python program. */
function fake(program) {
  const d = join(tmp, `lab${++n}`);
  for (const f of ["tools", "build", "pilot/node_modules"]) mkdirSync(join(d, f), { recursive: true });
  writeFileSync(join(d, "build", "arclab-check"), "");
  writeFileSync(join(d, "tools", "check_tscircuit.py"), program);
  return d;
}
const check = (program, text = "<board/>") => arclab.check(fake(program), text, join(tmp, `b${n}.tsx`));

test("the design is the last code block of an answer, also when it was never closed, or the whole answer", () => {
  assert.equal(arclab.designOf("First:\n```tsx\nold\n```\nBetter:\n```tsx\nnew {`x`}\nline\n```\nDone."), "new {`x`}\nline\n");
  assert.equal(arclab.designOf("Here:\n```tsx\none\ntwo"), "one\ntwo\n");
  assert.equal(arclab.designOf("  <board/>"), "<board/>\n");
});

test("what is missing for the check is said", () => {
  assert.throws(() => arclab.findArcLab({ arclab: "/x" }, "win32"), /only runs on Linux/);
  assert.throws(() => arclab.findArcLab({}, "linux"), /in Settings/);
  assert.throws(() => arclab.findArcLab({ arclab: tmp }, "linux"), /not the folder of ArcLab/);
  const d = fake("");
  assert.equal(arclab.findArcLab({ arclab: d }, "linux"), d);
  rmSync(join(d, "pilot"), { recursive: true });
  assert.throws(() => arclab.findArcLab({ arclab: d }, "linux"), /npm ci/);
});

test("a design is saved and given to ArcLab, and its findings come back with the verdict", linux, async () => {
  const good = await check("import sys\nassert open(sys.argv[1]).read() == '<board/>\\n'\nprint('ok')");
  assert.match(good.report, /^ArcLab found no errors in the circuit\. Not checked: whether/);
  assert.doesNotMatch(good.report, /\bok\b/);
  assert.equal(readFileSync(good.file, "utf8"), "<board/>\n");
  const bad = await check("import sys\nprint('R1 is too small')\nsys.exit(1)");
  assert.deepEqual([good.result, good.said, bad.result, bad.said, bad.design], ["passed", "", "errors", "R1 is too small", "<board/>\n"]);
  assert.match(bad.report, /^ArcLab found errors:\n\nR1 is too small/);
});

test("a check that did not happen is never shown as a result", linux, async () => {
  const no = await check("import sys\nprint('cannot check: no part X')\nsys.exit(2)");
  assert.equal(no.result, "unchecked");
  assert.match(no.report, /^ArcLab could not check this design:\n\ncannot check: no part X/);
  await assert.rejects(check("raise SystemError('broken')"), (e) => /without an answer: .*broken/.test(e.message) && /broken/.test(e.stderr)); // Python ends with 1 here too
  await assert.rejects(check("print('ok')", " \n"), /no design/);
});
