// Getting ArcProof, the language of the Game tab: its compiler, and the guide that the chat and the agent read. The engine does
// the work and the checks (arcflare/lib/arcproof-install.js); here is what the UI shows of it. Nothing is downloaded before a
// person presses the button, and an update waits for the button too.

const { findCompiler, noCompiler } = require("./game");

let ap = null;
try { ap = require("arcflare/lib/arcproof-install"); } catch { /* older engine: it cannot download ArcProof */ }
let lang = null;
try { lang = require("arcflare/lib/arcproof"); } catch { /* older engine */ }

const HOURS = 3600e3;

/** `enabled`: whether the app may look for new versions by itself (Settings). `cfg`: the shared settings, read anew each time. */
module.exports = function createArcProof({ eng, home, cfg, enabled, platform = process.platform, arch = process.arch }) {
  let release;          // the newest one; null: ArcProof has none yet; undefined: not known
  let tried = 0, failed = "";
  let job = null;

  /** Ask GitHub, at most every 6 hours by itself, and 10 minutes after it could not be reached. */
  async function look(asked) {
    const wait = failed ? HOURS / 6 : 6 * HOURS;
    if (!ap || !ap.assetName(platform, arch) || (!asked && (!enabled() || Date.now() - tried < wait))) return;
    tried = Date.now();
    try { release = await ap.latest({ platform, arch, signal: AbortSignal.timeout(asked ? 20000 : 5000) }); failed = ""; } catch (e) { failed = e.message; }
  }

  const running = () => (job && eng.jobs().some((j) => j.id === job && j.state === "running") ? job : null);
  /** Whether there is a compiler to download for this system, as far as is known. */
  const offered = () => !!release && !!release.program;

  /** What the Game tab and Settings show. `asked`: a person wants to know now, so a failure is told. */
  async function state(asked = false) {
    await look(asked === true);
    const c = cfg(), here = ap ? ap.status(home) : { installed: false, version: null, byHand: false };
    const compiler = findCompiler(c, home);
    const can = !!ap && !!ap.assetName(platform, arch);
    return {
      compiler, chosen: c.arcproof || null,
      installed: here.installed, version: here.version, byHand: here.byHand,
      release: offered() ? { version: release.version, bytes: release.bytes } : null,
      update: offered() && ap.isNewer(release, here),
      // Only someone whose system may have a compiler is offered to look for one.
      canLook: can,
      note: compiler || offered() ? null
        : platform === "linux" && can ? (release === null ? "ArcProof has no release to download yet." : null)
        : `${noCompiler(platform, arch)}.`,
      error: asked === true && failed ? failed : null,
      job: running(),
      page: ap ? ap.SOURCE.page : null,
    };
  }

  /** Install or update, as a job that can be watched and cancelled. A second press joins the one that runs. */
  function install() {
    if (!ap) throw new Error("this version of the ArcFlare engine cannot download ArcProof");
    const same = running();
    if (same) return eng.jobs().find((j) => j.id === same);
    const j = eng.studioJob("download", "Install ArcProof", async ({ signal, onEvent }) => {
      const r = await ap.install({
        home, signal,
        onStep: (stage) => onEvent({ event: "stage", stage }),
        onProgress: (p) => onEvent({ event: "progress", pct: Math.round((100 * p.done) / p.total) }),
      });
      return { version: r.version, kept: r.kept };
    }, null);
    job = j.id;
    return j;
  }

  /** Why the game tab has no compiler. */
  const missing = () => noCompiler(platform, arch, offered());

  /**
   * Whether to show, once, under the first request for a new program, that ArcProof can be installed. The engine decides,
   * the same as in the CLI (lib/arcproof.js, offer): Linux x86-64, no compiler here, no other language named, not in a
   * folder that is a project in another language, and only once per computer for the CLI and the app together.
   */
  const offer = (text, cwd) => !!(lang && lang.offer && lang.offer(String(text || ""), { cwd: cwd || null, home, platform, arch }));

  return { state, install, missing, offer };
};
