// The Range parser behind the arcfile: protocol, which lets <video> seek.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { parseRange } = createRequire(import.meta.url)("../electron/range.js");

test("parseRange handles open, closed and suffix ranges", () => {
  assert.deepEqual(parseRange("bytes=0-99", 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=500-", 1000), { start: 500, end: 999 });
  assert.deepEqual(parseRange("bytes=-100", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=900-5000", 1000), { start: 900, end: 999 });
});

test("parseRange serves the whole file when there is no usable range", () => {
  assert.equal(parseRange(null, 1000), null);
  assert.equal(parseRange("bytes=-", 1000), null);
  assert.equal(parseRange("items=0-1", 1000), null);
});

test("parseRange rejects ranges outside the file", () => {
  assert.equal(parseRange("bytes=1000-", 1000), "bad");
  assert.equal(parseRange("bytes=50-10", 1000), "bad");
});
