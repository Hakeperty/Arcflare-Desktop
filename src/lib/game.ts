// The files of an ArcProof game, for the studio's game tab: colors, tiles, sprites and levels as readable text, and what
// the editor does to them. The text is the only copy: a picture or a level is read from it, changed, and written back.
//
//   colors 2              tile # solid          sprite hero 2 12 16      level 64 18
//   a 20 12 28            8 lines of 8          2 pictures of 12 by 16,  18 lines of 64
//   b 230 220 200         letters               one below the other      signs
//
// A dot is see-through or empty. Empty lines and lines that start with // may stand between the parts.

export const TILE = 8;
export const WORDS = ["none", "solid", "ledge", "hurts", "take", "start", "goal", "walker"] as const;
export type Word = (typeof WORDS)[number];
/** What each word means in the game, for the person who paints. */
export const MEANS: Record<Word, string> = {
  none: "only a picture", solid: "a wall or ground", ledge: "stand on it, jump up through it", hurts: "costs a life",
  take: "picked up when touched", start: "where the player starts", goal: "ends the level", walker: "an enemy starts here",
};

export type Color = { letter: string; r: number; g: number; b: number };
export type Tile = { sign: string; word: Word; rows: string[]; notes: string[] };
export type Sprite = { name: string; frames: number; w: number; h: number; rows: string[]; notes: string[] };
export type Art = { colors: Color[]; colorNotes: string[]; tiles: Tile[]; sprites: Sprite[]; end: string[] };
export type Level = { w: number; h: number; rows: string[]; notes: string[]; end: string[] };
export type Problem = { line: number; text: string };
export type Read<T> = { ok: true; value: T } | { ok: false; problem: Problem };

const LETTERS = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#=+*%@&$!?~^<>()[]{}|_-:;,'\"`\\"];
export const MAX = { colors: 94, sprite: 64, sprites: 64, frames: 64, levelW: 256, levelH: 64 };

class Bad extends Error { constructor(readonly line: number, text: string) { super(text); } }

