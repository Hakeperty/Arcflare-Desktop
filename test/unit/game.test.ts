// The game tab changes a game only through its text files, so what it reads, changes and writes back is checked here.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addFile, between, change, fill, freeLetter, importPixels, isBlank, levelProblems, newLevel, placeTile, put, readArt, readLevel, redo, resizeLevel, startHistory, undo, writeArt, writeLevel, type Art, type Level, type Read } from "../../src/lib/game";

const value = <T,>(r: Read<T>): T => { assert.ok(r.ok, r.ok ? "" : `line ${r.problem.line}: ${r.problem.text}`); return r.value; };
const problem = (r: Read<unknown>) => { assert.ok(!r.ok); return r.problem; };
const template = (f: string) => readFileSync(`electron/game-template/lanternfall/${f}`, "utf8");
const solid = Array(8).fill("aaaaaaaa").join("\n");
const ART = `colors 1\na 1 2 3\n\ntile # solid\n${solid}\n\ntile S start\n${solid}\n\ntile D goal\n${solid}\n\ntile = ledge\n${solid}\n`;
const level = (...rows: string[]): Level => ({ w: rows[0].length, h: rows.length, rows, notes: [], end: [] });

test("the game to start from is read and written back letter for letter, and its levels can be played", () => {
  assert.equal(writeArt(value(readArt(template("art.txt")))), template("art.txt"));
  for (const f of ["levels/hill1.level", "levels/hill2.level"]) {
    assert.equal(writeLevel(value(readLevel(template(f)))), template(f));
    assert.deepEqual(levelProblems(value(readLevel(template(f))), value(readArt(template("art.txt")))), []);
  }
});

test("notes stay above their part, and Windows line ends are read", () => {
  const text = "// my colors\ncolors 1\na 1 2 3\n\n// the wall\n// of stone\ntile # solid\n" + solid + "\n\n// the end\n";
  assert.equal(writeArt(value(readArt(text.replace(/\n/g, "\r\n")))), text);
  const l = "// one\nlevel 2 1\n.#\n\n// after\n";
  assert.equal(writeLevel(value(readLevel(l))), l);
});

test("a picture row that starts with // is part of the picture, not a note", () => {
  const text = "level 2 2\n//\n..\n";
  assert.equal(writeLevel(value(readLevel(text))), text);
});

test("a mistake in a file is told with its line", () => {
  assert.equal(problem(readLevel("level 3 2\n...\n..\n")).line, 3);
  assert.equal(problem(readLevel("level 3 2\n...\n")).line, 2);
  assert.equal(problem(readLevel("level 0 2\n")).line, 1);
  assert.match(problem(readLevel("")).text, /no level/);
  assert.match(problem(readLevel("level 1 1\n.\nlevel 1 1\n.\n")).text, /one level/);
  assert.equal(problem(readLevel("level 1 1\n.\n\ncolors 0\n")).line, 4);
  assert.equal(problem(readLevel("\n\nmusic 3\n")).line, 3);
  assert.match(problem(readArt("level 1 1\n.\n")).text, /own file/);
  assert.match(problem(readArt("colors 2\na 1 2 3\na 1 2 3\n")).text, /twice/);
  assert.match(problem(readArt("colors 1\na 1 2 256\n")).text, /0 to 255/);
  assert.match(problem(readArt("colors 1\n")).text, /a color is/);
  assert.match(problem(readArt("tile # wall\n")).text, /one of/);
  assert.match(problem(readArt("tile . solid\n")).text, /not a dot/);
  assert.match(problem(readArt("sprite Hero 1 1 1\n.\n")).text, /a to z/);
  assert.match(problem(readArt("sprite abcdefghijklmnopq 1 1 1\n.\n")).text, /at most 16/);
  assert.match(problem(readArt("sprite hero 1 1 1\né\n")).text, /keyboard/);
});

test("painting: outside is ignored, a fast stroke has no gaps, fill stops at other letters", () => {
  const rows = ["..", ".."];
  assert.equal(put(rows, 2, 0, "#"), rows);
  assert.equal(put(rows, 0, -1, "#"), rows);
  assert.deepEqual(put(rows, 1, 1, "#"), ["..", ".#"]);
  assert.deepEqual(between({ x: 0, y: 0 }, { x: 3, y: 1 }).map((d) => d.x), [0, 1, 2, 3]);
  assert.deepEqual(between({ x: 2, y: 2 }, { x: 2, y: 2 }), [{ x: 2, y: 2 }]);
  assert.deepEqual(fill([".#.", ".#.", "##."], 0, 0, "o"), ["o#.", "o#.", "##."]);
  assert.equal(fill(rows, 0, 0, "."), rows);
  assert.equal(fill(rows, 9, 9, "o"), rows);
});

