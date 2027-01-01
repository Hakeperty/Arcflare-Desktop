// Drawing a sprite, a tile or a level with a chat model instead of an image generator. The model writes simple shapes as
// text, one a line, and this file draws them. It works in steps: first only big shapes, then parts, light and details on
// top. Every step keeps its own shapes, so a step can be hidden, changed, made again or left out.
//
//   circle red 2 1 13 8 // cap        rect # 0 24 39 27 // ground
//
// Every shape is the box it fills: left, top, right, bottom. Small models were tried with a corner and a size for one shape
// and a center for another, and put a stem beside its cap.

import type { ChatMessage } from "./api";
import { between, importPixels, isBlank, levelProblems, placeTile, TILE, WORDS, type Art, type Color, type Level, type Tile, type Word } from "./game";

/** What is drawn on: one picture of w by h dots, or a level of w by h tiles. `base` is what is there before the first step, `under` is of underOf. */
export type Canvas = { kind: "picture" | "level"; w: number; h: number; base: string[]; under?: Map<string, string> };
export type Step = { id: string; text: string; hidden?: boolean };
type Shape = { kind: string; ink: string; n: number[]; label: string; mirror?: boolean };
type Rgb = [number, number, number];

// How many numbers each shape has. More words for the same shape, as models write them.
const NUMBERS: Record<string, number> = { rect: 4, circle: 4, triangle: 4, line: 4, dot: 2, outline: 0, shade: 0 };
const SAME: Record<string, string> = { rectangle: "rect", square: "rect", box: "rect", ellipse: "circle", oval: "circle", pixel: "dot", point: "dot" };
const SHAPE = new RegExp(`^[^a-z]*(${[...Object.keys(NUMBERS), ...Object.keys(SAME)].sort((a, b) => b.length - a.length).join("|")})\\b(?:\\s+|\\s*[:(]\\s*|$)(.*)$`, "i");
/** The most shapes of one step. */
export const MOST = 60;

const NAMED: Record<string, Rgb> = {
  black: [24, 22, 32], white: [244, 242, 234], gray: [130, 134, 150], grey: [130, 134, 150], silver: [184, 190, 204], red: [208, 58, 52],
  orange: [236, 134, 50], yellow: [250, 210, 80], gold: [222, 168, 48], green: [76, 160, 72], blue: [60, 110, 200], navy: [38, 48, 98],
  cyan: [88, 196, 212], teal: [44, 140, 140], purple: [130, 80, 180], pink: [238, 140, 170], brown: [122, 78, 48], tan: [200, 160, 110],
  beige: [232, 212, 170], cream: [250, 236, 200], skin: [240, 196, 156],
};
const mix = (a: Rgb, b: Rgb, part: number): Rgb => a.map((v, i) => Math.round(v + (b[i] - v) * part)) as Rgb;
const light = (c: Rgb) => mix(c, [255, 246, 208], 0.3), dark = (c: Rgb) => mix(c, [22, 18, 50], 0.32);

/** A color in words ("dark green") or as #rrggbb. Null when no word of it is a color. */
function colorOf(words: string): Rgb | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(words);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as Rgb;
  const all = words.toLowerCase().replace(/^(dark|light)(?=[a-z])/, "$1 ").split(/[\s_-]+/);
  const c = NAMED[all.findLast((w) => w in NAMED) ?? ""];
  return !c ? null : all.includes("dark") ? dark(c) : all.includes("light") ? light(c) : c;
}