function parse(text: string) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const art: Art = { colors: [], colorNotes: [], tiles: [], sprites: [], end: [] };
  const levels: { level: Level; line: number }[] = [];
  let notes: string[] = [], colorsSeen = false, at = 0, artLine = 0;

  const number = (word: string | undefined, low: number, high: number, what: string) => {
    if (!/^\d{1,4}$/.test(word ?? "") || Number(word) < low || Number(word) > high) throw new Bad(at, `${what} must be a number from ${low} to ${high}`);
    return Number(word);
  };
  const picture = (w: number, h: number, what: string) => {
    const rows: string[] = [];
    for (let i = 0; i < h; i++) {
      const row = lines[at++];
      if (row === undefined) throw new Bad(lines.length, `the ${what} needs ${h} lines, and the file ends after ${i}`);
      if (row.length !== w) throw new Bad(at, `this line of the ${what} has ${row.length} letters and must have ${w}`);
      if (/[^!-~]/.test(row)) throw new Bad(at, `the ${what} has a letter that is not on a plain keyboard`);
      rows.push(row);
    }
    return rows;
  };

  while (at < lines.length) {
    const line = lines[at++];
    if (!line.trim()) continue;
    if (line.startsWith("//")) { notes.push(line); continue; }
    const [kind, ...rest] = line.trim().split(/\s+/);
    const size = { colors: 1, tile: 2, sprite: 4, level: 2 }[kind];
    if (size === undefined) throw new Bad(at, `a part starts with colors, tile, sprite or level, not with ${kind.slice(0, 20)}`);
    if (rest.length !== size) throw new Bad(at, `${kind} needs ${size} ${size === 1 ? "word" : "words"} after it`);
    if (kind !== "level") artLine ||= at;
    if (kind === "colors") {
      if (colorsSeen) throw new Bad(at, "the colors are listed twice");
      colorsSeen = true;
      art.colorNotes = notes;
      const n = number(rest[0], 0, MAX.colors, "how many colors");
      for (let i = 0; i < n; i++) {
        const words = (lines[at++] ?? "").trim().split(/\s+/);
        if (words.length !== 4 || !/^[!-~]$/.test(words[0]) || words[0] === ".") throw new Bad(Math.min(at, lines.length), "a color is a letter and its red, green and blue, as: a 20 12 28");
        if (art.colors.some((c) => c.letter === words[0])) throw new Bad(at, `the color ${words[0]} is there twice`);
        const [r, g, b] = words.slice(1).map((v) => number(v, 0, 255, "a color part"));
        art.colors.push({ letter: words[0], r, g, b });
      }
    } else if (kind === "tile") {
      const [sign, word] = rest;
      if (!/^[!-~]$/.test(sign) || sign === ".") throw new Bad(at, "a tile's sign is one letter, not a dot");
      if (!WORDS.includes(word as Word)) throw new Bad(at, `a tile is one of ${WORDS.join(", ")}`);
      if (art.tiles.some((t) => t.sign === sign)) throw new Bad(at, `the tile ${sign} is there twice`);
      art.tiles.push({ sign, word: word as Word, notes, rows: picture(TILE, TILE, `tile ${sign}`) });
    } else if (kind === "sprite") {
      const name = rest[0];
      if (!goodSpriteName(name)) throw new Bad(at, "a sprite's name is at most 16 of the letters a to z, digits and _");
      if (art.sprites.some((s) => s.name === name)) throw new Bad(at, `the sprite ${name} is there twice`);
      if (art.sprites.length === MAX.sprites) throw new Bad(at, `there can be at most ${MAX.sprites} sprites`);
      const frames = number(rest[1], 1, MAX.frames, "how many pictures"), w = number(rest[2], 1, MAX.sprite, "the width"), h = number(rest[3], 1, MAX.sprite, "the height");
      art.sprites.push({ name, frames, w, h, notes, rows: picture(w, frames * h, `sprite ${name}`) });
    } else {
      const w = number(rest[0], 1, MAX.levelW, "the width"), h = number(rest[1], 1, MAX.levelH, "the height"), line = at;
      levels.push({ line, level: { w, h, notes, end: [], rows: picture(w, h, "level") } });
    }
    notes = [];
  }
  return { art, levels, end: notes, artLine };
}

function reading<T>(fn: () => T): Read<T> {
  try { return { ok: true, value: fn() }; } catch (e) {
    if (e instanceof Bad) return { ok: false, problem: { line: e.line, text: e.message } };
    throw e;
  }
}

export const readArt = (text: string): Read<Art> => reading(() => {
  const { art, levels, end } = parse(text);
  if (levels[0]) throw new Bad(levels[0].line, "a level belongs in its own file in the folder levels");
  return { ...art, end };
});

export const readLevel = (text: string): Read<Level> => reading(() => {
  const { levels, end, artLine } = parse(text);
  if (artLine) throw new Bad(artLine, "colors, tiles and sprites belong in art.txt");
  if (levels[1]) throw new Bad(levels[1].line, "a file in the folder levels holds one level");
  if (!levels[0]) throw new Bad(1, "there is no level in this file");
  return { ...levels[0].level, end };
});

const part = (notes: string[], head: string, rows: string[]) => [...notes, head, ...rows].join("\n") + "\n";
const ending = (notes: string[]) => (notes.length ? [notes.join("\n") + "\n"] : []);

export function writeArt(a: Art): string {
  return [
    part(a.colorNotes, `colors ${a.colors.length}`, a.colors.map((c) => `${c.letter} ${c.r} ${c.g} ${c.b}`)),
    ...a.tiles.map((t) => part(t.notes, `tile ${t.sign} ${t.word}`, t.rows)),
    ...a.sprites.map((s) => part(s.notes, `sprite ${s.name} ${s.frames} ${s.w} ${s.h}`, s.rows)),
    ...ending(a.end),
  ].join("\n");
}

export const writeLevel = (l: Level): string => [part(l.notes, `level ${l.w} ${l.h}`, l.rows), ...ending(l.end)].join("\n");

export const newLevel = (w = 40, h = 22): Level => ({ w, h, rows: Array.from({ length: h }, () => ".".repeat(w)), notes: [], end: [] });

