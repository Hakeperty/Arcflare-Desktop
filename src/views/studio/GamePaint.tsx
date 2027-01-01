// The two things the level and the picture editor share: a grid to paint on, and a small picture of a tile or a sprite.

import { useLayoutEffect, useRef, useState } from "react";
import { between, isBlank, type Art, type Color, type Dot } from "../../lib/game";

/** Draw rows of letters, one dot each. */
export function drawRows(rows: string[], colors: Color[]): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = rows[0]?.length || 1;
  c.height = rows.length || 1;
  const ctx = c.getContext("2d")!;
  const ink = new Map(colors.map((k) => [k.letter, `rgb(${k.r},${k.g},${k.b})`]));
  rows.forEach((row, y) => [...row].forEach((l, x) => { const i = ink.get(l); if (i) { ctx.fillStyle = i; ctx.fillRect(x, y, 1, 1); } }));
  return c;
}

/** A tile without a picture, as its sign in a frame, so that it can be found in a level. */
export function drawSign(ctx: CanvasRenderingContext2D, sign: string, x: number, y: number, size: number) {
  ctx.strokeStyle = ctx.fillStyle = "#ffb224";
  ctx.lineWidth = Math.max(1, Math.floor(size / 16));
  ctx.strokeRect(x + 1.5, y + 1.5, size - 3, size - 3);
  ctx.font = `bold ${Math.round(size * 0.7)}px monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(sign, x + size / 2, y + size / 2 + size / 16);
}

/** The tiles of a game ready to draw, by sign. Null for one without a picture. */
export const tilePictures = (art: Art) => new Map(art.tiles.map((t) => [t.sign, isBlank(t.rows) ? null : drawRows(t.rows, art.colors)]));

/** A level with its tiles, each `s` large. A sign without a tile is a red frame. */
export function drawLevel(ctx: CanvasRenderingContext2D, rows: string[], pictures: ReturnType<typeof tilePictures>, s: number) {
  rows.forEach((row, y) => [...row].forEach((c, x) => {
    if (c === ".") return;
    const p = pictures.get(c);
    if (p) ctx.drawImage(p, x * s, y * s, s, s);
    else if (p === null) drawSign(ctx, c, x * s, y * s, s);
    else { ctx.lineWidth = 1; ctx.strokeStyle = "#ff4d3d"; ctx.strokeRect(x * s + 1.5, y * s + 1.5, s - 3, s - 3); }
  }));
}

export function Thumb({ rows, colors, size = 32, sign }: { rows: string[]; colors: Color[]; size?: number; sign?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current!, from = drawRows(rows, colors), scale = Math.max(1, Math.floor(size / Math.max(from.width, from.height)));
    c.width = c.height = size;
    const ctx = c.getContext("2d")!;
    if (sign && isBlank(rows)) return drawSign(ctx, sign, 0, 0, size);
    ctx.imageSmoothingEnabled = false;
    const w = Math.min(size, from.width * scale), h = Math.min(size, from.height * scale);
    ctx.drawImage(from, Math.floor((size - w) / 2), Math.floor((size - h) / 2), w, h);
  }, [rows, colors, size, sign]);
  return <canvas ref={ref} className="game-thumb" style={{ width: size, height: size }} aria-hidden />;
}

/** One piece of painting: the places, the right button or Delete, and an id that is the same for a whole stroke. */
export type Paint = { dots: Dot[]; erase: boolean; stroke: string };
let strokes = 0;

/**
 * A grid of w by h cells to paint on with the mouse or the keyboard (arrows move, Space paints, Delete empties).
 * `draw` fills the canvas; `cell` is how large one cell is on the screen.
 */
export function PaintGrid({ w, h, cell, draw, paint, label, describe, mark }: {
  w: number; h: number; cell: number; draw: (ctx: CanvasRenderingContext2D) => void; paint: (p: Paint) => void;
  label: string; describe: (at: Dot) => string; mark?: Dot | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const marked = useRef<HTMLDivElement>(null);
  const last = useRef<(Paint & { at: Dot }) | null>(null);
  const [cursor, setCursor] = useState<Dot | null>(null);

  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w * cell, h * cell);
    draw(ctx);
    if (cell < 8) return;
    ctx.fillStyle = "rgba(255,255,255,.07)";
    for (let x = 1; x < w; x++) ctx.fillRect(x * cell, 0, 1, h * cell);
    for (let y = 1; y < h; y++) ctx.fillRect(0, y * cell, w * cell, 1);
  }, [w, h, cell, draw]);
  useLayoutEffect(() => { marked.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [mark]);

  const place = (e: React.PointerEvent): Dot => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: Math.floor((e.clientX - r.left) / cell), y: Math.floor((e.clientY - r.top) / cell) };
  };
  const inside = (d: Dot) => d.x >= 0 && d.y >= 0 && d.x < w && d.y < h;
  const at = cursor && inside(cursor) ? cursor : null;
  const box = (d: Dot) => ({ left: d.x * cell, top: d.y * cell, width: cell, height: cell });

  return (
    <div className="col" style={{ gap: 6, minHeight: 0, flex: 1 }}>
      <div className="gridbg game-stage">
        <div style={{ position: "relative", width: w * cell, height: h * cell, margin: "auto", flex: "none" }}>
          <canvas ref={canvas} width={w * cell} height={h * cell} className="game-canvas" tabIndex={0} role="application" aria-label={`${label}. Arrows move, Space paints, Delete empties.`}
            onContextMenu={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              if (e.button !== 0 && e.button !== 2) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              const d = place(e), p = { dots: [d], erase: e.button === 2, stroke: `stroke${++strokes}` };
              last.current = { ...p, at: d };
              setCursor(d);
              paint(p);
            }}
            onPointerMove={(e) => {
              const d = place(e), l = last.current;
              if (!cursor || d.x !== cursor.x || d.y !== cursor.y) setCursor(d);
              if (!l || (d.x === l.at.x && d.y === l.at.y)) return;
              paint({ dots: between(l.at, d), erase: l.erase, stroke: l.stroke });
              l.at = d;
            }}
            onPointerUp={() => { last.current = null; }}
            onPointerCancel={() => { last.current = null; }}
            onPointerLeave={() => { if (!last.current) setCursor(null); }}
            onKeyDown={(e) => {
              if (e.ctrlKey || e.metaKey || e.altKey) return;
              const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
              const erase = e.key === "Delete" || e.key === "Backspace";
              const now = at ?? { x: 0, y: 0 };
              if (by) setCursor(at ? { x: Math.max(0, Math.min(w - 1, now.x + by[0])), y: Math.max(0, Math.min(h - 1, now.y + by[1])) } : now);
              else if (e.key === " " || erase) { setCursor(now); paint({ dots: [now], erase, stroke: `stroke${++strokes}` }); }
              else return;
              e.preventDefault();
            }} />
          {at && <div className="game-cursor" style={box(at)} />}
          {mark && <div ref={marked} className="game-mark" style={box(mark)} />}
        </div>
      </div>
      <div className="mono dim" style={{ fontSize: 12, padding: "0 12px 8px", minHeight: 26 }} aria-live="polite">
        {at ? `column ${at.x + 1}, row ${at.y + 1} · ${describe(at)}` : "left button paints, right button empties"}
      </div>
    </div>
  );
}