/** The shapes in an answer, and the lines that were meant as shapes and cannot be drawn. Everything else is skipped. */
export function readShapes(text: string, kind: Canvas["kind"], signs: string[] = []): { shapes: Shape[]; bad: string[] } {
  const shapes: Shape[] = [], bad: string[] = [];
  for (const line of text.replace(/^[\s\S]*<\/think>|<think>[\s\S]*$/, "").split("\n")) {
    const m = SHAPE.exec(line.trim());
    if (!m) continue;
    const word = m[1].toLowerCase(), rest = m[2];
    let ink = "", after = "";
    if (kind === "level") {
      const q = /^(["'`])(.)\1\s*(.*)$/.exec(rest) ?? /^()(.)(?=[\s,])(.*)$/.exec(rest) ?? /^()(empty)\b(.*)$/i.exec(rest);
      if (q) { ink = q[2].length > 1 ? "." : q[2]; after = q[3]; }
      if (ink !== "." && !signs.includes(ink)) ink = "";
    } else {
      const q = /^(#[0-9a-f]{6}|[a-z]+(?:[ _-]+[a-z]+)*)(.*)$/i.exec(rest);
      const words = (q?.[1] ?? "").trim().toLowerCase().replace(/\b(dark|light)er(?= [a-z]{3})/, "$1");
      after = q?.[2] ?? "";
      const asIs = /\b(lighter|darker|empty|clear)\b/.exec(words)?.[1];
      ink = asIs ? (asIs === "clear" ? "empty" : asIs) : colorOf(words) ? (words[0] === "#" ? words : words.split(/[\s_-]+/).filter((x) => x in NAMED || /^(dark|light)/.test(x)).join(" ")) : "";
    }
    const [numbers, note = ""] = after.split(/\/\/|\s#\s/);
    let n = [...numbers.matchAll(/(?<![\w.])-?\d+(?:\.\d+)?/g)].map((x) => Math.max(-999, Math.min(999, Number(x[0]))));
    const shape = SAME[word] ?? word;
    if (shape === "circle" && n.length === 3) n = [n[0] - n[2], n[1] - n[2], n[0] + n[2], n[1] + n[2]]; // a center and a radius
    n = n.slice(0, NUMBERS[shape]);
    // A right side that is left of the left one: the model wrote a width and a height.
    if (["rect", "circle", "triangle"].includes(shape) && (n[2] < n[0] || n[3] < n[1])) n = [n[0], n[1], n[0] + n[2] - 1, n[1] + n[3] - 1];
    if ((!ink && shape !== "shade") || n.length < NUMBERS[shape] || (shape !== "line" && (n[2] < n[0] || n[3] < n[1]))) { bad.push(line.trim().slice(0, 80)); continue; }
    const mirror = /\bmirror/i.test(numbers) || undefined;
    if (shapes.length < MOST) shapes.push({ kind: shape, ink, n, mirror, label: (note || numbers.replace(/^.*\d/, "").replace(/\bmirror\w*/i, "")).replace(/[^\w ,'-]/g, "").trim().slice(0, 40) });
  }
  return { shapes, bad };
}

export const writeShapes = (shapes: Shape[]) => shapes.map((s) => [s.kind, s.ink, ...s.n, s.mirror && "mirror"].filter((x) => x !== undefined && x !== "").join(" ") + (s.label ? ` // ${s.label}` : "")).join("\n");

/** A shape that is mirrored is two shapes, as two eyes. */
const unfold = (shapes: Shape[], w: number): Shape[] => shapes.flatMap((s) => {
  if (!s.mirror) return [s];
  const one = { ...s, mirror: undefined }, n = s.n.map((v, i) => (i % 2 ? v : w - 1 - v));
  return [one, { ...one, n: s.kind === "line" || s.kind === "dot" ? n : [n[2], n[1], n[0], n[3]] }];
});

/** Every place that a shape covers, inside the canvas. */
function places({ kind, n }: Shape, w: number, h: number): { x: number; y: number }[] {
  const [a, b, c, d] = n.map(Math.round), on = (p: { x: number; y: number }) => p.x >= 0 && p.y >= 0 && p.x < w && p.y < h;
  if (kind === "dot") return [{ x: a, y: b }].filter(on);
  if (kind === "line") return between({ x: a, y: b }, { x: c, y: d }).filter(on);
  const cx = (a + c) / 2, cy = (b + d) / 2, rx = (c - a + 1) / 2, ry = (d - b + 1) / 2;
  const inside = (x: number, y: number) => x >= a && x <= c && y >= b && y <= d && (
    kind === "circle" ? ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= (Math.min(rx, ry) < 2 ? 0.87 : 1) // without its corners also when it is 3 wide
    : kind !== "triangle" || Math.abs(x - cx) <= ((y - b + 1) / (d - b + 1)) * rx);
  const out = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inside(x, y)) out.push({ x, y });
  return out;
}

/** The big shapes moved and sized to fill the canvas, standing at the bottom in the middle. Models leave them small or half outside. */
function fit(shapes: Shape[], w: number, h: number): Shape[] {
  const free = w > TILE || h > TILE ? 1 : 0; // room for the outline
  const xs = shapes.flatMap((s) => [s.n[0], s.n[2] ?? s.n[0]]), ys = shapes.flatMap((s) => [s.n[1], s.n[3] ?? s.n[1]]);
  const left = Math.min(...xs), top = Math.min(...ys), wide = Math.max(...xs) - left + 1, high = Math.max(...ys) - top + 1;
  const by = Math.min((w - 2 * free) / wide, (h - 2 * free) / high);
  const dx = (w - wide * by) / 2, dy = h - free - high * by;
  // Of a right or bottom side (the third and fourth number) the far edge of the dot is scaled, so that shapes that touched still do.
  const place = (v: number, i: number) => {
    const far = i > 1 ? 1 : 0;
    return Math.round(i % 2 ? (v - top + far) * by + dy : (v - left + far) * by + dx) - far;
  };
  return shapes.map((s) => ({ ...s, n: s.n.map(place) }));
}

// ------------------------------------------------------------------ steps ----

type Plan = { id: string; title: string; ask: string; most: number; /** Tiles a level step may use. */ words?: Word[]; /** Only on what is drawn already. */ within?: boolean; /** Drawn without a model. */ own?: string };

const PICTURE: Plan[] = [
  { id: "block", title: "big shapes", most: 10, ask: "Step 1, big shapes. Draw only what makes the outline of the whole thing: 2 to 7 large shapes in flat colors, each in its own color. They touch or overlap, they are centered, and together they fill the canvas from top to bottom. No eyes and no small parts." },
  { id: "parts", title: "parts", most: 14, ask: "Step 2, parts. Draw 3 to 8 smaller shapes on top of the big ones, for the parts that make it easy to recognize. Each has another color than what is under it. Look at the numbers of the big shapes, so that each part sits where it belongs. Do not draw the big shapes again." },
  // Small models put light in random patches. Where an edge is, the app knows.
  { id: "light", title: "light and shadow", most: 1, ask: "", own: "shade" },
  { id: "details", title: "details", most: 12, within: true, ask: "Step 4, details. Draw 2 to 8 very small shapes on top, 1 or 2 dots large: eyes, buttons, stripes, a shine. Look at the numbers of the shapes, so that each detail sits on the right one. Cover only little." },
];
const LEVEL: Plan[] = [
  { id: "block", title: "ground", most: 12, words: ["solid"], ask: "Step 1, ground. Draw 4 to 8 pieces of ground from left to right, each 8 or more columns wide, with different heights. They all reach down to the bottom row. Between some of them leave a gap of 2 to 4 columns to jump over, and let the others touch. Together they cover the whole width." },
  { id: "parts", title: "platforms", most: 16, words: ["solid", "ledge"], ask: "Step 2, platforms. Draw 4 to 10 platforms in the air, each 3 to 6 columns wide and 1 row high, spread from left to right. Each is 3 rows higher than the ground or the platform that one jumps from. Put some over the gaps." },
  { id: "things", title: "start, goal, enemies", most: 12, words: ["start", "goal", "walker", "hurts"], ask: "Step 3, things. Use only dot. Put one start near the left end, one goal near the right end, and 3 to 8 enemies and dangers between them, far from each other. They fall down onto the ground by themselves." },
  { id: "details", title: "things to find", most: 24, words: ["take", "none"], ask: "Step 4, things to find. Use only dot. Put things to pick up 1 or 2 rows above platforms and over gaps, and decoration on the ground. 8 to 20 dots, spread over the whole width." },
];
const MORE: Plan = { id: "more", title: "one more step", most: 30, ask: "One more step. Draw shapes on top of what is there to make it better. Keep what is good." };
const OUTLINE: Plan = { id: "outline", title: "outline", most: 1, ask: "", own: "outline black" };

const plans = (c: Canvas): Plan[] => (c.kind === "level" ? LEVEL : c.w <= TILE && c.h <= TILE ? PICTURE : [...PICTURE, OUTLINE]);
const planOf = (c: Canvas, id: string) => plans(c).find((p) => p.id === id) ?? MORE;
export const titleOf = (c: Canvas, id: string) => planOf(c, id).title;
/** The step that comes after these. The fixed ones come first, and then as many more as the person wants. */
export const nextStep = (c: Canvas, steps: Step[]): string => plans(c)[steps.length]?.id ?? MORE.id;
/** How many steps there are before "more". */
export const planned = (c: Canvas) => plans(c).length;
/** The shapes of a step that needs no model. Light is only such a step in a picture, and a level has none. */
export const byItself = (id: string): string | null => ([...PICTURE, OUTLINE].find((p) => p.id === id && p.own)?.own ?? null);

// ---------------------------------------------------------------- drawing ----

export type Drawn = { rows: string[]; colors: Color[] };
const allowed = (art: Art, plan: Plan): Tile[] => art.tiles.filter((t) => (plan.words ?? WORDS).includes(t.word));

/** The canvas with its steps drawn on it, in the letters of the game. New colors are added to the ones it has. */
export const drawSteps = (c: Canvas, art: Art, steps: Step[]): Drawn => (c.kind === "level" ? { rows: drawLevel(c, art, steps), colors: art.colors } : drawPicture(c, art, steps));

function drawPicture({ w, h, base }: Canvas, art: Art, steps: Step[]): Drawn {
  const known = new Map(art.colors.map((c): [string, Rgb] => [c.letter, [c.r, c.g, c.b]]));
  // A color close to one that the game has becomes that one, so the pictures of a game look alike.
  const ours = (c: Rgb): Rgb => {
    const far = (k: Rgb) => k.reduce((sum, v, i) => sum + (v - c[i]) ** 2, 0);
    const near = [...known.values()].reduce<Rgb | null>((best, k) => (!best || far(k) < far(best) ? k : best), null);
    return near && far(near) < 28 ** 2 ? near : c;
  };
  let dots: (Rgb | null)[] = base.flatMap((r) => [...r].map((l) => known.get(l) ?? null));
  for (const step of steps) {
    if (step.hidden) continue;
    const before = dots, within = planOf({ kind: "picture", w, h, base }, step.id).within, filled = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? before[y * w + x] : null);
    dots = before.slice();
    for (const s of unfold(readShapes(step.text, "picture").shapes, w)) {
      if (s.kind === "outline") {
        const color = ours(colorOf(s.ink) ?? NAMED.black);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!filled(x, y) && (filled(x - 1, y) || filled(x + 1, y) || filled(x, y - 1) || filled(x, y + 1))) dots[y * w + x] = color;
        continue;
      }
      if (s.kind === "shade") {
        // The upper edge of every area of one color is lighter, and its lower and right edge darker. Thin ones stay as they are.
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const c = filled(x, y), same = (x2: number, y2: number) => filled(x2, y2)?.join() === c?.join();
          if (!c) continue;
          let up = 0, down = 0, along = 0;
          while (up < 5 && same(x, y - up - 1)) up++;
          while (down < 5 && same(x, y + down + 1)) down++;
          while (along < 3 && same(x - along - 1, y)) along++;
          if (up + down < 5) continue;
          if (!up) dots[y * w + x] = light(c);
          else if (!down || (along === 3 && !filled(x + 1, y))) dots[y * w + x] = dark(c);
        }
        continue;
      }
      for (const { x, y } of places(s, w, h)) {
        const i = y * w + x, was = before[i];
        if (within && !was) continue;
        // Compared with the picture before this step, so two shadows that overlap are not darker than one.
        if (s.ink === "lighter" || s.ink === "darker") { if (was) dots[i] = (s.ink === "lighter" ? light : dark)(was); }
        else dots[i] = s.ink === "empty" ? null : ours(colorOf(s.ink)!);
      }
    }
  }
  const { rows, colors } = importPixels(art, { width: w, height: h, data: dots.flatMap((d) => (d ? [...d, 255] : [0, 0, 0, 0])) }, w, h);
  return { rows, colors };
}

/**
 * Which ground belongs under which, learned from the levels that the game has: under grass comes earth. A model draws a
 * hill as one shape of one tile, and this makes it look like the hills that are there.
 */
export function underOf(levels: string[][], art: Art): Map<string, string> {
  const solid = new Set(art.tiles.filter((t) => t.word === "solid").map((t) => t.sign)), seen = new Map<string, Map<string, number>>();
  for (const rows of levels) rows.slice(1).forEach((row, y) => [...row].forEach((below, x) => {
    const top = rows[y][x];
    if (!solid.has(top) || !solid.has(below)) return;
    const of = seen.get(top) ?? new Map<string, number>();
    seen.set(top, of.set(below, (of.get(below) ?? 0) + 1));
  }));
  return new Map([...seen].map(([top, of]): [string, string] => [top, [...of].sort((a, b) => b[1] - a[1])[0][0]]).filter(([top, below]) => top !== below));
}

function drawLevel(c: Canvas, art: Art, steps: Step[]): string[] {
  const { w, h } = c, word = new Map(art.tiles.map((t) => [t.sign, t.word]));
  let level: Level = { w, h, rows: c.base, notes: [], end: [] };
  const free = (x: number, y: number) => level.rows[y]?.[x] === ".";
  /** Where a thing comes to stand in this column: up out of the ground, or down onto it. Null over a gap. */
  const stand = (x: number, y: number) => {
    while (y >= 0 && !free(x, y)) y--;
    if (y < 0 || x < 0 || x >= w) return null;
    while (free(x, y + 1)) y++;
    return ["solid", "ledge"].includes(word.get(level.rows[y + 1]?.[x]) ?? "") ? y : null;
  };
  for (const step of steps) {
    if (step.hidden) continue;
    const shapes = unfold(readShapes(step.text, "level", allowed(art, planOf(c, step.id)).map((t) => t.sign)).shapes, w);
    if (step.id === "things") shapes.sort((a, b) => Number(word.get(b.ink) === "start") - Number(word.get(a.ink) === "start"));
    for (const shape of shapes) {
      const what = word.get(shape.ink), covered = c.under?.get(shape.ink), ground = !what || what === "solid" || what === "ledge";
      const [a, b, right] = shape.n;
      // What a step is for holds whatever the model wrote: ground reaches the bottom, a platform is one row, a thing is one place.
      const s = step.id === MORE.id ? shape
        : step.id === "block" && what ? { ...shape, kind: "rect", n: [a, Math.min(b, h - 3), right ?? a, h - 1] }
        : step.id === "parts" && what ? { ...shape, kind: "rect", n: [a, b, Math.min(right ?? a, a + 11), b] }
        : ground ? shape : { ...shape, kind: "dot" };
      for (const { x, y } of places(s, w, h)) {
        // Emptying takes ground away, never the start, the goal or an enemy, except in a step that the person asked for.
        if (!what && step.id !== MORE.id && !["solid", "ledge"].includes(word.get(level.rows[y][x]) ?? "")) continue;
        // No platform at the top, where nobody can jump to, and none that closes a gap in the ground.
        if (what && step.id === "parts" && (!free(x, y) || y < 4 || y > h - 4)) continue;
        if (ground) level = placeTile(level, art, x, y, covered && word.get(level.rows[y - 1]?.[x]) === "solid" ? covered : s.ink);
        else if (what === "take") { let up = y; while (up >= 0 && !free(x, up)) up--; if (up >= 0) level = placeTile(level, art, x, up, s.ink); }
        else {
          // Over a gap the nearest column with ground is used, for an enemy at most 6 away. Nothing that hurts stands beside the start.
          const start = level.rows.map((r) => [...r].findIndex((l) => word.get(l) === "start")).find((i) => i >= 0) ?? -99;
          const at = Array.from({ length: what === "start" || what === "goal" ? 2 * w : 13 }, (_, i) => x + (i % 2 ? (i + 1) / 2 : -i / 2)).find((col) => stand(col, y) !== null);
          if (at !== undefined && !(step.id === "things" && what !== "goal" && what !== "start" && Math.abs(at - start) < 5)) level = placeTile(level, art, at, stand(at, y)!, s.ink);
        }
      }
    }
  }
  return level.rows;
}

// ----------------------------------------------------------------- asking ----

/** A rough name for a picture's colors, so a model knows that one wall is grass and another is stone. */
function looks(t: Tile, colors: Color[]): string {
  const count = new Map<string, number>();
  for (const l of t.rows.join("")) {
    const c = colors.find((k) => k.letter === l);
    if (!c) continue;
    const far = (k: Rgb) => (k[0] - c.r) ** 2 + (k[1] - c.g) ** 2 + (k[2] - c.b) ** 2;
    const name = Object.keys(NAMED).reduce((best, k) => (far(NAMED[k]) < far(NAMED[best]) ? k : best));
    count.set(name, (count.get(name) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([n]) => n).join(" and ");
}

const MEANING: Record<Word, string> = {
  none: "decoration", solid: "ground or wall", ledge: "thin platform", hurts: "danger", take: "thing to pick up", start: "the start of the player", goal: "the goal", walker: "an enemy that walks",
};

/** The places in a level where somebody can stand, as "row 24: columns 0 to 21". Far shorter than the level itself. */
function floors(rows: string[], art: Art): string {
  const holds = new Set(art.tiles.filter((t) => t.word === "solid" || t.word === "ledge").map((t) => t.sign));
  const out: string[] = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const top = (i: number) => holds.has(row[i]) && !(y > 0 && holds.has(rows[y - 1][i]));
      if (!top(x)) continue;
      const from = x;
      while (top(x + 1)) x++;
      out.push(`row ${y}: columns ${from} to ${x}`);
    }
  });
  return out.slice(0, 60).join("\n");
}

/** What the model is asked for one step. Short, with an example for this size, because small models follow an example better than a rule. */
export function askFor(c: Canvas, art: Art, steps: Step[], id: string, subject: string, wish = ""): ChatMessage[] {
  const plan = planOf(c, id), { w, h } = c, level = c.kind === "level";
  const tiles = allowed(art, plan), X = (f: number) => Math.round(f * (w - 1)), Y = (f: number) => Math.round(f * (h - 1));
  const up = (rows: number) => Math.max(1, h - rows), ink = tiles[0]?.sign ?? "#", air = tiles.find((t) => t.word === "ledge")?.sign ?? ink, word = level ? "TILE" : "COLOR";
  const example = level
    ? id === "block" ? `rect ${ink} 0 ${up(4)} ${X(0.18)} ${h - 1} // low ground\nrect ${ink} ${X(0.18) + 4} ${up(7)} ${X(0.4)} ${h - 1} // a hill after a gap\nrect ${ink} ${X(0.4) + 1} ${up(5)} ${X(0.55)} ${h - 1} // lower again`
      : id === "parts" ? `rect ${air} ${X(0.2)} ${up(8)} ${X(0.2) + 4} ${up(8)} // platform\nrect ${air} ${X(0.3)} ${up(11)} ${X(0.3) + 3} ${up(11)} // higher platform`
      : `dot ${ink} ${X(0.3)} ${Y(0.5)}`
    : id === "details" ? `dot yellow ${X(0.35)} ${Y(0.2)} mirror // eyes\nline black ${X(0.4)} ${Y(0.33)} ${X(0.6)} ${Y(0.33)} // mouth`
    : id === "block" ? `rect gray ${X(0.25)} 1 ${X(0.75)} ${Y(0.4)} // head\nrect blue ${X(0.15)} ${Y(0.4)} ${X(0.85)} ${Y(0.8)} // body\nrect dark gray ${X(0.2)} ${Y(0.8)} ${X(0.4)} ${h - 1} mirror // legs`
    : `circle white ${X(0.3)} ${Y(0.13)} ${X(0.45)} ${Y(0.27)} mirror // eyes\nrect orange ${X(0.35)} ${Y(0.5)} ${X(0.65)} ${Y(0.7)} // plate on the body`;
  const system = `You draw ${level ? "a level of a platform game, seen from the side," : "pixel art for a game"} by writing simple shapes, one on each line. Write only shape lines, no other text.

The canvas is ${w} ${level ? "columns" : "dots"} wide and ${h} ${level ? "rows" : "dots"} high. Left is 0, right is ${w - 1}. Top is 0, bottom is ${h - 1}.${level ? "" : ` The middle is between ${w / 2 - 1} and ${w / 2}.`}

rect ${word} left top right bottom
circle ${word} left top right bottom
triangle ${word} left top right bottom (its point is at the top)
line ${word} x1 y1 x2 y2
dot ${word} x y

Right and bottom are places on the canvas, not a width and a height.${level ? "" : " With mirror after the numbers a shape is drawn a second time on the other side, as for two eyes, arms or legs."}
${level ? `The tiles you may use:\n${tiles.map((t) => `${t.sign} is ${[MEANING[t.word], looks(t, art.colors)].filter(Boolean).join(", ")}`).join("\n")}`
    : `Colors: ${Object.keys(NAMED).filter((n) => n !== "grey").join(", ")}, also with dark or light before them.${id === MORE.id ? " The colors lighter and darker change what is there." : ""}`}
Later lines are drawn over earlier ones. After // write what the shape is.

Example, for ${level ? "another level" : "a robot"}:
${example}`;
  const seen = steps.filter((s) => !s.hidden);
  const now = drawSteps(c, art, seen);
  const there = level ? floors(now.rows, art) && `Where one can stand now:\n${floors(now.rows, art)}`
    : [
      // What was there before the first step is only known as dots.
      !isBlank(c.base) && w * h <= 1024 && `The picture now, one letter a dot, a dot is empty:\n${now.rows.join("\n")}\n${now.colors.filter((k) => now.rows.some((r) => r.includes(k.letter))).map((k) => `${k.letter} is #${[k.r, k.g, k.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`).join(", ")}`,
      seen.length > 0 && `Drawn so far:\n${seen.filter((s) => !byItself(s.id)).map((s) => s.text).join("\n")}`,
    ].filter(Boolean).join("\n\n");
  const user = [`${level ? "The level" : "The picture"}: ${subject.trim() || (level ? "a friendly first level" : "a small hero")}`, there, plan.ask, wish.trim() && `Important, asked for this step: ${wish.trim()}`].filter(Boolean).join("\n\n");
  return [{ role: "system", content: system }, { role: "user", content: user }];
}

/** What is wrong with a new step, in words for the model and the person. Null when it can stay. */
export function stepProblem(c: Canvas, art: Art, steps: Step[], step: Step): string | null {
  const plan = planOf(c, step.id), tiles = allowed(art, plan).map((t) => t.sign);
  const { shapes, bad } = readShapes(step.text, c.kind, tiles);
  if (!shapes.length) return bad.length ? `no line could be drawn, as this one: ${bad[0]}` : "there was no shape in the answer";
  const was = drawSteps(c, art, steps).rows, now = drawSteps(c, art, [...steps, step]).rows;
  if (was.join() === now.join()) return "these shapes change nothing that can be seen";
  if (step.id === "block" && c.kind === "picture" && now.join("").replace(/\./g, "").length < c.w * c.h * 0.25) return `the shapes are too small: together they must fill most of the ${c.w} by ${c.h} canvas`;
  if (c.kind === "level") {
    const solid = new Set(art.tiles.filter((t) => t.word === "solid").map((t) => t.sign));
    if (step.id === "block" && [...now[c.h - 1]].filter((l) => solid.has(l)).length < c.w * 0.6) return `the ground must cover most of the bottom row, y = ${c.h - 1}, from x = 0 to x = ${c.w - 1}`;
    if (step.id === "things") return levelProblems({ w: c.w, h: c.h, rows: now, notes: [], end: [] }, art)[0]?.text ?? null;
  }
  return null;
}

/** A level cannot be played without a start on the left and a goal to the right of it, so these do not depend on the model. */
function oneStartAndGoal(shapes: Shape[], { w, h }: Canvas, art: Art): Shape[] {
  const signs = (word: Word) => art.tiles.filter((t) => t.word === word).map((t) => t.sign), [S, G] = [signs("start"), signs("goal")];
  const put = (ink: string, x: number, label: string): Shape => ({ kind: "dot", ink, n: [x, h - 1], label }); // from the bottom it comes up to the ground
  const start = shapes.find((s) => S.includes(s.ink)), goal = shapes.filter((s) => G.includes(s.ink)).sort((a, b) => b.n[0] - a.n[0])[0];
  const from = start && start.n[0] < w / 2 ? start.n[0] : 2;
  return [
    ...(S[0] ? [put(start?.ink ?? S[0], from, "start")] : []),
    ...(goal && goal.n[0] > w / 2 ? [goal] : G[0] ? [put(G[0], w - 3, "goal")] : []),
    ...shapes.filter((s) => !S.includes(s.ink) && !G.includes(s.ink)),
  ];
}

/** A model that is stuck writes the same line again and again, or counts on forever. Its answer can be stopped here. */
export function stuck(text: string, most: number): boolean {
  const lines = text.split("\n").slice(0, -1).filter((l) => l.trim());
  return lines.length > most * 1.5 + 6 || (lines.length > 3 && lines.slice(-4).every((l) => l === lines.at(-1)));
}

/**
 * Make one step: ask, read the shapes, and when something is clearly wrong ask once more and say what. The second answer
 * is kept with its problem told, unless nothing in it can be drawn.
 */
export async function makeStep(ask: (messages: ChatMessage[], most: number) => Promise<string>, c: Canvas, art: Art, steps: Step[], id: string, subject: string, wish = ""): Promise<{ step: Step; problem: string | null }> {
  const own = byItself(id);
  if (own) return { step: { id, text: own }, problem: null };
  const tiles = allowed(art, planOf(c, id)).map((t) => t.sign);
  if (c.kind === "level" && !tiles.length) throw new Error(`this game has no tile for this step: add one under pictures that is ${planOf(c, id).words?.join(" or ") ?? "of any kind"}`);
  const messages = askFor(c, art, steps, id, subject, wish), { most } = planOf(c, id);
  const take = (answer: string): Step => {
    const all = readShapes(answer, c.kind, tiles).shapes;
    // A model that is stuck repeats a line, or goes on outside the canvas.
    const own = unfold(all, c.w).filter((s, i, list) => places(s, c.w, c.h).length > 0 && list.findIndex((o) => o.kind === s.kind && o.ink === s.ink && o.n.join() === s.n.join()) === i).slice(0, most);
    return { id, text: writeShapes(id === "things" && own.length ? oneStartAndGoal(own, c, art) : id === "block" && c.kind === "picture" && own.length ? fit(own, c.w, c.h) : own) };
  };
  const answer = await ask(messages, most), first = take(answer);
  const problem = stepProblem(c, art, steps, first.text ? first : { id, text: answer });
  if (!problem) return { step: first, problem };
  const again = await ask([...messages, { role: "assistant", content: first.text || answer.slice(0, 600) || "(nothing)" }, { role: "user", content: `That does not work: ${problem}. Write all shape lines of this step again, corrected, and nothing else.` }], most);
  const second = take(again), still = second.text ? stepProblem(c, art, steps, second) : stepProblem(c, art, steps, { id, text: again });
  if (!still || second.text) return { step: second, problem: still };
  if (first.text) return { step: first, problem };
  throw new Error(`the model did not draw: ${still}. Try this step again, or load a larger model`);
}

/** Whether using the steps throws away a picture that they did not begin from. `seen` is what the steps last put in the game, or null. */
export const replacesPicture = (rows: string[], base: string[], seen: string | null) =>
  !isBlank(rows) && base.join() !== rows.join() && rows.join("") !== seen;