// ---------------------------------------------------------------- changing ----

export type Dot = { x: number; y: number };

/** One letter of a picture or a level changed; the same rows when nothing changes. Outside is ignored. */
export function put(rows: string[], x: number, y: number, letter: string): string[] {
  const row = rows[y];
  if (row === undefined || x < 0 || x >= row.length || row[x] === letter) return rows;
  const next = rows.slice();
  next[y] = row.slice(0, x) + letter + row.slice(x + 1);
  return next;
}

/** Every place on the line between two dots, so a fast move of the mouse leaves no gaps. */
export function between(a: Dot, b: Dot): Dot[] {
  const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  return Array.from({ length: n + 1 }, (_, i) => ({ x: Math.round(a.x + ((b.x - a.x) * i) / (n || 1)), y: Math.round(a.y + ((b.y - a.y) * i) / (n || 1)) }));
}

/** Fill the area of equal letters around a place. */
export function fill(rows: string[], x: number, y: number, letter: string): string[] {
  const old = rows[y]?.[x];
  if (old === undefined || old === letter) return rows;
  const grid = rows.map((r) => [...r]);
  const todo = [{ x, y }];
  for (let at = todo.pop(); at; at = todo.pop()) {
    if (grid[at.y]?.[at.x] !== old) continue;
    grid[at.y][at.x] = letter;
    todo.push({ x: at.x + 1, y: at.y }, { x: at.x - 1, y: at.y }, { x: at.x, y: at.y + 1 }, { x: at.x, y: at.y - 1 });
  }
  return grid.map((r) => r.join(""));
}

/** Put a tile in a level. A level has one start, so a new one takes the place of the old. */
export function placeTile(level: Level, art: Art, x: number, y: number, sign: string): Level {
  const starts = new Set(art.tiles.filter((t) => t.word === "start").map((t) => t.sign));
  let rows = level.rows;
  if (starts.has(sign) && rows[y]?.[x] !== undefined) rows = rows.map((r) => [...r].map((c) => (starts.has(c) ? "." : c)).join(""));
  rows = put(rows, x, y, sign);
  return rows === level.rows ? level : { ...level, rows };
}

/** Another size: columns are added or cut on the right, rows at the top, so the ground stays where it is. */
export function resizeLevel(level: Level, w: number, h: number): Level {
  const rows = level.rows.map((r) => r.slice(0, w).padEnd(w, "."));
  const more = Array.from({ length: Math.max(0, h - rows.length) }, () => ".".repeat(w));
  return { ...level, w, h, rows: [...more, ...rows.slice(Math.max(0, rows.length - h))] };
}

/** Nothing to see: the game draws a sprite there, as for most starts. The editor shows the sign instead. */
export const isBlank = (rows: string[]) => rows.every((r) => /^\.*$/.test(r));

/** A sign or color letter that is not used yet, or null when all are. */
export const freeLetter = (used: string[]): string | null => LETTERS.find((l) => !used.includes(l)) ?? null;
export const goodSpriteName = (name: string) => /^[a-z0-9_]{1,16}$/.test(name);
export const goodFileName = (name: string) => /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(name);

export type LevelProblem = { text: string; at?: Dot };

/** What would keep a level from being played as meant. */
export function levelProblems(level: Level, art: Art): LevelProblem[] {
  const word = new Map<string, Word>(art.tiles.map((t) => [t.sign, t.word]));
  const out: LevelProblem[] = [], starts: Dot[] = [], unknown = new Map<string, Dot>();
  let goal = false;
  level.rows.forEach((row, y) => [...row].forEach((c, x) => {
    if (c === ".") return;
    const w = word.get(c);
    if (!w) { if (!unknown.has(c)) unknown.set(c, { x, y }); }
    else if (w === "start") starts.push({ x, y });
    else if (w === "goal") goal = true;
  }));
  if (!starts.length) out.push({ text: "there is no start" });
  if (starts.length > 1) out.push({ text: "there is more than one start", at: starts[1] });
  if (!goal) out.push({ text: "there is no goal" });
  for (const [c, at] of unknown) out.push({ text: `the sign ${c} has no tile, so it is empty in the game`, at });
  const s = starts[0];
  if (s && !level.rows.slice(s.y + 1).some((r) => ["solid", "ledge"].includes(word.get(r[s.x]) ?? ""))) out.push({ text: "there is no ground under the start", at: s });
  return out;
}

