// Checking a circuit board design in the studio's flow with ArcLab, which is not part of the app: the person chooses its folder in
// Settings. ArcLab itself (pilot/tools.py there, with unshare) runs the design, a program that a model wrote, without network and without the right to write files.

const fs = require("fs");
const path = require("path");
const { run } = require("./game");

const NEEDS = [
  ["tools/check_tscircuit.py", "this is not the folder of ArcLab"],
  ["build/arclab-check", "ArcLab's checker is not built yet: run build.sh in its folder"],
  ["pilot/node_modules", "ArcLab has no tscircuit yet: run npm ci in its folder pilot"],
];
const MAX_DESIGN = 200_000;

/** The design in a model's answer: its last code block, or all of it. A block that was never closed runs to the end. */
function designOf(text) {
  const blocks = [...String(text || "").matchAll(/^```[^\n]*\n([\s\S]*?)(?:^```|$(?![\s\S]))/gm)];
  return (blocks.length ? blocks[blocks.length - 1][1] : String(text || "")).trim() + "\n";
}

/** ArcLab's folder, or an error that says what is missing. */
function findArcLab(cfg, platform = process.platform) {
  if (platform !== "linux") throw new Error("ArcLab only runs on Linux");
  if (!cfg.arclab) throw new Error("choose the folder of ArcLab in Settings, under studio");
  for (const [file, why] of NEEDS) if (!fs.existsSync(path.join(cfg.arclab, file))) throw new Error(why);
  return cfg.arclab;
}

/** Save the design as `file` and check it. Resolves with the report; rejects when the design could not be checked. */
async function check(folder, text, file, signal) {
  const design = designOf(text);
  if (!design.trim()) throw new Error("there is no design to check");
  if (design.length > MAX_DESIGN) throw new Error("the design is too long to check");
  fs.writeFileSync(file, design);
  const r = await run("python3", [path.join(folder, "tools", "check_tscircuit.py"), file], folder, signal);
  if (signal?.aborted) throw new Error("cancelled");
  const said = r.stdout.trim();
  // Python also ends with 1 when the script itself breaks, and then it says nothing on stdout.
  if (!said || (r.code !== 0 && r.code !== 1)) {
    throw Object.assign(new Error(said || `ArcLab stopped without an answer: ${r.stderr.trim().split("\n").pop() || `ended with ${r.code ?? r.killedBy}`}`), { stderr: r.stderr });
  }
  const head = r.code === 0
    ? "No errors found. ArcLab does not know what you asked for, so read the design before you order a board."
    : "ArcLab found errors:";
  return { file, report: [head, said === "ok" ? "" : said.replace(/^ok\n/, ""), `Design: ${file}`].filter(Boolean).join("\n\n") };
}

module.exports = { designOf, findArcLab, check };
