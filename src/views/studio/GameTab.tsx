// Games in ArcProof: a folder with levels, pictures and program text, painted and written here, checked by the compiler
// and played. The files are the only copy: every change is a change to their text, so undo and save work the same for all.

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, game, type GameCheck, type GameProblem, type LoadedModel } from "../../lib/api";
import { addFile, change, goodFileName, newLevel, readArt, readLevel, redo, startHistory, undo, writeArt, writeLevel, type Art, type History, type Level } from "../../lib/game";
import { baseName } from "../../lib/path";
import { ArcProofOffer, useArcProof } from "../../ui/ArcProof";
import { EmptyState, JobStatus, Panel, useJob } from "../../ui/kit";
import { GameCode } from "./GameCode";
import { GameLevel } from "./GameLevel";
import { GamePictures } from "./GamePictures";

type Mode = "level" | "pictures" | "text";
type Saved = Record<string, string>;
/** What is not saved yet, kept so that leaving the studio or closing the app loses nothing. */
type Draft = { folder: string; files: Record<string, { text: string; saved: string }> };
const STORE = "arcflare.game";
const readDraft = (): Draft | null => {
  try { const d = JSON.parse(localStorage.getItem(STORE) || "null"); return d && typeof d.folder === "string" && d.files ? d : null; } catch { return null; }
};