// --------------------------------------------------------------- importing ----

const IMPORT_COLORS = 16;

/**
 * A picture file as rows of letters: frames of w by h, read left to right and then down. Colors the game already has are
 * used; the most common new ones are added, at most 16, and the rest become the nearest color.
 */
export function importPixels(art: Art, image: { width: number; height: number; data: ArrayLike<number> }, w: number, h: number): { colors: Color[]; rows: string[]; frames: number } {
  if (image.width % w || image.height % h || !image.width || !image.height) throw new Error(`the picture is ${image.width} by ${image.height}, which is not a whole number of pictures of ${w} by ${h}`);
  const across = image.width / w, frames = across * (image.height / h);
  if (frames > MAX.frames) throw new Error(`that is ${frames} pictures, and a sprite has at most ${MAX.frames}`);
  const at = (x: number, y: number) => {
    const i = (y * image.width + x) * 4, d = image.data;
    return d[i + 3] < 128 ? -1 : (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
  };
  const letters = new Map<number, string>([[-1, "."], ...art.colors.map((c): [number, string] => [(c.r << 16) | (c.g << 8) | c.b, c.letter])]);
  const count = new Map<number, number>();
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const c = at(x, y); if (!letters.has(c)) count.set(c, (count.get(c) ?? 0) + 1); }
  const colors = art.colors.slice();
  const fresh = [...count].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  for (const c of fresh.slice(0, IMPORT_COLORS)) {
    const letter = freeLetter(colors.map((x) => x.letter));
    if (!letter) break;
    colors.push({ letter, r: c >> 16, g: (c >> 8) & 255, b: c & 255 });
    letters.set(c, letter);
  }
  for (const c of fresh) {
    if (letters.has(c)) continue;
    const far = (k: Color) => (k.r - (c >> 16)) ** 2 + (k.g - ((c >> 8) & 255)) ** 2 + (k.b - (c & 255)) ** 2;
    letters.set(c, colors.reduce((best, k) => (far(k) < far(best) ? k : best)).letter);
  }
  const rows: string[] = [];
  for (let f = 0; f < frames; f++) for (let y = 0; y < h; y++) {
    let row = "";
    for (let x = 0; x < w; x++) row += letters.get(at((f % across) * w + x, Math.floor(f / across) * h + y));
    rows.push(row);
  }
  return { colors, rows, frames };
}

// ----------------------------------------------------------- undo and redo ----

/** All files of the game as text, and the versions before and after for undo and redo. */
export type Texts = Record<string, string>;
export type History = { past: Texts[]; now: Texts; next: Texts[]; joined: string | null };
const STEPS = 200;

export const startHistory = (now: Texts): History => ({ past: [], now, next: [], joined: null });

/** One file changed. Changes with the same `join` in a row (a stroke, a word being typed) are one step to undo. */
export function change(h: History, name: string, text: string, join: string | null = null): History {
  if (h.now[name] === text) return h;
  const now = { ...h.now, [name]: text };
  if (join !== null && join === h.joined) return { ...h, now, next: [] };
  return { past: [...h.past.slice(-(STEPS - 1)), h.now], now, next: [], joined: join };
}

export function undo(h: History): History {
  const now = h.past[h.past.length - 1];
  return now ? { past: h.past.slice(0, -1), now, next: [h.now, ...h.next], joined: null } : h;
}

export function redo(h: History): History {
  const [now, ...next] = h.next;
  return now ? { past: [...h.past, h.now], now, next, joined: null } : h;
}

/** A file that is new on disk: it is in every version, so undo cannot make it disappear from the list. */
export function addFile(h: History, name: string, text: string): History {
  const add = (t: Texts) => ({ [name]: text, ...t });
  return { past: h.past.map(add), now: add(h.now), next: h.next.map(add), joined: null };
}
