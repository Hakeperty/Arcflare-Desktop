import { test } from "node:test";
import assert from "node:assert/strict";
import { decode, fileProblem, matches, MAX_FILE_CHARS, toMarkdown, withFiles } from "../../src/lib/chat";

const user = { role: "user" as const, content: "what is this?", files: [{ name: "a.md", text: "x\n```js\n1\n```\n" }] };

test("an attached file goes before the question, in a fence its own backticks cannot close", () => {
  assert.equal(withFiles(user), "File: a.md\n````\nx\n```js\n1\n```\n````\n\nwhat is this?");
  assert.equal(withFiles({ role: "user", content: "hi" }), "hi");
  assert.equal(withFiles({ ...user, content: "" }).endsWith("````"), true);
});

test("a binary file or too much text is refused with the reason", () => {
  assert.match(fileProblem([{ name: "a.png", text: "\x89PNG\r\n\x1a\n" }])!, /a\.png is not a text file/);
  assert.match(fileProblem([{ name: "a", text: "x".repeat(MAX_FILE_CHARS) }, { name: "b", text: "x" }])!, /too much text/);
  assert.equal(fileProblem(user.files), null);
});

test("text from older Windows programs is read, not refused", () => {
  assert.equal(decode(new Uint8Array([0x68, 0xe5, 0x72]).buffer), "hår");
  assert.equal(decode(new TextEncoder().encode("hår").buffer as ArrayBuffer), "hår");
});

test("search looks in titles, messages and file names", () => {
  const c = { title: "Taxes", turns: [user, { role: "assistant" as const, content: "A Markdown file" }] };
  for (const q of ["", " tax", "MARKDOWN", "a.md"]) assert.equal(matches(c, q), true, q);
  assert.equal(matches(c, "nothing"), false);
});

test("a saved chat has its title, both sides and the files", () => {
  assert.equal(toMarkdown({ title: "T", turns: [user, { role: "assistant", content: "notes" }] }),
    `# T\n\n## You\n\n${withFiles(user)}\n\n## Model\n\nnotes\n`);
});
