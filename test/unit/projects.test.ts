import { test } from "node:test";
import assert from "node:assert/strict";
import { lastAnswer, statusOf, wanting, withThread } from "../../src/lib/projects";
import type { Project, Thread } from "../../src/lib/api";

const thread = (id: string, over: Partial<Thread>): Thread => ({ id, state: "answered", queued: 0, note: null, seen: true, done: false, asks: false, messages: [], ...over });
const project = (id: string, threads: Thread[]): Project => ({ id, name: id, about: "", folder: null, created: 0, threads });

test("a waiting thread says how many go before it, across projects", () => {
  const late = thread("c", { state: "waiting", queued: 3 }), next = thread("b", { state: "waiting", queued: 2 });
  const all = [project("p", [late, thread("x", {})]), project("q", [thread("a", { state: "working", queued: 9 }), next])];
  assert.equal(statusOf(late, all).text, "waiting, 2 before it");
  assert.equal(statusOf(next, all).text, "waiting, 1 before it");
  assert.equal(statusOf(next, [project("q", [next])]).text, "next");
});

test("only a question or something new counts as wanting the person", () => {
  const all = [project("p", [
    thread("a", { state: "working", asks: true }), thread("b", { seen: false }), thread("c", { state: "failed", seen: false }),
    thread("d", { state: "working", seen: false }), thread("e", { state: "waiting", seen: false }), thread("f", {})])];
  assert.equal(wanting(all), 3);
});

test("the preview is the newest answer as plain words", () => {
  const m = (role: "user" | "model", text: string) => ({ id: text, role, text, at: 0 });
  assert.equal(lastAnswer(thread("a", { messages: [m("user", "q"), m("model", "**Yes.**\n\n- a-b\n\n```js\nx()\n```"), m("user", "and?"), m("model", "")] })), "Yes. a-b x()");
});

test("an event replaces its thread, or adds it, and leaves other projects alone", () => {
  const list = { hold: "x", projects: [project("p", [thread("a", {})]), project("q", [])] };
  const changed = withThread(list, { projectId: "p", hold: null, thread: thread("a", { state: "failed" }) });
  assert.deepEqual(changed.projects[0].threads.map((t) => t.state), ["failed"]);
  assert.equal(changed.projects[1], list.projects[1]);
  assert.equal(withThread(changed, { projectId: "q", hold: null, thread: thread("z", {}) }).projects[1].threads.length, 1);
});
