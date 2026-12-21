import { test } from "node:test";
import assert from "node:assert/strict";
import { currentUse } from "../../src/lib/contextUse";

const loaded = { id: "a:q4", servedId: "a", port: 1, ctx: 8192, name: "A" };
const use = { model: "a:q4", ctx: 8192, tokens: 3000, dropped: 6 };
const question = {}, answer = { use };

test("currentUse gives the figures of the last reply while its model is loaded", () => {
  assert.equal(currentUse([question, answer], loaded), use);
  assert.equal(currentUse([], loaded), null);
});

test("currentUse gives nothing for another model, another context size or no model", () => {
  assert.equal(currentUse([question, answer], { ...loaded, id: "b:q4" }), null);
  assert.equal(currentUse([question, answer], { ...loaded, ctx: 4096 }), null);
  assert.equal(currentUse([question, answer], null), null);
});

test("currentUse does not go back past a reply that was stopped or failed", () => {
  assert.equal(currentUse([question, answer, question, {}], loaded), null);
});

test("currentUse gives nothing when the server reported no figures and nothing was left out", () => {
  assert.equal(currentUse([{ use: { ...use, tokens: null, dropped: 0 } }], loaded), null);
});
