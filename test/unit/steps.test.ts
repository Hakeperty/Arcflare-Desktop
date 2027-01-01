// Drawing in steps: what a model writes is read forgivingly, drawn exactly, and asked for again when it is clearly wrong.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ChatMessage } from "../../src/lib/api";
import { levelProblems, readArt, type Art } from "../../src/lib/game";
import { askFor, drawSteps, makeStep, MOST, nextStep, readShapes, replacesPicture, stepProblem, stuck, underOf, writeShapes, type Canvas, type Step } from "../../src/lib/steps";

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
    "<think>", "circle blue 1 1 1 1", "</think>", "Here are the shapes:", "```", "- circle red 2 1 13 8 // the cap", "2. Rectangle(dark green, 1, 2, 3, 4)",
    "square white left=1 top=2 right=3 bottom=4", "ellipse #a0B0c0 1 1 4 4", "dot darker red 3 3 mirror // eyes", "circle lighter 2 2 3 3", "oval light blue 1 1 2 2 shine", "```",
    "circle green 5 5 2 // a center and a radius", "rect brown 10 20 6 4 // a width and a height", "line red 9 9 -2 0",
    "circle nocolor 1 1 1 1", "rect red 1 2", "rect red 5 5 0 0", "A circle would be nice.",
  ].join("\n"), "picture");
  assert.equal(writeShapes(shapes), [
    "circle red 2 1 13 8 // the cap", "rect dark green 1 2 3 4", "rect white 1 2 3 4", "circle #a0b0c0 1 1 4 4", "dot dark red 3 3 mirror // eyes",
    "circle lighter 2 2 3 3", "circle light blue 1 1 2 2 // shine", "circle green 3 3 7 7 // a center and a radius", "rect brown 10 20 15 23 // a width and a height", "line red 9 9 -2 0",
  ].join("\n"));
  assert.equal(writeShapes(readShapes(writeShapes(shapes), "picture").shapes), writeShapes(shapes), "what is written is read back the same");
  assert.equal(bad.length, 3);
  assert.equal(readShapes("<think>circle red 1 1 1 1", "picture").shapes.length, 0, "a thought that was cut off is no drawing");
  assert.equal(readShapes("dot red 1 1\n".repeat(500), "picture").shapes.length, MOST);
});

test("the signs of a level are read, also those that look like quotes, comments or brackets", () => {
  const { shapes, bad } = readShapes('rect # 0 24 39 27 // ground\ndot " 3 4\ndot "S" 1 2\nline `=` 1 2 3 2\ndot * 5 5\nrect empty 1 1 2 2\ndot Q 1 1\ndot: ^ 7 7', "level", signs);
  assert.deepEqual(shapes.map((s) => s.ink), ["#", '"', "S", "=", "*", ".", "^"]);
  assert.deepEqual(bad, ["dot Q 1 1"]);
  assert.equal(writeShapes(shapes).split("\n")[0], "rect # 0 24 39 27 // ground");
});

test("each shape covers the dots it should, and nothing outside", () => {
  const at = (line: string) => picture(canvas("picture", 5, 5), ["more", line]).map((r) => r.replace(/[^.]/g, "x")).join("/");
  assert.equal(at("rect red 1 1 2 3"), "...../.xx../.xx../.xx../.....");
  assert.equal(at("circle red 1 1 3 3"), "...../..x../.xxx./..x../.....");
  assert.equal(at("circle red 0 0 4 4"), ".xxx./xxxxx/xxxxx/xxxxx/.xxx.");
  assert.equal(at("triangle red 0 1 4 3"), "...../..x../.xxx./xxxxx/.....");
  assert.equal(at("line red -2 0 9 0"), "xxxxx/...../...../...../.....");
  assert.equal(at("dot red 5 0"), "...../...../...../...../.....");
  assert.equal(at("rect red 0 0 1 0 mirror\ndot red 0 2 mirror"), "xx.xx/...../x...x/...../.....");
  assert.equal(at("rect red 0 0 2 2\nrect empty 1 1 1 1"), "xxx../x.x../xxx../...../.....");
  assert.equal(picture(canvas("picture", 5, 5), ["block", "dot red 1 1"], ["outline", "outline black"]).map((r) => r.replace(/[^.]/g, "x")).join("/"), ".x.../xxx../.x.../...../.....");
});

