// Drawing in steps: what a model writes is read forgivingly, drawn exactly, and asked for again when it is clearly wrong.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ChatMessage } from "../../src/lib/api";
import { levelProblems, readArt, type Art } from "../../src/lib/game";
import { askFor, drawSteps, makeStep, MOST, nextStep, readShapes, stepProblem, underOf, writeShapes, type Canvas, type Step } from "../../src/lib/steps";

const blank = (w: number, h: number) => Array.from({ length: h }, () => ".".repeat(w));
const canvas = (kind: Canvas["kind"], w: number, h: number, base = blank(w, h)): Canvas => ({ kind, w, h, base });
const none: Art = { colors: [], colorNotes: [], tiles: [], sprites: [], end: [] };
const read = readArt(readFileSync("electron/game-template/lanternfall/art.txt", "utf8"));
assert.ok(read.ok);
const game = read.value;
const signs = game.tiles.map((t) => t.sign);
const picture = (c: Canvas, ...steps: [string, string][]) => drawSteps(c, none, steps.map(([id, text]): Step => ({ id, text }))).rows;

test("shapes are read in the ways that models write them, and the rest is skipped", () => {
  const { shapes, bad } = readShapes([
    "<think>", "circle blue 1 1 1", "</think>", "Here are the shapes:", "```", "- circle red 8 5 4 // the cap", "2. Rectangle(dark green, 1, 2, 3, 4)",
    "square white x=1 y=2 size=3", "ellipse #a0B0c0 4 4 2.5 1", "dot darker red 3 3", "circle lighter 2 2 1", "oval light blue 1 1 2 2", "```",
    "circle nocolor 1 1 1", "rect red 1 2", "circle red 1 1 0", "A circle would be nice.",
  ].join("\n"), "picture");
  assert.equal(writeShapes(shapes), [
    "circle red 8 5 4 // the cap", "rect dark green 1 2 3 4", "rect white 1 2 3 3", "ellipse #a0b0c0 4 4 2.5 1", "dot dark red 3 3",
    "circle lighter 2 2 1", "ellipse light blue 1 1 2 2",
  ].join("\n"));
  assert.equal(bad.length, 3);
  assert.equal(readShapes("<think>circle red 1 1 1", "picture").shapes.length, 0, "a thought that was cut off is no drawing");
  assert.equal(readShapes("dot red 1 1\n".repeat(500), "picture").shapes.length, MOST);
});

test("the signs of a level are read, also those that look like quotes, comments or brackets", () => {
  const { shapes, bad } = readShapes('rect # 0 24 40 4 // ground\ndot " 3 4\ndot "S" 1 2\nline `=` 1 2 3 2\ndot * 5 5\nrect empty 1 1 2 2\ndot Q 1 1\ndot: ^ 7 7', "level", signs);
  assert.deepEqual(shapes.map((s) => s.ink), ["#", '"', "S", "=", "*", ".", "^"]);
  assert.deepEqual(bad, ["dot Q 1 1"]);
  assert.equal(writeShapes(shapes).split("\n")[0], "rect # 0 24 40 4 // ground");
});

test("each shape covers the dots it should, and nothing outside", () => {
  const at = (line: string) => picture(canvas("picture", 5, 5), ["more", line]).map((r) => r.replace(/[^.]/g, "x")).join("/");
  assert.equal(at("rect red 1 1 2 3"), "...../.xx../.xx../.xx../.....");
  assert.equal(at("circle red 2 2 1"), "...../..x../.xxx./..x../.....");
  assert.equal(at("ellipse red 2 2 2 1"), "...../.xxx./xxxxx/.xxx./.....");
  assert.equal(at("triangle red 0 4 4 4 0 0"), "x..../xx.../xxx../xxxx./xxxxx");
  assert.equal(at("line red -2 0 9 0"), "xxxxx/...../...../...../.....");
  assert.equal(at("dot red 5 0"), "...../...../...../...../.....");
  assert.equal(at("rect red 0 0 3 3\nrect empty 1 1 1 1"), "xxx../x.x../xxx../...../.....");
  assert.equal(at("rect red 1 1 1 1\noutline black"), ".x.../xxx../.x.../...../.....");
});

test("light and details stay on the picture, and two shadows that overlap are one", () => {
  const c = canvas("picture", 4, 1);
  const rows = picture(c, ["block", "rect red 0 0 3 1"], ["light", "rect darker 0 0 2 1\nrect darker 1 0 3 1"]);
  assert.equal(rows[0][3], ".");
  assert.equal(rows[0][0], rows[0][1]);
  assert.equal(rows[0][0], rows[0][2]);
  assert.equal(picture(c, ["block", "rect red 0 0 2 1"], ["details", "rect white 0 0 4 1"])[0].slice(2), "..");
});

test("a hidden step is not drawn, and what was there before is kept", () => {
  const c = canvas("picture", 2, 1, ["n."]);
  assert.deepEqual(drawSteps(c, game, [{ id: "more", text: "dot red 1 0", hidden: true }]).rows, ["n."]);
  assert.match(drawSteps(c, game, [{ id: "more", text: "dot red 1 0" }]).rows[0], /^n[^.]$/);
});

test("a color close to one of the game becomes that one, and a new one is added", () => {
  const c = canvas("picture", 1, 1), draw = (line: string) => drawSteps(c, game, [{ id: "block", text: line }]);
  assert.deepEqual(draw("dot #e05848 0 0"), { rows: ["r"], colors: game.colors });
  assert.equal(draw("dot pink 0 0").colors.length, game.colors.length + 1);
});

