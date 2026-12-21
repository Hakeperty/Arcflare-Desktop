import { test } from "node:test";
import assert from "node:assert/strict";
import { videoProblem } from "../../src/lib/video";

const text = { label: "T", image: false, imageOnly: false };
const both = { label: "B", image: true, imageOnly: false };
const only = { label: "O", image: true, imageOnly: true };

test("videoProblem asks for what is missing", () => {
  assert.match(videoProblem(undefined, "a", "") || "", /Choose a video model/);
  assert.match(videoProblem(only, "a boat", "") || "", /Choose a starting picture/);
  assert.match(videoProblem(text, "  ", "") || "", /Describe the clip/);
});

test("videoProblem allows a prompt, a picture, or both", () => {
  assert.equal(videoProblem(text, "a boat", ""), null);
  assert.equal(videoProblem(both, "", "/p.png"), null);
  assert.equal(videoProblem(only, "", "/p.png"), null);
});

test("a picture left over from another model does not stand in for the prompt", () => {
  assert.equal(videoProblem(text, "", "/p.png"), "Describe the clip.");
});