test("a level keeps one start, and a click outside does not lose it", () => {
  const art = value(readArt(ART));
  const l = level("S..", "###");
  assert.deepEqual(placeTile(l, art, 2, 0, "S").rows, ["..S", "###"]);
  assert.deepEqual(placeTile(l, art, 9, 0, "S").rows, l.rows);
  assert.deepEqual(placeTile(l, art, 0, 0, "S").rows, l.rows);
});

test("a new size keeps the ground at the bottom", () => {
  assert.deepEqual(resizeLevel(level("S.", "##"), 3, 3).rows, ["...", "S..", "##."]);
  assert.deepEqual(resizeLevel(level("..", "S.", "##"), 1, 2).rows, ["S", "#"]);
});

test("what is wrong with a level is named, with its place", () => {
  const art = value(readArt(ART));
  const said = (l: Level) => levelProblems(l, art).map((p) => p.text).join("; ");
  assert.equal(said(level("S.D", "###")), "");
  assert.equal(said(level("S.D", "=..")), "");
  assert.match(said(newLevel()), /no start; there is no goal/);
  assert.match(said(level("S.D", ".##")), /no ground under the start/);
  assert.match(said(level("SSD", "###")), /more than one start/);
  assert.deepEqual(levelProblems(level("S?D", "###"), art)[0].at, { x: 1, y: 0 });
});

test("a tile without a picture is known, so the editor can show its sign", () => {
  assert.ok(isBlank(["..", ".."]));
  assert.ok(!isBlank(["..", ".a"]));
});

test("importing: known colors are used, new ones added, clear dots stay clear, frames follow each other", () => {
  const art: Art = { ...value(readArt(ART)), colors: [{ letter: "a", r: 1, g: 2, b: 3 }] };
  const data = [1, 2, 3, 255, 9, 9, 9, 255, 5, 5, 5, 0, 9, 9, 9, 255];
  const got = importPixels(art, { width: 2, height: 2, data }, 1, 1);
  assert.equal(got.frames, 4);
  assert.deepEqual(got.rows, ["a", "b", ".", "b"]);
  assert.deepEqual(got.colors[1], { letter: "b", r: 9, g: 9, b: 9 });
  assert.throws(() => importPixels(art, { width: 3, height: 2, data: [] }, 2, 2), /whole number/);
  const many = Array.from({ length: 40 }, (_, i) => [i * 6, 0, 0, 255]).flat();
  assert.equal(importPixels(art, { width: 40, height: 1, data: many }, 40, 1).colors.length, 17);
});

test("undo and redo: a stroke is one step, and a new file stays", () => {
  let h = startHistory({ a: "1" });
  h = change(change(h, "a", "2", "stroke1"), "a", "3", "stroke1");
  h = change(h, "a", "4", "stroke2");
  assert.equal(undo(h).now.a, "3");
  assert.equal(undo(undo(h)).now.a, "1");
  assert.equal(undo(undo(undo(h))).now.a, "1");
  assert.equal(redo(undo(h)).now.a, "4");
  assert.equal(change(h, "a", "4"), h);
  assert.equal(undo(addFile(h, "b", "new")).now.b, "new");
  assert.equal(change(undo(h), "a", "5").next.length, 0);
});

test("a stroke after an undo does not join the one before it", () => {
  const h = undo(change(change(startHistory({ a: "1" }), "a", "2", "s"), "a", "3", "t"));
  assert.equal(undo(change(h, "a", "9", "s")).now.a, "2");
});

test("a new letter is one that is free, and there is an end to them", () => {
  assert.equal(freeLetter(["a", "b"]), "c");
  const all: string[] = [];
  for (let l = freeLetter(all); l; l = freeLetter(all)) all.push(l);
  // All of the keyboard except the dot, which is empty, and /, because a row of // looks like a note.
  assert.equal(all.length, 92);
  assert.ok(!all.includes(".") && !all.includes("/"));
});
