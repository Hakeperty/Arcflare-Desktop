// Drawing a sprite, a tile or a level with a chat model instead of an image generator. The model writes simple shapes as
// text, one a line, and this file draws them. It works in steps: first only big shapes, then parts, light and details on
// top. Every step keeps its own shapes, so a step can be hidden, changed, made again or left out.
//
//   circle red 8 5 4 // cap        rect # 0 24 40 4 // ground

import type { ChatMessage } from "./api";
import { between, importPixels, isBlank, levelProblems, placeTile, TILE, WORDS, type Art, type Color, type Level, type Tile, type Word } from "./game";

/** What is drawn on: one picture of w by h dots, or a level of w by h tiles. `base` is what is there before the first step, `under` is of underOf. */
export type Canvas = { kind: "picture" | "level"; w: number; h: number; base: string[]; under?: Map<string, string> };
export type Step = { id: string; text: string; hidden?: boolean };
type Shape = { kind: string; ink: string; n: number[]; label: string };
type Rgb = [number, number, number];

// How many numbers each shape has. More words for the same shape, as models write them.
const NUMBERS: Record<string, number> = { rect: 4, circle: 3, ellipse: 4, triangle: 6, line: 4, dot: 2, outline: 0 };
const SAME: Record<string, string> = { rectangle: "rect", square: "rect", oval: "ellipse", pixel: "dot", point: "dot" };
const SHAPE = new RegExp(`^[^a-z]*(${[...Object.keys(NUMBERS), ...Object.keys(SAME)].sort((a, b) => b.length - a.length).join("|")})\\b(?:\\s+|\\s*[:(]\\s*)(.*)$`, "i");
/** A model that repeats itself is stopped here. */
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
      ink = asIs ? (asIs === "clear" ? "empty" : asIs) : colorOf(words) ? words.replace(/ [a-z]{1,2}$/, "") : "";
    }
    const [numbers, note = ""] = after.split(/\/\/|\s#\s/);
    let n = [...numbers.matchAll(/(?<![\w.])-?\d+(?:\.\d+)?/g)].map((x) => Math.max(-999, Math.min(999, Number(x[0]))));
    let shape = SAME[word] ?? word;
    if (shape === "circle" && n.length === 4) shape = "ellipse";
    if (word === "square" && n.length === 3) n = [...n, n[2]];
    n = n.slice(0, NUMBERS[shape]);
    if (!ink || n.length < NUMBERS[shape] || (["rect", "circle", "ellipse"].includes(shape) && n.slice(2).some((v) => v <= 0))) { bad.push(line.trim().slice(0, 80)); continue; }
    if (shapes.length < MOST) shapes.push({ kind: shape, ink, n, label: (note || numbers.replace(/^.*\d/, "")).replace(/[^\w ,'-]/g, "").trim().slice(0, 40) });
  }
  return { shapes, bad };
}

export const writeShapes = (shapes: Shape[]) => shapes.map((s) => [s.kind, s.ink, ...s.n].join(" ") + (s.label ? ` // ${s.label}` : "")).join("\n");

/** Every place that a shape covers, inside the canvas. */
function places({ kind, n }: Shape, w: number, h: number): { x: number; y: number }[] {
  const [a, b, c, d, e, f] = n;
  if (kind === "dot") return [{ x: Math.round(a), y: Math.round(b) }].filter((p) => p.x >= 0 && p.y >= 0 && p.x < w && p.y < h);
  if (kind === "line") return between({ x: Math.round(a), y: Math.round(b) }, { x: Math.round(c), y: Math.round(d) }).filter((p) => p.x >= 0 && p.y >= 0 && p.x < w && p.y < h);
  const side = (x: number, y: number, x1: number, y1: number, x2: number, y2: number) => (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1);
  const inside = (x: number, y: number): boolean => {
    if (kind === "rect") return x >= Math.round(a) && y >= Math.round(b) && x < Math.round(a + c) && y < Math.round(b + d);
    if (kind === "circle") return (x - a) ** 2 + (y - b) ** 2 <= (c + 0.25) ** 2;
    if (kind === "ellipse") return ((x - a) / (c + 0.25)) ** 2 + ((y - b) / (d + 0.25)) ** 2 <= 1;
    const s = [side(x, y, a, b, c, d), side(x, y, c, d, e, f), side(x, y, e, f, a, b)];
    return s.every((v) => v >= 0) || s.every((v) => v <= 0);
  };
  const out = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inside(x, y)) out.push({ x, y });
  return out;
}

// ------------------------------------------------------------------ steps ----

type Plan = { id: string; title: string; ask: string; /** Tiles a level step may use. */ words?: Word[]; /** Only on what is drawn already. */ within?: boolean };

const PICTURE: Plan[] = [
  { id: "block", title: "big shapes", ask: "Step 1, blocking. Draw only the big shapes that make the outline of the whole thing: 3 to 8 large shapes in flat colors. They touch or overlap each other and together fill most of the canvas. No eyes, no small parts." },
  { id: "parts", title: "parts", ask: "Step 2, parts. Draw 4 to 12 medium shapes on top, for the parts that make it easy to recognize. Use other colors than what is under them. Do not draw the big shapes again." },
  { id: "light", title: "light and shadow", within: true, ask: "Step 3, light and shadow. The light comes from the top left. Write 3 to 8 shapes, and use only the two colors lighter and darker: they change the color that is there. Put lighter at the top left of the big shapes, darker at their bottom and right." },
  { id: "details", title: "details", within: true, ask: "Step 4, details. Draw 2 to 12 small shapes on top, mostly dot and line: eyes, buttons, stripes, a shine. Cover only little of what is there." },
];
const LEVEL: Plan[] = [
  { id: "block", title: "ground", words: ["solid"], ask: "Step 1, blocking. Draw only the ground: 3 to 8 large rect shapes that stand on the bottom row, next to each other, with different heights. Leave 1 to 3 gaps of 2 to 4 columns to jump over. Leave the upper half empty." },
  { id: "parts", title: "platforms", words: ["solid", "ledge"], ask: "Step 2, platforms. Draw 4 to 12 platforms in the air: rect shapes 3 to 6 columns wide and 1 row high, each 3 to 4 rows above the ground or the platform before it. Put some over the gaps." },
  { id: "things", title: "start, goal, enemies", words: ["start", "goal", "walker", "hurts"], ask: "Step 3, things. Use only dot. Put one start near the left end, one goal near the right end, and some enemies and dangers between them, not close to the start. They fall down onto the ground by themselves." },
  { id: "details", title: "things to find", words: ["take", "none"], ask: "Step 4, finishing. Use only dot. Put things to pick up above platforms and gaps, and decoration on the ground. 8 to 24 dots, spread over the whole width." },
];
const MORE: Plan = { id: "more", title: "one more step", ask: "One more step. Draw shapes on top of what is there to make it better. Keep what is good." };
const OUTLINE: Plan = { id: "outline", title: "outline", ask: "" };

const plans = (c: Canvas): Plan[] => (c.kind === "level" ? LEVEL : c.w <= TILE && c.h <= TILE ? PICTURE : [...PICTURE, OUTLINE]);
const planOf = (c: Canvas, id: string) => plans(c).find((p) => p.id === id) ?? MORE;
export const titleOf = (c: Canvas, id: string) => planOf(c, id).title;
/** The step that comes after these. The fixed ones come first, and then as many more as the person wants. */
export const nextStep = (c: Canvas, steps: Step[]): string => plans(c)[steps.length]?.id ?? MORE.id;
/** How many steps there are before "more". */
export const planned = (c: Canvas) => plans(c).length;
/** Steps that need no model. */
export const byItself = (id: string): string | null => (id === OUTLINE.id ? "outline black" : null);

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
    const before = dots, within = planOf({ kind: "picture", w, h, base }, step.id).within;
    dots = before.slice();
    for (const s of readShapes(step.text, "picture").shapes) {
      if (s.kind === "outline") {
        const now = dots.slice(), filled = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && now[y * w + x];
        const color = ours(colorOf(s.ink) ?? NAMED.black);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!now[y * w + x] && (filled(x - 1, y) || filled(x + 1, y) || filled(x, y - 1) || filled(x, y + 1))) dots[y * w + x] = color;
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
    for (const s of readShapes(step.text, "level", allowed(art, planOf(c, step.id)).map((t) => t.sign)).shapes) {
      const what = word.get(s.ink), covered = c.under?.get(s.ink);
      for (const { x, y } of places(s, w, h)) {
        // Emptying takes ground away, never the start, the goal or an enemy, except in a step that the person asked for.
        if (!what && step.id !== MORE.id && !["solid", "ledge"].includes(word.get(level.rows[y][x]) ?? "")) continue;
        if (!what || what === "solid" || what === "ledge") level = placeTile(level, art, x, y, covered && word.get(level.rows[y - 1]?.[x]) === "solid" ? covered : s.ink);
        else if (what === "take") { let up = y; while (up >= 0 && !free(x, up)) up--; if (up >= 0) level = placeTile(level, art, x, up, s.ink); }
        else {
          // Over a gap the nearest column with ground is used, at most 6 away.
          const at = Array.from({ length: 13 }, (_, i) => x + (i % 2 ? (i + 1) / 2 : -i / 2)).find((col) => stand(col, y) !== null);
          if (at !== undefined) level = placeTile(level, art, at, stand(at, y)!, s.ink);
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

/** What the model is asked for one step. Short, with one example for this size, because small models follow an example better than a rule. */
export function askFor(c: Canvas, art: Art, steps: Step[], id: string, subject: string, wish = ""): ChatMessage[] {
  const plan = planOf(c, id), { w, h } = c, level = c.kind === "level";
  const tiles = allowed(art, plan), X = (f: number) => Math.round(f * (w - 1)), Y = (f: number) => Math.round(f * (h - 1));
  const size = (f: number, of: number) => Math.max(1, Math.round(f * of));
  const ink = level ? tiles[0]?.sign ?? "#" : id === "light" ? "darker" : "red";
  const example = level
    ? ["block", "parts"].includes(id) ? `rect ${ink} ${X(0.2)} ${id === "block" ? h - 3 : Y(0.6)} ${size(0.15, w)} ${id === "block" ? 3 : 1} // ${id === "block" ? "low ground" : "platform"}` : `dot ${ink} ${X(0.3)} ${Y(0.5)}`
    : id === "light" ? `rect lighter ${X(0.2)} ${Y(0.1)} ${size(0.3, w)} 1 // top edge\nellipse darker ${X(0.7)} ${Y(0.8)} ${size(0.2, w)} ${size(0.12, h)} // shadow`
    : id === "details" ? `dot white ${X(0.4)} ${Y(0.3)} // shine\nline dark brown ${X(0.4)} ${Y(0.7)} ${X(0.6)} ${Y(0.7)} // stripe`
    : `ellipse red ${X(0.5)} ${Y(0.3)} ${size(0.45, w)} ${size(0.28, h)} // cap of a mushroom\nrect cream ${X(0.35)} ${Y(0.5)} ${size(0.3, w)} ${size(0.5, h)} // its stem`;
  const system = `You draw ${level ? "a level of a platform game, seen from the side," : "pixel art for a game"} by writing simple shapes, one on each line. Write only shape lines, no other text.

The canvas is ${w} ${level ? "columns" : "dots"} wide and ${h} ${level ? "rows" : "dots"} high. x goes from 0 (left) to ${w - 1} (right). y goes from 0 (top) to ${h - 1} (bottom).

rect ${level ? "TILE" : "COLOR"} x y width height
circle ${level ? "TILE" : "COLOR"} x y radius
ellipse ${level ? "TILE" : "COLOR"} x y radiusx radiusy
triangle ${level ? "TILE" : "COLOR"} x1 y1 x2 y2 x3 y3
line ${level ? "TILE" : "COLOR"} x1 y1 x2 y2
dot ${level ? "TILE" : "COLOR"} x y

${level ? `The tiles you may use:\n${tiles.map((t) => `${t.sign} is ${[MEANING[t.word], looks(t, art.colors)].filter(Boolean).join(", ")}`).join("\n")}`
    : id === "light" ? "The colors you may use: lighter, darker."
    : `Colors: ${Object.keys(NAMED).filter((n) => n !== "grey").join(", ")}, also with dark or light before them.`}
Later lines are drawn over earlier ones. After // you can say what the shape is.

Example of the form, for something else:
${example}`;
  const seen = steps.filter((s) => !s.hidden);
  const now = drawSteps(c, art, seen);
  const there = level ? floors(now.rows, art) && `Where one can stand now:\n${floors(now.rows, art)}`
    : [
      // What was there before the first step is only known as dots.
      !isBlank(c.base) && w * h <= 1024 && `The picture now, one letter a dot, a dot is empty:\n${now.rows.join("\n")}\n${now.colors.filter((k) => now.rows.some((r) => r.includes(k.letter))).map((k) => `${k.letter} is #${[k.r, k.g, k.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`).join(", ")}`,
      seen.length > 0 && `Drawn so far:\n${seen.map((s) => s.text).join("\n")}`,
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
    if (step.id === "block" && [...now[c.h - 1]].filter((l) => solid.has(l)).length < c.w * 0.5) return `the ground must cover most of the bottom row, y = ${c.h - 1}, from x = 0 to x = ${c.w - 1}`;
    if (step.id === "things") return levelProblems({ w: c.w, h: c.h, rows: now, notes: [], end: [] }, art)[0]?.text ?? null;
  }
  return null;
}

/**
 * Make one step: ask, read the shapes, and when something is clearly wrong ask once more and say what. The second answer
 * is kept with its problem told, unless nothing in it can be drawn.
 */
export async function makeStep(ask: (messages: ChatMessage[]) => Promise<string>, c: Canvas, art: Art, steps: Step[], id: string, subject: string, wish = ""): Promise<{ step: Step; problem: string | null }> {
  const own = byItself(id);
  if (own) return { step: { id, text: own }, problem: null };
  const tiles = allowed(art, planOf(c, id)).map((t) => t.sign);
  if (c.kind === "level" && !tiles.length) throw new Error(`this game has no tile for this step: add one under pictures that is ${planOf(c, id).words?.join(" or ") ?? "of any kind"}`);
  const messages = askFor(c, art, steps, id, subject, wish);
  const take = (answer: string): Step => ({ id, text: writeShapes(readShapes(answer, c.kind, tiles).shapes) });
  const answer = await ask(messages), first = take(answer);
  const problem = stepProblem(c, art, steps, { id, text: answer });
  if (!problem) return { step: first, problem };
  const again = await ask([...messages, { role: "assistant", content: first.text || answer.slice(0, 600) || "(nothing)" }, { role: "user", content: `That does not work: ${problem}. Write all shape lines of this step again, corrected, and nothing else.` }]);
  const second = take(again), still = stepProblem(c, art, steps, { id, text: again });
  if (!still || second.text) return { step: second.text ? second : first, problem: still };
  if (first.text) return { step: first, problem };
  throw new Error(`the model did not draw: ${still}. Try this step again, or load a larger model`);
}
