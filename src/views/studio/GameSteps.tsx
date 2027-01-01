// A chat model draws a sprite, a tile or a level from simple shapes, one step at a time. Every step stays here as a layer
// that can be looked at, hidden, changed, made again or left out. Nothing in the game changes until "use this".

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, on, uid, type LoadedModel } from "../../lib/api";
import { isBlank, TILE, type Art } from "../../lib/game";
import { byItself, drawSteps, makeStep, nextStep, planned, stuck, titleOf, underOf, type Canvas, type Drawn, type Step } from "../../lib/steps";
import { createBatcher } from "../../lib/stream";
import { Field } from "../../ui/kit";
import { drawLevel, drawRows, tilePictures } from "./GamePaint";

/** `levels` gives the rows of every level of the game. */
export type Stepping = { folder: string; loaded: LoadedModel | null; levels: () => string[][] };
/** What is kept of a drawing. `seen` is the picture in the game when it was last used or begun: when that changed by hand, the steps no longer fit it. */
type Kept = { key: string; subject: string; base: string[]; steps: Step[]; seen: string; used: boolean };

const STORE = "arcflare.game.steps";
const KEEP = 20;
const readKept = (): Kept[] => { try { const k = JSON.parse(localStorage.getItem(STORE) || "[]"); return Array.isArray(k) ? k : []; } catch { return []; } };
const empty = (w: number, h: number) => Array.from({ length: h }, () => ".".repeat(w));

