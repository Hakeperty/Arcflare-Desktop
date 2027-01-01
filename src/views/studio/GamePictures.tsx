// Drawing the game's tiles and sprites dot by dot, with its own colors, or bringing them in from a PNG.

import { useCallback, useMemo, useState } from "react";
import { api, fileUrl } from "../../lib/api";
import { fill, freeLetter, goodSpriteName, importPixels, MAX, MEANS, put, TILE, WORDS, type Art, type Color, type Word } from "../../lib/game";
import { Field, Panel } from "../../ui/kit";
import { GameSteps, type Stepping } from "./GameSteps";
import { PaintGrid, Thumb, type Paint } from "./GamePaint";

type Edit = (fn: (a: Art) => Art, stroke?: string) => void;
/** Which picture is open: a tile by its sign or a sprite by its name. */
type Open = { kind: "tile" | "sprite"; id: string };

const hex = (c: Color) => `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
const blank = (w: number, h: number) => Array.from({ length: h }, () => ".".repeat(w));

export function GamePictures({ art, edit, stepping }: { art: Art; edit: Edit; stepping: Stepping }) {
  const [open, setOpen] = useState<Open>({ kind: "tile", id: art.tiles[0]?.sign ?? "" });
  const [frame, setFrame] = useState(0);
  const [ink, setInk] = useState("");
  const [filling, setFilling] = useState(false);
  const [inSteps, setInSteps] = useState(false);
  const [err, setErr] = useState("");

  const tile = open.kind === "tile" ? art.tiles.find((t) => t.sign === open.id) : undefined;
  const sprite = open.kind === "sprite" ? art.sprites.find((s) => s.name === open.id) : undefined;
  const w = sprite?.w ?? TILE, h = sprite?.h ?? TILE;
  const at = Math.min(frame, (sprite?.frames ?? 1) - 1);
  const rows = useMemo(() => tile?.rows ?? sprite?.rows.slice(at * h, (at + 1) * h) ?? [], [tile, sprite, at, h]);
  const color = art.colors.some((c) => c.letter === ink) ? ink : art.colors[0]?.letter ?? ".";
  const cell = Math.max(6, Math.floor(Math.min(520 / w, 440 / h)));

  /** Change the open picture (one frame of a sprite). */
  const redraw = (fn: (rows: string[]) => string[], stroke?: string) => edit((a) => ({
    ...a,
    tiles: tile ? a.tiles.map((t) => (t.sign === open.id ? { ...t, rows: fn(t.rows) } : t)) : a.tiles,
    sprites: sprite ? a.sprites.map((s) => (s.name === open.id ? { ...s, rows: [...s.rows.slice(0, at * h), ...fn(s.rows.slice(at * h, (at + 1) * h)), ...s.rows.slice((at + 1) * h)] } : s)) : a.sprites,
  }), stroke);
  const editSprite = (fn: (s: Art["sprites"][number]) => Art["sprites"][number]) => edit((a) => ({ ...a, sprites: a.sprites.map((s) => (s.name === open.id ? fn(s) : s)) }));

  const draw = useCallback((ctx: CanvasRenderingContext2D) => {
    const colors = new Map(art.colors.map((c) => [c.letter, hex(c)]));
    rows.forEach((row, y) => [...row].forEach((l, x) => { const c = colors.get(l); if (c) { ctx.fillStyle = c; ctx.fillRect(x * cell, y * cell, cell, cell); } }));
  }, [rows, art.colors, cell]);
  const paint = ({ dots, erase, stroke }: Paint) => redraw((r) => (filling && !erase
    ? (dots.length > 1 ? r : fill(r, dots[0].x, dots[0].y, color))
    : dots.reduce((to, d) => put(to, d.x, d.y, erase ? "." : color), r)), stroke);

  async function bringIn() {
    setErr("");
    try {
      const p = await api.pickFile({ title: "A PNG picture", filters: [{ name: "PNG", extensions: ["png"] }] });
      if (!p) return;
      const bits = await createImageBitmap(await (await fetch(fileUrl(p))).blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      if (bits.width * bits.height > 4_000_000) throw new Error("that picture is too large for a tile or a sprite");
      const c = new OffscreenCanvas(bits.width, bits.height), ctx = c.getContext("2d")!;
      ctx.drawImage(bits, 0, 0);
      const got = importPixels(art, ctx.getImageData(0, 0, bits.width, bits.height), w, h);
      if (tile && got.frames > 1) throw new Error(`a tile is one picture of ${TILE} by ${TILE}, and this one is ${bits.width} by ${bits.height}`);
      edit((a) => ({
        ...a, colors: got.colors,
        tiles: tile ? a.tiles.map((t) => (t.sign === open.id ? { ...t, rows: got.rows } : t)) : a.tiles,
        sprites: sprite ? a.sprites.map((s) => (s.name === open.id ? { ...s, rows: got.rows, frames: got.frames } : s)) : a.sprites,
      }));
      setFrame(0);
    } catch (e) { setErr((e as Error).message); }
  }

  const drawing = inSteps && rows.length > 0;
  const show = (o: Open) => { setOpen(o); setFrame(0); setErr(""); };
  const letter = freeLetter(art.colors.map((c) => c.letter));

  return (
    <>
      <div className={`game-main${drawing ? " wide" : ""}`}>
        {rows.length === 0 ? <div className="empty" style={{ margin: 20 }}>Choose a picture on the right, or add one.</div> : drawing ? (
          <GameSteps key={`${open.kind} ${open.id} ${at}`} {...stepping} id={`${open.kind} ${open.id} ${at}`} kind="picture" name={tile ? `tile ${tile.sign}` : open.id} w={w} h={h} rows={rows} art={art} close={() => setInSteps(false)}
            use={(make) => edit((a) => {
              const got = make(a);
              return {
                ...a, colors: got.colors,
                tiles: tile ? a.tiles.map((t) => (t.sign === open.id ? { ...t, rows: got.rows } : t)) : a.tiles,
                sprites: sprite ? a.sprites.map((s) => (s.name === open.id ? { ...s, rows: [...s.rows.slice(0, at * h), ...got.rows, ...s.rows.slice((at + 1) * h)] } : s)) : a.sprites,
              };
            })} />
        ) : <>
          <div className="row wrap game-bar">
            <button className={`btn sm${!filling ? " on" : ""}`} aria-pressed={!filling} onClick={() => setFilling(false)}>paint</button>
            <button className={`btn sm${filling ? " on" : ""}`} aria-pressed={filling} onClick={() => setFilling(true)}>fill</button>
            {tile && (
              <select className="select" aria-label="what the tile does" style={{ width: "auto", padding: "3px 30px 3px 8px" }} value={tile.word}
                onChange={(e) => edit((a) => ({ ...a, tiles: a.tiles.map((t) => (t.sign === open.id ? { ...t, word: e.target.value as Word } : t)) }))}>
                {WORDS.map((x) => <option key={x} value={x}>{x} · {MEANS[x]}</option>)}
              </select>
            )}
            <span className="grow" />
            <button className="btn sm" title="a chat model draws it from simple shapes" onClick={() => setInSteps(true)}>draw in steps</button>
            <button className="btn sm" onClick={bringIn}>import png</button>
            <button className="btn sm danger" onClick={() => edit((a) => ({ ...a, tiles: tile ? a.tiles.filter((t) => t !== tile) : a.tiles, sprites: sprite ? a.sprites.filter((s) => s !== sprite) : a.sprites }))}>remove</button>
          </div>
          {err && <div className="err" style={{ padding: "8px 12px 0" }}>{err}</div>}
          <PaintGrid w={w} h={h} cell={cell} draw={draw} paint={paint} label={tile ? `Tile ${tile.sign}` : `Sprite ${open.id}, picture ${at + 1}`}
            describe={(d) => (rows[d.y][d.x] === "." ? "see-through" : `color ${rows[d.y][d.x]}`)} />
          {sprite && (
            <div className="row wrap game-foot">
              {Array.from({ length: sprite.frames }, (_, i) => (
                <button key={i} className={`game-frame${i === at ? " on" : ""}`} aria-pressed={i === at} aria-label={`picture ${i + 1}`} onClick={() => setFrame(i)}><Thumb rows={sprite.rows.slice(i * h, (i + 1) * h)} colors={art.colors} size={40} /></button>
              ))}
              <button className="btn sm" disabled={sprite.frames >= MAX.frames} onClick={() => { editSprite((s) => ({ ...s, frames: s.frames + 1, rows: [...s.rows.slice(0, (at + 1) * h), ...rows, ...s.rows.slice((at + 1) * h)] })); setFrame(at + 1); }}>copy picture</button>
              <button className="btn sm" disabled={sprite.frames < 2} onClick={() => { editSprite((s) => ({ ...s, frames: s.frames - 1, rows: [...s.rows.slice(0, at * h), ...s.rows.slice((at + 1) * h)] })); setFrame(Math.max(0, at - 1)); }}>remove picture</button>
            </div>
          )}
        </>}
      </div>
      {!drawing && <div className="game-side col">
        <Panel title={`colors · ${art.colors.length}`}>
          <div className="game-colors">
            {art.colors.map((c) => <button key={c.letter} className={`game-color${c.letter === color ? " on" : ""}`} style={{ background: hex(c) }} aria-pressed={c.letter === color} aria-label={`color ${c.letter}, ${hex(c)}`} title={c.letter} onClick={() => setInk(c.letter)} />)}
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            {color !== "." && <input type="color" aria-label={`change color ${color}`} value={hex(art.colors.find((c) => c.letter === color)!)}
              onChange={(e) => { const n = parseInt(e.target.value.slice(1), 16); edit((a) => ({ ...a, colors: a.colors.map((c) => (c.letter === color ? { ...c, r: n >> 16, g: (n >> 8) & 255, b: n & 255 } : c)) }), `color${color}`); }} />}
            <button className="btn sm" disabled={!letter} onClick={() => { edit((a) => ({ ...a, colors: [...a.colors, { letter: letter!, r: 128, g: 128, b: 128 }] })); setInk(letter!); }}>add color</button>
          </div>
        </Panel>
        <Panel title="tiles" bodyClass="">
          <div className="game-grid">
            {art.tiles.map((t) => <button key={t.sign} className={`game-frame${tile === t ? " on" : ""}`} aria-pressed={tile === t} title={`${t.sign} ${t.word}`} aria-label={`tile ${t.sign}, ${t.word}`} onClick={() => show({ kind: "tile", id: t.sign })}><Thumb rows={t.rows} colors={art.colors} sign={t.sign} /></button>)}
          </div>
          <NewTile used={art.tiles.map((t) => t.sign)} add={(sign, word) => { edit((a) => ({ ...a, tiles: [...a.tiles, { sign, word, rows: blank(TILE, TILE), notes: [] }] })); show({ kind: "tile", id: sign }); }} />
        </Panel>
        <Panel title="sprites" bodyClass="">
          <div className="game-grid">
            {art.sprites.map((s) => <button key={s.name} className={`game-frame${sprite === s ? " on" : ""}`} aria-pressed={sprite === s} title={`${s.name} · ${s.w} by ${s.h}`} aria-label={`sprite ${s.name}`} onClick={() => show({ kind: "sprite", id: s.name })}><Thumb rows={s.rows.slice(0, s.h)} colors={art.colors} size={40} /></button>)}
          </div>
          <NewSprite used={art.sprites.map((s) => s.name)} add={(name, sw, sh) => { edit((a) => ({ ...a, sprites: [...a.sprites, { name, frames: 1, w: sw, h: sh, rows: blank(sw, sh), notes: [] }] })); show({ kind: "sprite", id: name }); }} />
        </Panel>
      </div>}
    </>
  );
}

function NewTile({ used, add }: { used: string[]; add: (sign: string, word: Word) => void }) {
  const [sign, setSign] = useState("");
  const good = /^[!-~]$/.test(sign) && sign !== "." && !used.includes(sign);
  return (
    <form className="row game-new" onSubmit={(e) => { e.preventDefault(); if (good) { add(sign, "solid"); setSign(""); } }}>
      <input className="input" aria-label="sign of a new tile" placeholder="sign, as #" maxLength={1} value={sign} onChange={(e) => setSign(e.target.value)} />
      <button className="btn sm" disabled={!good} title={used.includes(sign) ? "this sign is used already" : undefined}>add tile</button>
    </form>
  );
}

function NewSprite({ used, add }: { used: string[]; add: (name: string, w: number, h: number) => void }) {
  const [name, setName] = useState("");
  const [size, setSize] = useState({ w: "8", h: "8" });
  const w = Number(size.w), h = Number(size.h);
  const fits = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX.sprite;
  const good = goodSpriteName(name) && !used.includes(name) && fits(w) && fits(h) && used.length < MAX.sprites;
  return (
    <form className="col game-new" onSubmit={(e) => { e.preventDefault(); if (good) { add(name, w, h); setName(""); } }}>
      <input className="input" aria-label="name of a new sprite" placeholder="name, as bird" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} />
      <div className="row">
        <Field label="width"><input className="input" type="number" min={1} max={MAX.sprite} value={size.w} onChange={(e) => setSize({ ...size, w: e.target.value })} /></Field>
        <Field label="height"><input className="input" type="number" min={1} max={MAX.sprite} value={size.h} onChange={(e) => setSize({ ...size, h: e.target.value })} /></Field>
      </div>
      <button className="btn sm" disabled={!good}>add sprite</button>
    </form>
  );
}