test("light falls on the upper edge, shadow on the lower and right one, and small parts keep their color", () => {
  const rows = picture(canvas("picture", 6, 7), ["block", "rect red 0 0 4 6"], ["parts", "rect white 1 1 1 2"], ["light", "shade"]);
  const [lit, plain, dark] = [rows[0][0], rows[2][3], rows[6][0]];
  assert.equal(new Set([lit, plain, dark]).size, 3);
  assert.deepEqual([rows[0][3], rows[6][3], rows[3][4]], [lit, dark, dark]);
  assert.equal(rows[1][1], rows[2][1]);
  assert.ok(rows.every((r) => r[5] === "."), "nothing is drawn beside the picture");
});

test("details stay on the picture, and two shadows that overlap are one", () => {
  const c = canvas("picture", 4, 1), rows = picture(c, ["block", "rect red 0 0 2 0"], ["details", "rect darker 0 0 1 0\nrect darker 1 0 3 0"]);
  assert.equal(rows[0][3], ".");
  assert.ok(rows[0][0] === rows[0][1] && rows[0][1] === rows[0][2]);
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

test("ground reaches the bottom, a platform is one row in the air, and things stand on the ground", () => {
  const c = canvas("level", 16, 10);
  const { rows } = drawSteps(c, game, [
    { id: "block", text: "rect # 0 7 5 7\nrect # 9 6 15 9" },
    { id: "parts", text: "rect = 6 4 8 9\nrect # 0 0 15 9 // the whole level\nrect = 6 8 8 8 // closes the gap\nrect = 0 1 5 1 // out of reach" },
    { id: "things", text: "dot M 2 5 // beside the start\ndot S 0 9\ndot M 7 5\ndot ^ 12 9\ndot D 15 0" },
    { id: "details", text: "dot o 7 1\ndot o 10 8" },
  ]);
  assert.deepEqual(rows, [
    "................", ".......o........", "................", "................", "......===.......", ".........Mo.^..D",
    "S........#######", "######...#######", "######...#######", "######...#######",
  ]);
});

test("emptying takes ground away, but the start and the goal only when the person asks for a step", () => {
  const c = canvas("level", 4, 2, ["S..D", "####"]), text = "rect empty 0 0 3 1";
  assert.deepEqual(drawSteps(c, game, [{ id: "details", text }]).rows, ["S..D", "...."]);
  assert.deepEqual(drawSteps(c, game, [{ id: "more", text }]).rows, ["....", "...."]);
});

test("the ground under grass is what the other levels of the game have there", () => {
  const under = underOf([["....", "####", "%%%%", "%%%%"]], game);
  assert.deepEqual([...under], [["#", "%"]]);
  const c = { ...canvas("level", 4, 6), under };
  assert.deepEqual(drawSteps(c, game, [{ id: "block", text: "rect # 0 3 1 5\nrect # 2 2 3 5" }]).rows, ["....", "....", "..##", "##%%", "%%%%", "%%%%"]);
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
    for (const id of ["block", "parts", "details", "more", ...(c.kind === "level" ? ["things"] : [])]) {
      const [system] = askFor(c, art, [], id, "x");
      const { shapes, bad } = readShapes(system.content.split(/\nExample, .*\n/)[1], c.kind, signs);
      assert.ok(shapes.length > 0 && bad.length === 0, `${c.kind} ${c.w} ${id}: ${bad}`);
      assert.ok(shapes.every((s) => s.n.every((v, i) => v >= 0 && v < (i % 2 ? c.h : c.w))));
    }
  }
});

test("the question says what is there, what is wanted, and which tiles the step may use", () => {
  const c = canvas("level", 12, 9), ground: Step = { id: "block", text: "rect # 0 4 3 5\nrect # 6 4 11 5" };
  const [system, user] = askFor(c, game, [ground], "parts", "a cave", "more on the right");
  assert.match(user.content, /a cave[\s\S]*row 4: columns 0 to 3\nrow 4: columns 6 to 11[\s\S]*more on the right/);
  assert.match(system.content, /^= is thin platform/m);
  assert.doesNotMatch(system.content, /^S is/m);
  assert.match(askFor(canvas("picture", 2, 1, ["r."]), game, [], "parts", "x")[1].content, /r\.\nr is #e25448/);
});

test("big shapes are moved and sized to fill the canvas, and keep touching", async () => {
  const c = canvas("picture", 16, 16), block = async (answer: string) => (await makeStep(async () => answer, c, none, [], "block", "a mushroom")).step.text;
  assert.equal(await block("circle red 8 2 14 5\nrect cream 10 6 12 8"), "circle red 1 1 14 8\nrect cream 5 9 10 14");
  assert.equal(await block("rect red 1 1 14 14"), "rect red 1 1 14 14");
});

test("a repeated or endless answer is stopped, and only what can be seen of it is kept", async () => {
  assert.equal(stuck("rect red 0 0 5 5\n".repeat(4), 10), true);
  assert.equal(stuck("rect red 0 0 5 5\nrect blue 0 0 5 5\n".repeat(4), 10), false);
  assert.equal(stuck(Array.from({ length: 40 }, (_, i) => `dot red ${i} 0\n`).join(""), 10), true);
  const c = canvas("picture", 16, 16), loop = "rect red 2 2 9 9\nrect red 2 2 9 9\nrect blue 40 2 50 9\n" + Array.from({ length: 30 }, (_, i) => `dot blue ${i % 16} ${i >> 4}`).join("\n");
  const { step } = await makeStep(async () => loop, c, none, [], "parts", "");
  assert.equal(step.text.split("\n").length, 14);
  assert.equal(step.text.match(/rect/g)!.length, 1);
});

test("a level has one start on the left and one goal to the right of it, whatever the model wrote", async () => {
  const c = canvas("level", 40, 12), ground: Step = { id: "block", text: "rect # 0 8 39 11" };
  for (const answer of ["dot M 20 2", "dot S 30 0\ndot D 1 0\ndot M 20 2", "dot S 4 0\ndot D 9 0\ndot D 35 0"]) {
    const { step, problem } = await makeStep(async () => answer, c, game, [ground], "things", "");
    assert.equal(problem, null);
    const rows = drawSteps(c, game, [ground, step]).rows, all = rows.join("");
    assert.equal(all.match(/S/g)!.length, 1);
    assert.equal(all.match(/D/g)!.length, 1);
    assert.ok(rows[7].indexOf("S") < 20 && rows[7].indexOf("D") > 20, rows[7]);
  }
});

test("a step that is clearly wrong is asked for once more, with the reason", async () => {
  const c = canvas("picture", 16, 16), asked: ChatMessage[][] = [];
  const say = (...answers: string[]) => async (m: ChatMessage[]) => { asked.push(m); return answers.shift()!; };
  const good = await makeStep(say("dot red 1 1", "circle red 1 1 14 14"), c, none, [], "block", "a ball");
  assert.deepEqual(good, { step: { id: "block", text: "circle red 1 1 14 14" }, problem: null });
  assert.match(asked[1].at(-1)!.content, /too small/);
  const poor = await makeStep(say("dot red 1 1", "line blue 2 2 9 9"), c, none, [], "block", "a ball");
  assert.match(poor.step.text, /^line blue/);
  assert.match(poor.problem!, /too small/);
  await assert.rejects(makeStep(say("I cannot draw.", "Sorry."), c, none, [], "block", "a ball"), /did not draw/);
  assert.equal(asked.length, 6);
});

test("what the game needs and is missing is told", async () => {
  const c = canvas("level", 12, 9), ground: Step = { id: "block", text: "rect # 0 4 11 8" };
  assert.match(stepProblem(c, game, [], { id: "block", text: "rect # 0 5 3 8" })!, /bottom row/);
  assert.equal(stepProblem(c, game, [], ground), null);
  assert.match(stepProblem(c, game, [ground], { id: "things", text: "dot S 0 0" })!, /no goal/);
  assert.match(stepProblem(c, game, [ground], { id: "parts", text: "rect # 0 5 2 5" })!, /change nothing/);
  await assert.rejects(makeStep(async () => "", c, none, [], "block", ""), /no tile for this step/);
});

test("a picture that the steps did not make or begin from is not replaced without a word", () => {
  const byHand = ["r.", ".r"], made = ["gg", "gg"], none = blank(2, 2);
  assert.equal(replacesPicture(byHand, none, null), true);
  assert.equal(replacesPicture(none, none, null), false);
  assert.equal(replacesPicture(byHand, byHand, null), false); // begun from it
  assert.equal(replacesPicture(made, none, "gggg"), false); // put there by the steps
  assert.equal(replacesPicture(byHand, none, "gggg"), true); // changed by hand since, or undone
});