test("things in a level stand on the ground, not in it and not over a gap, and there is one start", () => {
  const c = canvas("level", 12, 6);
  const { rows } = drawSteps(c, game, [
    { id: "block", text: "rect # 0 4 4 2\nrect # 6 4 6 2" },
    { id: "things", text: "dot S 0 0\ndot S 1 5\ndot M 5 0\ndot D 11 1\ndot # 8 0" },
    { id: "details", text: "dot o 4 1\ndot o 7 5" },
  ]);
  assert.deepEqual(rows, ["............", "....o.......", "............", ".S....Mo...D", "####..######", "####..######"]);
  assert.deepEqual(levelProblems({ w: 12, h: 6, rows, notes: [], end: [] }, game), []);
});

test("emptying takes ground away, but the start and the goal only when the person asks for a step", () => {
  const c = canvas("level", 4, 2, ["S..D", "####"]), text = "rect empty 0 0 4 2";
  assert.deepEqual(drawSteps(c, game, [{ id: "parts", text }]).rows, ["S..D", "...."]);
  assert.deepEqual(drawSteps(c, game, [{ id: "more", text }]).rows, ["....", "...."]);
});

test("the ground under grass is what the other levels of the game have there", () => {
  const under = underOf([["....", "####", "%%%%", "%%%%"]], game);
  assert.deepEqual([...under], [["#", "%"]]);
  const c = { ...canvas("level", 4, 4), under };
  assert.deepEqual(drawSteps(c, game, [{ id: "block", text: "rect # 0 2 4 2\nrect # 2 1 2 3" }]).rows, ["....", "..##", "##%%", "%%%%"]);
});

test("the steps come in order, the outline needs no model, and then there can always be one more", async () => {
  const c = canvas("picture", 16, 16), ids: string[] = [];
  const steps: Step[] = [];
  for (let i = 0; i < 7; i++) { ids.push(nextStep(c, steps)); steps.push({ id: ids[i], text: "" }); }
  assert.deepEqual(ids, ["block", "parts", "light", "details", "outline", "more", "more"]);
  const { step } = await makeStep(() => { throw new Error("asked"); }, c, none, [], "outline", "");
  assert.equal(step.text, "outline black");
  assert.equal(nextStep(canvas("picture", 8, 8), steps.slice(0, 4)), "more", "a tile fills its square, so it has no outline");
});

test("the example in the question follows its own rules, at every size", () => {
  for (const [c, art] of [[canvas("picture", 8, 8), none], [canvas("picture", 64, 48), none], [canvas("level", 120, 28), game], [canvas("level", 12, 8), game]] as const) {
    for (const id of ["block", "parts", "light", "details", "things"].filter((x) => c.kind === "level" ? x !== "light" : x !== "things")) {
      const [system] = askFor(c, art, [], id, "x");
      const { shapes, bad } = readShapes(system.content.split("for something else:\n")[1], c.kind, signs);
      assert.ok(shapes.length > 0 && bad.length === 0, `${c.kind} ${c.w} ${id}: ${bad}`);
      assert.ok(shapes.every((s) => s.n[0] < c.w && s.n[1] < c.h));
    }
  }
});

test("the question says what is there, what is wanted, and which tiles the step may use", () => {
  const c = canvas("level", 12, 6), ground: Step = { id: "block", text: "rect # 0 4 4 2\nrect # 6 4 6 2" };
  const [system, user] = askFor(c, game, [ground], "parts", "a cave", "more on the right");
  assert.match(user.content, /a cave[\s\S]*row 4: columns 0 to 3\nrow 4: columns 6 to 11[\s\S]*more on the right/);
  assert.match(system.content, /^= is thin platform/m);
  assert.doesNotMatch(system.content, /^S is/m);
  assert.match(askFor(canvas("picture", 2, 1, ["r."]), game, [], "parts", "x")[1].content, /r\.\nr is #e25448/);
});

test("a step that is clearly wrong is asked for once more, with the reason", async () => {
  const c = canvas("picture", 16, 16), asked: ChatMessage[][] = [];
  const say = (...answers: string[]) => async (m: ChatMessage[]) => { asked.push(m); return answers.shift()!; };
  const good = await makeStep(say("dot red 1 1", "circle red 8 8 7"), c, none, [], "block", "a ball");
  assert.deepEqual(good, { step: { id: "block", text: "circle red 8 8 7" }, problem: null });
  assert.match(asked[1].at(-1)!.content, /too small/);
  const poor = await makeStep(say("dot red 1 1", "dot red 2 2"), c, none, [], "block", "a ball");
  assert.equal(poor.step.text, "dot red 2 2");
  assert.match(poor.problem!, /too small/);
  await assert.rejects(makeStep(say("I cannot draw.", "Sorry."), c, none, [], "block", "a ball"), /did not draw/);
  assert.equal(asked.length, 6);
});

test("what the game needs and is missing is told", async () => {
  const c = canvas("level", 12, 6), ground: Step = { id: "block", text: "rect # 0 4 12 2" };
  assert.match(stepProblem(c, game, [], { id: "block", text: "rect # 0 5 3 1" })!, /bottom row/);
  assert.equal(stepProblem(c, game, [], ground), null);
  assert.match(stepProblem(c, game, [ground], { id: "things", text: "dot S 0 0" })!, /no goal/);
  assert.match(stepProblem(c, game, [ground], { id: "parts", text: "rect # 0 4 2 1" })!, /change nothing/);
  await assert.rejects(makeStep(async () => "", c, none, [], "block", ""), /no tile for this step/);
});
