// Painting a level with the game's tiles, and placing its start, goal and enemies.

import { useCallback, useEffect, useMemo, useState } from "react";
import { fill, isBlank, levelProblems, MAX, MEANS, placeTile, resizeLevel, TILE, type Art, type Dot, type Level } from "../../lib/game";
import { Field, Panel } from "../../ui/kit";
import { drawRows, drawSign, PaintGrid, Thumb, type Paint } from "./GamePaint";

type Edit = (fn: (l: Level) => Level, stroke?: string) => void;

export function GameLevel({ name, level, art, edit }: { name: string; level: Level; art: Art; edit: Edit }) {
  const [picked, setSign] = useState("#");
  const [filling, setFilling] = useState(false);
  const [zoom, setZoom] = useState(2);
  const [mark, setMark] = useState<Dot | null>(null);
  const sign = art.tiles.some((t) => t.sign === picked) ? picked : ".";
  const problems = useMemo(() => levelProblems(level, art), [level, art]);
  const pictures = useMemo(() => new Map(art.tiles.map((t) => [t.sign, isBlank(t.rows) ? null : drawRows(t.rows, art.colors)])), [art]);
  useEffect(() => setMark(null), [level, name]);

  const draw = useCallback((ctx: CanvasRenderingContext2D) => {
    const s = TILE * zoom;
    level.rows.forEach((row, y) => [...row].forEach((c, x) => {
      if (c === ".") return;
      const p = pictures.get(c);
      if (p) ctx.drawImage(p, x * s, y * s, s, s);
      else if (p === null) drawSign(ctx, c, x * s, y * s, s);
      else { ctx.lineWidth = 1; ctx.strokeStyle = "#ff4d3d"; ctx.strokeRect(x * s + 1.5, y * s + 1.5, s - 3, s - 3); }
    }));
  }, [level, pictures, zoom]);

  const paint = ({ dots, erase, stroke }: Paint) => edit((l) => {
    const c = erase ? "." : sign;
    // Dragging does not fill again: only the click that starts a stroke is one place.
    if (filling && !erase) return dots.length > 1 ? l : { ...l, rows: fill(l.rows, dots[0].x, dots[0].y, c) };
    return dots.reduce((to, d) => placeTile(to, art, d.x, d.y, c), l);
  }, stroke);

  const what = (c: string) => {
    if (c === ".") return "empty";
    const t = art.tiles.find((x) => x.sign === c);
    return t ? `${c} ${t.word}` : `${c} has no tile`;
  };
  const isStart = art.tiles.find((t) => t.sign === sign)?.word === "start";
  const thing = (w: string) => ["start", "goal", "walker"].includes(w);
  const list = (title: string, tiles: Art["tiles"], empty: boolean) => (
    <Panel title={title} bodyClass="game-list">
      {empty && <button className={`game-pick${sign === "." ? " on" : ""}`} aria-pressed={sign === "."} onClick={() => setSign(".")}><Thumb rows={["."]} colors={[]} /><span><b>.</b> empty<small>takes a tile away</small></span></button>}
      {tiles.map((t) => (
        <button key={t.sign} className={`game-pick${sign === t.sign ? " on" : ""}`} aria-pressed={sign === t.sign} onClick={() => { setSign(t.sign); if (t.word === "start") setFilling(false); }}>
          <Thumb rows={t.rows} colors={art.colors} sign={t.sign} /><span><b>{t.sign}</b> {t.word}<small>{MEANS[t.word]}</small></span>
        </button>
      ))}
    </Panel>
  );

  return (
    <>
      <div className="game-main">
        <div className="row wrap game-bar">
          <button className={`btn sm${!filling ? " on" : ""}`} aria-pressed={!filling} onClick={() => setFilling(false)}>paint</button>
          <button className={`btn sm${filling ? " on" : ""}`} aria-pressed={filling} disabled={isStart} onClick={() => setFilling(true)}>fill</button>
          <span className="grow" />
          <Size label="columns" value={level.w} max={MAX.levelW} set={(w) => edit((l) => resizeLevel(l, w, l.h))} />
          <Size label="rows" value={level.h} max={MAX.levelH} set={(h) => edit((l) => resizeLevel(l, l.w, h))} />
          <span className="row" style={{ gap: 4 }}>
            {[1, 2, 3, 4].map((z) => <button key={z} className={`btn sm${zoom === z ? " on" : ""}`} aria-pressed={zoom === z} aria-label={`zoom ${z}`} onClick={() => setZoom(z)}>{z}×</button>)}
          </span>
        </div>
        <PaintGrid w={level.w} h={level.h} cell={TILE * zoom} draw={draw} paint={paint} mark={mark}
          label={`Level ${name}, ${level.w} by ${level.h}`} describe={(d) => what(level.rows[d.y][d.x])} />
        <div className="row wrap game-foot">
          {problems.length === 0 && <span className="chip ok">this level can be played</span>}
          {problems.map((p) => p.at
            ? <button key={p.text} className="chip warn" style={{ background: "none", cursor: "pointer" }} title="show the place" onClick={() => setMark({ ...p.at! })}>{p.text}</button>
            : <span key={p.text} className="chip warn">{p.text}</span>)}
        </div>
      </div>
      <div className="game-side col">
        {list("tiles", art.tiles.filter((t) => !thing(t.word)), true)}
        {list("things", art.tiles.filter((t) => thing(t.word)), false)}
      </div>
    </>
  );
}

/** A size that is used when it is finished, so typing 60 does not first cut the level to 6. */
function Size({ label, value, max, set }: { label: string; value: number; max: number; set: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const use = () => { const n = Math.round(Number(text)); if (n >= 1 && n <= max) set(n); else setText(String(value)); };
  return (
    <Field label={label}>
      <input className="input" type="number" min={1} max={max} value={text} style={{ width: 76, padding: "3px 8px" }}
        onChange={(e) => setText(e.target.value)} onBlur={use} onKeyDown={(e) => { if (e.key === "Enter") use(); }} />
    </Field>
  );
}