export function GameSteps({ folder, loaded, levels, id, kind, name, w, h, rows, art, use, close }: Stepping & {
  id: string; kind: Canvas["kind"]; name: string; w: number; h: number; rows: string[]; art: Art;
  use: (make: (art: Art) => Drawn) => void; close: () => void;
}) {
  const key = `${folder} ${id} ${w} ${h}`;
  const [first] = useState(() => readKept().find((k) => k.key === key && k.seen === rows.join("")));
  const [subject, setSubject] = useState(first?.subject ?? "");
  const [base, setBase] = useState(first?.base ?? empty(w, h));
  const [steps, setSteps] = useState<Step[]>(first?.steps ?? []);
  const [seen, setSeen] = useState(rows.join(""));
  const [used, setUsed] = useState(first?.used ?? false); // what is in the game came from these steps
  const [at, setAt] = useState(steps.length); // how many steps are shown
  const [wish, setWish] = useState("");
  const [live, setLive] = useState<Step | null>(null);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const chat = useRef<string | null>(null);
  const stopped = useRef(false);

  useEffect(() => () => { stopped.current = true; if (chat.current) api.stopChat(chat.current); }, []);
  useEffect(() => {
    if (!steps.length) return;
    try { localStorage.setItem(STORE, JSON.stringify([{ key, subject, base, steps, seen, used }, ...readKept().filter((k) => k.key !== key)].slice(0, KEEP))); } catch { /* full or blocked: the steps last until this is closed */ }
  }, [key, subject, base, steps, seen, used]);

  const [under] = useState(() => (kind === "level" ? underOf(levels(), art) : undefined));
  const canvas: Canvas = useMemo(() => ({ kind, w, h, base, under }), [kind, w, h, base, under]);
  const shown = steps.slice(0, at);
  const all = useMemo(() => Array.from({ length: steps.length + 1 }, (_, i) => drawSteps(canvas, art, steps.slice(0, i))), [canvas, art, steps]);
  const now = useMemo(() => (live ? drawSteps(canvas, art, [...steps.slice(0, at), live]) : all[at]), [live, canvas, art, steps, at, all]);
  const next = nextStep(canvas, shown), open = at > 0 ? steps[at - 1] : null;
  const running = live !== null;

  async function ask(messages: Parameters<typeof api.chat>[1]["messages"], most: number, step: string): Promise<string> {
    const request = `draw-${uid()}`;
    let text = "", full = false;
    const batch = createBatcher((b) => { text += b.content; setLive({ id: step, text }); if (!full && stuck(text, most)) { full = true; api.stopChat(request); } });
    const off = on("chat:delta", (d) => { if (d.requestId === request && d.kind === "content") batch.push("content", d.text); });
    chat.current = request;
    setLive({ id: step, text: "" });
    // code: false, because shapes are no program and the guide to ArcProof would only be in the way.
    try { return (await api.chat(request, { messages, temperature: 0.5, maxTokens: 2500, code: false })).text; } catch (e) { if (full) return text; throw e; } finally { off(); batch.cancel(); chat.current = null; }
  }

  /** Make steps on top of the first `from`; later ones are replaced. */
  async function go(from: number, until: number, wishFor = "") {
    stopped.current = false;
    setErr(""); setNote("");
    let done = steps.slice(0, from);
    setAt(from);
    try {
      do {
        const which = nextStep(canvas, done);
        setLive({ id: which, text: "" });
        const { step, problem } = await makeStep((m, most) => { if (stopped.current) throw new Error("stopped"); return ask(m, most, which); }, canvas, art, done, which, subject, done.length === from ? wishFor : "");
        if (stopped.current) break;
        done = [...done, step];
        setSteps(done); setAt(done.length);
        setNote(problem ? `Look at "${titleOf(canvas, which)}": ${problem}. You can make it again or change its shapes.` : "");
        setWish("");
      } while (done.length < until);
    } catch (e) { if (!stopped.current) setErr((e as Error).message); } finally { setLive(null); }
  }
  const stop = () => { stopped.current = true; if (chat.current) api.stopChat(chat.current); };
  const change = (patch: Partial<Step>) => setSteps((all) => all.map((s, i) => (i === at - 1 ? { ...s, ...patch } : s)));
  const put = () => { const result = drawSteps(canvas, art, shown); setSeen(result.rows.join("")); setUsed(true); use((a) => drawSteps(canvas, a, shown)); setNote(`This is in the game now. Undo takes it back.`); };
  const replaces = !isBlank(rows) && base.join() !== rows.join() && !(used && rows.join("") === seen);
  const ready = !!loaded || byItself(next) !== null;

  return (
    <>
      <div className="row wrap game-bar">
        <b style={{ fontSize: 13 }}>{kind === "level" ? "build" : "draw"} {name} in steps</b>
        <span className="grow" />
        <button className="btn sm primary" disabled={running || at === 0} title={replaces ? "what is there now is replaced; undo takes it back" : undefined} onClick={put}>{replaces ? "replace with this" : "use this"}</button>
        <button className="btn sm" onClick={close}>close</button>
      </div>
      <div className="game-steps">
        <div className="gridbg game-stage"><Shown kind={kind} drawn={now} art={art} size={kind === "level" ? 2 : Math.max(6, Math.floor(Math.min(520 / w, 440 / h)))} label={`${name} after ${at} steps`} /></div>
        <div className="col">
          <Field label={kind === "level" ? "what the level is" : "what to draw"}>
            <textarea className="textarea" disabled={running} maxLength={500} value={subject} placeholder={kind === "level" ? "a hill with a deep gap in the middle" : "a green slime with big eyes"} onChange={(e) => setSubject(e.target.value)} />
          </Field>
          {steps.length === 0 && !isBlank(rows) && <label className="row" style={{ gap: 6, fontSize: 13 }}><input type="checkbox" disabled={running} checked={base === rows} onChange={(e) => setBase(e.target.checked ? rows : empty(w, h))} />start from what is there now</label>}
          {shown.length > 0 && !byItself(next) && <Field label="wish for this step"><input className="input" disabled={running} maxLength={300} value={wish} placeholder={kind === "level" ? "more platforms on the right" : "a red hat"} onChange={(e) => setWish(e.target.value)} /></Field>}
          {running ? <button className="btn danger" onClick={stop}>stop</button> : <>
            <button className="btn primary" disabled={!ready} onClick={() => go(at, at + 1, wish)}>next: {titleOf(canvas, next)}</button>
            {at < planned(canvas) && <button className="btn" disabled={!loaded} onClick={() => go(at, planned(canvas), wish)}>do all steps</button>}
            {open && !byItself(open.id) && <button className="btn" disabled={!loaded} onClick={() => go(at - 1, at, wish)}>make "{titleOf(canvas, open.id)}" again</button>}
          </>}
          {!loaded && <div className="dim" style={{ fontSize: 12 }}>A chat model draws here. Load one under Models first. No image generator is needed.</div>}
          {running && <div className="dim" role="status" style={{ fontSize: 12 }}>drawing {titleOf(canvas, live.id)}</div>}
          {err && <div className="err" role="alert">{err}</div>}
          {note && <div className="dim" role="status" style={{ fontSize: 12 }}>{note}</div>}
          {open && !running && <>
            <label className="row" style={{ gap: 6, fontSize: 13 }}><input type="checkbox" checked={!open.hidden} onChange={(e) => change({ hidden: !e.target.checked })} />show "{titleOf(canvas, open.id)}"</label>
            <Field label="its shapes, yours to change"><textarea className="textarea" spellCheck={false} rows={9} style={{ font: "12px/1.5 var(--mono)", whiteSpace: "pre" }} value={open.text} onChange={(e) => change({ text: e.target.value })} /></Field>
          </>}
        </div>
      </div>
      {steps.length > 0 && (
        <div className="row wrap game-foot" style={{ alignItems: "flex-start" }}>
          {all.map((d, i) => (
            <span key={i} className={`game-step${steps[i - 1]?.hidden ? " off" : ""}`}>
              <button className={`game-frame${i === at ? " on" : ""}`} aria-pressed={i === at} disabled={running} aria-label={i ? `after step ${i}, ${titleOf(canvas, steps[i - 1].id)}` : "before the first step"} onClick={() => { setAt(i); setNote(""); }}><Shown kind={kind} drawn={d} art={art} fit={kind === "level" ? 110 : 52} /></button>
              {i ? titleOf(canvas, steps[i - 1].id) : "before"}
            </span>
          ))}
          {at < steps.length && <span className="dim" style={{ fontSize: 12, alignSelf: "center" }}>The next step replaces the ones after this.</span>}
        </div>
      )}
    </>
  );
}

/** A picture or a level, each dot or half tile `size` large, or made to `fit` a width. */
function Shown({ kind, drawn, art, size = 1, fit, label }: { kind: Canvas["kind"]; drawn: Drawn; art: Art; size?: number; fit?: number; label?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pictures = useMemo(() => tilePictures(art), [art]);
  const w = drawn.rows[0].length, h = drawn.rows.length, cell = kind === "level" ? TILE * size : size;
  useLayoutEffect(() => {
    const ctx = ref.current!.getContext("2d")!;
    ctx.clearRect(0, 0, w * cell, h * cell);
    ctx.imageSmoothingEnabled = false;
    if (kind === "level") drawLevel(ctx, drawn.rows, pictures, cell);
    else ctx.drawImage(drawRows(drawn.rows, drawn.colors), 0, 0, w * cell, h * cell);
  }, [kind, drawn, pictures, w, h, cell]);
  const scale = fit ? Math.min(fit / (w * cell), 52 / (h * cell)) : 1;
  return <canvas ref={ref} width={w * cell} height={h * cell} role={label ? "img" : undefined} aria-label={label} aria-hidden={!label || undefined} style={{ display: "block", width: w * cell * scale, maxWidth: "100%", height: fit ? h * cell * scale : "auto", imageRendering: kind === "level" && fit ? "auto" : "pixelated" }} />;
}