export function GameTab({ active, loaded }: { active: boolean; loaded: LoadedModel | null }) {
  const [folder, setFolder] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [hist, setHist] = useState<History>(() => startHistory({}));
  const [saved, setSaved] = useState<Saved>({});
  const [mode, setMode] = useState<Mode>("level");
  const [levelFile, setLevelFile] = useState("");
  const [textFile, setTextFile] = useState("");
  const [go, setGo] = useState<{ line: number; column: number } | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [checked, setChecked] = useState<{ result: GameCheck; texts: Saved } | null>(null);
  const [asked, setAsked] = useState<Saved>({}); // the texts that the running job looks at
  const [err, setErr] = useState("");
  const [conflict, setConflict] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null); // where to go once the unsaved changes are settled
  const [name, setName] = useState("");
  const job = useJob(jobId);
  const arc = useArcProof();

  const texts = hist.now;
  const names = Object.keys(texts).sort();
  const levels = names.filter((n) => n.endsWith(".level"));
  const dirty = names.filter((n) => texts[n] !== saved[n]);
  const isGame = "main.arcp" in texts || "art.txt" in texts;

  // ---------------------------------------------------------------- folder ----

  const take = useCallback((dir: string, files: Saved, draft?: Draft | null) => {
    const now = { ...files }, was = { ...files };
    // An unsaved change is compared with the text it was made on, so saving notices when the file changed meanwhile.
    for (const [n, d] of Object.entries(draft?.files ?? {})) { now[n] = d.text; was[n] = d.saved; }
    setFolder(dir); setHist(startHistory(now)); setSaved(was);
    setLevelFile((l) => (l in now ? l : Object.keys(now).filter((n) => n.endsWith(".level")).sort()[0] ?? ""));
    setTextFile((t) => (t in now ? t : "main.arcp" in now ? "main.arcp" : Object.keys(now)[0] ?? ""));
    if (!("art.txt" in now)) setMode("text"); // a game that is only a program
    setChecked(null); setConflict(false); setErr(""); setLeaving(null);
  }, []);

  const openFolder = useCallback(async (dir: string, draft?: Draft | null) => {
    try { const r = await game.open(dir); take(r.folder, r.files, draft); } catch (e) { setErr((e as Error).message); }
    game.recent().then(setRecent).catch(() => {});
  }, [take]);

  useEffect(() => {
    const d = readDraft();
    if (d) openFolder(d.folder, d);
    else game.recent().then(setRecent).catch(() => {});
    // A game that was started before the studio was left still runs: show it, with its stop button.
    api.jobs().then((all) => { const j = all.find((x) => x.kind === "game" && x.state === "running"); if (j) setJobId((id) => id ?? j.id); }).catch(() => {});
  }, [openFolder]);

  useEffect(() => {
    if (!folder) return;
    const files = Object.fromEntries(Object.keys(hist.now).filter((n) => hist.now[n] !== saved[n]).map((n) => [n, { text: hist.now[n], saved: saved[n] }]));
    try { localStorage.setItem(STORE, JSON.stringify({ folder, files })); } catch { /* storage full or blocked: saving still works */ }
  }, [folder, hist, saved]);

  /** Do this now, or after the person decided about the unsaved changes. */
  const settle = (then: () => void) => { if (dirty.length) setLeaving(() => then); else then(); };
  const pick = async () => {
    setErr("");
    try { const dir = await api.pickFile({ directory: true, title: "A folder with a game, or an empty one for a new game" }); if (dir) settle(() => openFolder(dir)); } catch (e) { setErr((e as Error).message); }
  };
  const close = () => settle(() => { try { localStorage.removeItem(STORE); } catch { /* blocked */ } setFolder(null); setHist(startHistory({})); setSaved({}); setChecked(null); setLeaving(null); setErr(""); });
  const make = async (kind: "lanternfall" | "first") => {
    setErr("");
    try { const r = await game.make(folder!, kind); setMode("level"); take(r.folder, r.files); } catch (e) { setErr((e as Error).message); }
  };

  // ------------------------------------------------------------------ files ----

  /** Save every changed file. True when all of it is on disk. */
  const save = useCallback(async (over = false): Promise<boolean> => {
    if (!folder) return false;
    setErr(""); setConflict(false);
    const now = hist.now;
    for (const n of Object.keys(now)) {
      if (now[n] === saved[n]) continue;
      try { await game.write(folder, n, now[n], over ? undefined : saved[n]); } catch (e) {
        const text = (e as Error).message;
        setErr(text); setConflict(/changed outside/.test(text));
        return false;
      }
      setSaved((s) => ({ ...s, [n]: now[n] }));
    }
    return true;
  }, [folder, hist, saved]);

  const create = async (kind: "level" | "text") => {
    const n = kind === "level" ? `levels/${name}.level` : `${name}.arcp`;
    if (!goodFileName(name)) return setErr("a file name has only letters, digits, - and _");
    if (n in texts) return setErr(`${n} is there already`);
    const text = kind === "level" ? writeLevel(newLevel()) : `// ${n}\n`;
    try { await game.write(folder!, n, text, null); } catch (e) { return setErr((e as Error).message); }
    setErr(""); setName("");
    setHist((h) => addFile(h, n, text)); setSaved((s) => ({ ...s, [n]: text }));
    setMode(kind);
    if (kind === "level") setLevelFile(n); else setTextFile(n);
  };

  const edit = useCallback((n: string, fn: (text: string) => string, join?: string) => setHist((h) => change(h, n, fn(h.now[n]), join ? `${n} ${join}` : null)), []);
  const editArt = useCallback((fn: (a: Art) => Art, join?: string) => edit("art.txt", (t) => { const a = readArt(t); return a.ok ? writeArt(fn(a.value)) : t; }, join), [edit]);
  const editLevel = useCallback((fn: (l: Level) => Level, join?: string) => edit(levelFile, (t) => { const l = readLevel(t); return l.ok ? writeLevel(fn(l.value)) : t; }, join), [edit, levelFile]);

  // The same text is read once, so painting a level does not redraw the pictures.
  const artText = texts["art.txt"], levelText = texts[levelFile];
  const art = useMemo(() => (artText === undefined ? null : readArt(artText)), [artText]);
  const level = useMemo(() => (levelText === undefined ? null : readLevel(levelText)), [levelText]);

  // ------------------------------------------------------- check and play ----

  const run = async (kind: "check" | "play") => {
    if (starting) return;
    setStarting(true); setChecked(null);
    try {
      if (!(await save())) return;
      setAsked(hist.now);
      setJobId((await (kind === "check" ? game.check(folder!) : game.play(folder!, levelFile))).id);
    } catch (e) { setErr((e as Error).message); } finally { setStarting(false); }
  };
  useEffect(() => {
    const r = job?.state === "done" && job.kind === "game" ? (job.result as unknown as GameCheck) : null;
    if (r) setChecked({ result: r, texts: asked });
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps
  const running = starting || job?.state === "running";

  /** The problems in a file: of the compiler, or that a level or art.txt cannot be read. */
  const problems = useMemo(() => {
    const own = Object.entries(hist.now).flatMap(([n, t]): GameProblem[] => {
      const r = n === "art.txt" ? readArt(t) : n.endsWith(".level") ? readLevel(t) : null;
      return r && !r.ok ? [{ file: n, line: r.problem.line, column: 1, code: "", text: r.problem.text, hint: "", example: "" }] : [];
    });
    return [...own, ...(checked?.result.problems ?? [])];
  }, [hist.now, checked]);
  const stale = (file: string | null) => !!checked && !!file && file.endsWith(".arcp") && checked.texts[file] !== texts[file];
  const showProblem = (p: GameProblem) => { if (!p.file || !(p.file in texts)) return; setMode("text"); setTextFile(p.file); setGo({ line: p.line, column: p.column }); };

  // Undo, redo and save from the keyboard. A small input field keeps its own undo.
  useEffect(() => {
    if (!active || !folder) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "s") { e.preventDefault(); save(); return; }
      if (e.target instanceof HTMLInputElement) return;
      if (k === "z") { e.preventDefault(); setHist(e.shiftKey ? redo : undo); }
      if (k === "y") { e.preventDefault(); setHist(redo); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, folder, save]);

  // --------------------------------------------------------------- screen ----

  if (!folder || !isGame) {
    return (
      <div style={{ flex: 1, overflowY: "auto", padding: 20 }}>
        {!folder ? (
          <EmptyState seed="studio-game" title="Make a game" action={<button className="btn primary" onClick={pick}>open a folder</button>}>
            Paint levels, draw sprites and write the program in ArcProof, a language that proves a program before it runs. Pick the folder of a game, or an empty one for a new game.
            {recent.length > 0 && <div className="starters"><div className="label">recent</div>{recent.map((f) => <button key={f} className="starter" title={f} onClick={() => openFolder(f)}>{baseName(f)}</button>)}</div>}
          </EmptyState>
        ) : (
          <EmptyState seed="studio-game" title={`No game in ${baseName(folder)} yet`} action={<><button className="btn primary" onClick={() => make("lanternfall")}>start from Lanternfall</button><button className="btn" onClick={() => make("first")}>start small</button><button className="btn" onClick={close}>other folder</button></>}>
            Lanternfall is a whole platform game with pictures, sound and a level to paint on. Small is a window with a square that moves, in 50 lines, without pictures or levels. Both {arc.state?.compiler ? "work at once" : "can be played when the ArcProof compiler is here,"} and are yours to change.
          </EmptyState>
        )}
        <div style={{ maxWidth: 560, margin: "16px auto 0" }}><ArcProofOffer arc={arc} /></div>
        {err && <div className="err" style={{ textAlign: "center" }}>{err}</div>}
      </div>
    );
  }

  const file = (n: string, on: boolean, fn: () => void) => (
    <button key={n} className={`game-file${on ? " on" : ""}`} aria-current={on || undefined} onClick={fn}>
      <span className="truncate grow">{n.replace(/^(levels|library)\/|\.level$/g, "")}</span>
      {problems.some((p) => p.file === n) && <span className="led err" role="img" aria-label="has an error" />}
      {texts[n] !== saved[n] && <span className="dim" title="not saved yet">changed</span>}
    </button>
  );
  const program = (n: string) => file(n, mode === "text" && n === textFile, () => { setMode("text"); setTextFile(n); setGo(null); });
  const programs = names.filter((n) => n.endsWith(".arcp")), library = programs.filter((n) => n.startsWith("library/"));
  /** The visual editors need files that can be read; when one cannot, its text is the place to repair it. */
  const broken = (n: string, what: { line: number; text: string } | null) => (
    <div className="game-main"><div className="empty" style={{ margin: 20 }}>
      {what ? <>{n}, line {what.line}: {what.text}.<br /><button className="btn sm" style={{ marginTop: 12 }} onClick={() => showProblem({ file: n, line: what.line, column: 1, code: "", text: "", hint: "", example: "" })}>open the text</button></> : <>There is no {n} in this game.</>}
    </div></div>
  );

  const stepping = { folder, loaded, levels: () => levels.flatMap((n) => { const l = readLevel(texts[n]); return l.ok ? [l.value.rows] : []; }) };

  return (
    <div className="game">
      <div className="game-left col">
        <div className="row" style={{ gap: 6 }}>
          <span className="grow truncate mono" title={folder}>{baseName(folder)}</span>
          <button className="btn sm ghost" onClick={close}>other folder</button>
        </div>
        <div className="row wrap" style={{ gap: 6 }}>
          <button className="btn sm" disabled={!hist.past.length} title="Ctrl+Z" onClick={() => setHist(undo)}>undo</button>
          <button className="btn sm" disabled={!hist.next.length} title="Ctrl+Shift+Z" onClick={() => setHist(redo)}>redo</button>
          <button className={`btn sm${dirty.length ? " primary" : ""}`} disabled={!dirty.length} title="Ctrl+S" onClick={() => save()}>{dirty.length ? "save" : "saved"}</button>
        </div>
        {leaving && (
          <div className="agent-approval col">
            <span style={{ fontSize: 13 }}>{dirty.length === 1 ? "One file is" : `${dirty.length} files are`} not saved.</span>
            <div className="row wrap" style={{ gap: 6 }}>
              <button className="btn sm primary" onClick={async () => { if (await save()) leaving(); }}>save and go on</button>
              <button className="btn sm danger" onClick={() => leaving()}>throw away</button>
              <button className="btn sm" onClick={() => setLeaving(null)}>stay</button>
            </div>
          </div>
        )}
        {err && <div className="err" role="alert">{err}</div>}
        {conflict && (
          <div className="row wrap" style={{ gap: 6 }}>
            <button className="btn sm" title="your unsaved changes are lost" onClick={() => openFolder(folder)}>use the files on disk</button>
            <button className="btn sm danger" onClick={() => save(true)}>save over them</button>
          </div>
        )}
        <Panel title="levels" bodyClass="game-list">{levels.map((n) => file(n, mode === "level" && n === levelFile, () => { setMode("level"); setLevelFile(n); }))}</Panel>
        <Panel title="pictures" bodyClass="game-list">{file("art.txt", mode === "pictures", () => setMode("pictures"))}</Panel>
        <Panel title="program" bodyClass="game-list">
          {programs.filter((n) => !n.startsWith("library/")).map(program)}
          {library.length > 0 && <details className="game-library" open={library.some((n) => problems.some((p) => p.file === n)) || undefined}><summary>library · {library.length} files</summary>{library.map(program)}</details>}
        </Panel>
        <div className="row wrap" style={{ gap: 6 }}>
          <input className="input" style={{ flex: "1 0 100%" }} aria-label="name of a new file" placeholder="new name" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn sm" disabled={!name} onClick={() => create("level")}>+ level</button>
          <button className="btn sm" disabled={!name} onClick={() => create("text")}>+ code</button>
        </div>
        <span className="grow" />
        <ArcProofOffer arc={arc} />
        <div className="row" style={{ gap: 6 }}>
          <button className="btn grow" disabled={running} title="saves, and proves the program" onClick={() => run("check")}>check</button>
          {job?.state === "running"
            ? <button className="btn danger grow" onClick={() => api.cancelJob(job.id)}>stop</button>
            : <button className="btn primary grow" disabled={running} title={levelFile ? `saves, builds, and plays ${levelFile}` : "saves, builds and plays"} onClick={() => run("play")}>play</button>}
        </div>
        {job && job.kind === "game" && <JobStatus job={job} />}
        {checked && checked.result.proven && <div><span className="chip ok">proven</span></div>}
        {problems.length > 0 && (
          <div className="game-problems" aria-live="polite">
            {problems.map((p, i) => (
              <button key={i} className={stale(p.file) ? "stale" : ""} disabled={!p.file} title={stale(p.file) ? "from before your last change" : undefined} onClick={() => showProblem(p)}>
                <b>{p.file ?? "outside the game"}:{p.line}</b> {p.code} {p.text}
                {p.example && <small>for example with {p.example}</small>}
                {p.hint && <small>{p.hint}</small>}
              </button>
            ))}
          </div>
        )}
      </div>

      {mode === "text" ? (
        <div className="game-main wide">
          <div className="row game-bar mono" style={{ fontSize: 12 }}>
            <select className="select" aria-label="file" style={{ width: "auto", padding: "3px 30px 3px 8px" }} value={textFile} onChange={(e) => { setTextFile(e.target.value); setGo(null); }}>
              {names.map((n) => <option key={n}>{n}</option>)}
            </select>
          </div>
          {textFile in texts && <GameCode key={textFile} name={textFile} text={texts[textFile]} problems={problems.filter((p) => p.file === textFile)} stale={stale(textFile)} go={go}
            onChange={(t) => edit(textFile, () => t, `typing${Math.floor(Date.now() / 2000)}`)} />}
        </div>
      ) : !art?.ok ? broken("art.txt", art && art.problem)
        : mode === "pictures" ? <GamePictures art={art.value} edit={editArt} stepping={stepping} />
        : !level?.ok ? broken(levelFile || "level", level && level.problem)
        : <GameLevel key={levelFile} name={levelFile} level={level.value} art={art.value} edit={editLevel} stepping={stepping} />}
    </div>
  );
}
