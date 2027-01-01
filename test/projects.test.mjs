// Projects (electron/projects.js) on the real engine and agent, with a stand-in for the model server.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const tmp = mkdtempSync(join(tmpdir(), "arcflare-projects-"));
process.env.ARCFLARE_HOME = join(tmp, "home");
const require = createRequire(import.meta.url);
const eng = require("../electron/engine.js");
const agents = require("../electron/agent.js")(eng);
const createProjects = require("../electron/projects.js");

// The stand-in answers "re: <last message>", or what `script` says: a list of deltas. It waits at `gate`.
const asked = [];
let script = null, gate = Promise.resolve(), open = 0, most = 0;
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  if (!req.url.startsWith("/v1/chat")) return res.end(req.url === "/tokenize" ? '{"tokens":[1]}' : '{"status":"ok"}');
  const { messages } = JSON.parse(raw);
  asked.push(messages);
  most = Math.max(most, ++open);
  res.on("close", () => open--);
  const say = (delta) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  for (const d of script?.(messages) ?? [{ content: "re: " }, { content: messages.at(-1).content }]) { say(d); await gate; }
  res.end("data: [DONE]\n\n");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const loaded = { id: "fake:q4", servedId: "fake", port: server.address().port, ctx: 32768, name: "fake" };
eng.state.loaded = loaded;
after(() => { agents.shutdown(); server.closeAllConnections(); server.close(); eng.pool.stopAll(); rmSync(tmp, { recursive: true, force: true }); });

let n = 0;
const make = (file = join(tmp, `p${++n}.json`)) => Object.assign(createProjects(eng, agents, { file, tools: () => ({ machine: false, desktop: false, web: false }) }), { file });
const get = (ps, tid) => ps.list().projects.flatMap((p) => p.threads).find((t) => t.id === tid);
async function until(fn, what) {
  for (let i = 0; i < 400; i++) { if (fn()) return; await sleep(10); }
  assert.fail(`timed out waiting for ${what}`);
}
const settled = (ps, tid) => until(() => !["waiting", "working"].includes(get(ps, tid).state), "the thread to end");
function hold() { let go; gate = new Promise((r) => { go = r; }); return () => { go(); gate = Promise.resolve(); }; }

test("every message is a thread, threads take turns in order, and the project's instructions go along", async () => {
  const ps = make();
  const p = ps.save(null, { name: "Boat", about: "We build a boat.", folder: null });
  asked.length = 0; most = 0;
  const go = hold();
  const [a, b, c] = ["one", "two", "three"].map((t) => ps.post(p, t));
  await until(() => get(ps, a.id).messages.at(-1).text === "re: ", "the first words, while the model still writes");
  assert.deepEqual([a, b, c].map((t) => get(ps, t.id).state), ["working", "waiting", "waiting"]);
  go();
  await settled(ps, c.id);
  assert.deepEqual(asked.map((m) => m.at(-1).content), ["one", "two", "three"]);
  assert.match(asked[0][0].content, /We build a boat\./);
  assert.equal(most, 1, "never two at once");
  const t = get(ps, b.id);
  assert.deepEqual([t.state, t.seen, t.messages.at(-1).text], ["answered", false, "re: two"]);
});

test("a reply goes on in its own thread, and a mark on the answer is told with it", async () => {
  const ps = make();
  const p = ps.save(null, { name: "P", about: "", folder: null });
  const t = ps.post(p, "one");
  await settled(ps, t.id);
  ps.done(p, t.id, true);
  const answer = get(ps, t.id).messages[1].id;
  ps.mark(p, t.id, answer, "not right");
  ps.mark(p, t.id, answer, "come back to this");
  ps.mark(p, t.id, answer, "good"); ps.mark(p, t.id, answer, "good"); // on and off again
  assert.throws(() => ps.mark(p, t.id, answer, "<b>"), /unknown mark/);
  ps.reply(p, t.id, "again");
  assert.equal(get(ps, t.id).done, false, "a reply opens a finished thread");
  await settled(ps, t.id);
  assert.deepEqual(asked.at(-1).slice(1), [
    { role: "user", content: "one" }, { role: "assistant", content: "re: one" },
    { role: "user", content: "[I marked your last answer: not right]\n\nagain" }]);
});

test("what is added while the model writes is answered next, after the thread in line before it", async () => {
  const ps = make();
  const p = ps.save(null, { name: "P", about: "", folder: null });
  const go = hold();
  const a = ps.post(p, "one"), b = ps.post(p, "two");
  await until(() => get(ps, a.id).state === "working", "the first turn");
  ps.reply(p, a.id, "and this"); ps.reply(p, a.id, "and that");
  go();
  await until(() => get(ps, a.id).state === "answered", "both turns");
  assert.deepEqual(asked.slice(-3).map((m) => m.at(-1).content), ["one", "two", "and this\n\nand that"]);
  assert.equal(get(ps, b.id).state, "answered");
  assert.deepEqual(get(ps, a.id).messages.map((m) => m.role), ["user", "model", "user", "user", "model"]);
});

test("what was added during an answer that fails is still answered", async () => {
  const ps = make();
  const p = ps.save(null, { name: "P", about: "", folder: null });
  const go = hold();
  script = () => [{ content: " " }]; // no answer at all
  try {
    const t = ps.post(p, "one");
    await until(() => get(ps, t.id).messages.length === 2, "the first turn");
    await until(() => open > 0, "the request");
    ps.reply(p, t.id, "two");
    script = null;
    go();
    await settled(ps, t.id);
    assert.equal(get(ps, t.id).state, "answered");
    assert.equal(asked.at(-1).at(-1).content, "one\n\ntwo");
    assert.equal(get(ps, t.id).messages[1].note, "the model gave no answer", "the failed one says why");
    script = () => [{ content: " " }];
    const alone = ps.post(p, "three");
    await settled(ps, alone.id);
    assert.deepEqual([get(ps, alone.id).state, get(ps, alone.id).note], ["failed", "the model gave no answer"]);
  } finally { script = null; go(); }
});

test("a stopped thread gives up its turn and can be run again; an earlier answer stays", async () => {
  const ps = make();
  const p = ps.save(null, { name: "P", about: "", folder: null });
  const first = ps.post(p, "one");
  await settled(ps, first.id);
  const go = hold();
  const other = ps.post(p, "busy");
  ps.reply(p, first.id, "two");
  ps.stop(p, first.id); // before its turn
  await until(() => get(ps, other.id).messages.length === 2, "the other's turn");
  assert.throws(() => ps.done(p, other.id, true), /stop the thread first/);
  ps.stop(p, other.id); // in the middle
  await settled(ps, other.id);
  go();
  assert.deepEqual([first, other].map((t) => get(ps, t.id).state), ["stopped", "stopped"]);
  ps.again(p, first.id);
  ps.again(p, other.id);
  await settled(ps, other.id);
  assert.deepEqual(get(ps, first.id).messages.map((m) => m.text), ["one", "re: one", "two", "re: two"]);
  assert.deepEqual(get(ps, other.id).messages.map((m) => m.text), ["busy", "re: busy"]);
});

test("without a model the threads wait and say so, and start when one is loaded", async () => {
  const ps = make();
  const p = ps.save(null, { name: "P", about: "", folder: null });
  eng.state.loaded = null;
  const t = ps.post(p, "one");
  await until(() => ps.list().hold, "the reason");
  assert.match(ps.list().hold, /No model is loaded/);
  assert.equal(get(ps, t.id).state, "waiting");
  eng.state.loaded = loaded;
  eng.bus.emit("model:loaded", loaded);
  await settled(ps, t.id);
  assert.equal(get(ps, t.id).state, "answered");
  assert.equal(ps.list().hold, null);
});

test("projects are there after a restart, nothing starts by itself, and a broken file is kept", async () => {
  const ps = make();
  const p = ps.save(null, { name: "P", about: "x", folder: null });
  const go = hold();
  const a = ps.post(p, "one"), b = ps.post(p, "two");
  await until(() => get(ps, a.id).state === "working", "the first turn");
  const during = make((writeFileSync(join(tmp, "copy.json"), readFileSync(ps.file)), join(tmp, "copy.json"))); // as after a crash
  assert.deepEqual([a, b].map((t) => get(during, t.id).state), ["stopped", "stopped"]);
  ps.shutdown();
  go();
  await settled(ps, a.id);
  const count = asked.length;
  const next = make(ps.file);
  await sleep(50);
  assert.equal(asked.length, count);
  assert.deepEqual(next.list().projects.map((x) => [x.name, x.about, x.threads.length]), [["P", "x", 2]]);
  assert.match(get(next, b.id).note, /closed/);
  const broken = join(tmp, "broken.json");
  writeFileSync(broken, "{half");
  make(broken).save(null, { name: "New", about: "", folder: null });
  assert.equal(readFileSync(join(tmp, readdirSync(tmp).find((f) => f.startsWith("broken.json.broken"))), "utf8"), "{half");
});

test("a removed project stops its thread and stays gone", async () => {
  const ps = make();
  const p = ps.save(null, { name: "P", about: "", folder: null });
  const q = ps.save(null, { name: "Q", about: "", folder: null });
  const go = hold();
  const a = ps.post(p, "one"), b = ps.post(q, "two");
  await until(() => get(ps, a.id).messages.length === 2, "the first turn");
  ps.remove(p);
  await until(() => get(ps, b.id).state === "working", "the next thread's turn");
  go();
  await settled(ps, b.id);
  assert.deepEqual(JSON.parse(readFileSync(ps.file, "utf8")).projects.map((x) => x.name), ["Q"]);
});

test("in a folder the thread is the agent: it asks, the answer goes through, and the next turn knows what was said", async () => {
  const folder = join(tmp, "work");
  mkdirSync(folder);
  const ps = make();
  const p = ps.save(null, { name: "P", about: "Write short files.", folder });
  const write = (name) => [{ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: name, content: "hi" }) } }] }];
  script = (m) => (m.at(-1).role === "tool" ? [{ content: "Made it." }] : write(/second/.test(m.at(-1).content) ? "b.txt" : "a.txt"));
  try {
    const t = ps.post(p, "make a file");
    await until(() => get(ps, t.id).asks, "the question");
    agents.shutdown({ threads: false }); // the window is closed on a Mac: the thread goes on
    assert.ok(get(ps, t.id).asks);
    assert.equal(existsSync(join(folder, "a.txt")), false, "nothing is written before the yes");
    assert.equal(agents.list().length, 0, "a thread's session is not one of the agent screen");
    const ask = get(ps, t.id).messages.at(-1).items.find((i) => i.approval).approval;
    ps.answer(p, t.id, ask.id, { action: "allow", session: true });
    await settled(ps, t.id);
    let now = get(ps, t.id);
    assert.deepEqual([now.state, now.asks, now.messages.at(-1).text, now.note], ["answered", false, "Made it.", null]);
    assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), "hi");
    assert.ok(now.messages.at(-1).items.some((i) => i.kind === "tool" && i.name === "write_file"));
    ps.reply(p, t.id, "a second one");
    await settled(ps, t.id); // allowed for the thread, so it does not ask again
    assert.equal(readFileSync(join(folder, "b.txt"), "utf8"), "hi");
    const sent = asked.at(-1).slice(1);
    assert.deepEqual(sent.slice(0, 3).map((m) => [m.role, m.content]), [["user", "make a file"], ["assistant", "Made it."], ["user", "About this project, from the user:\nWrite short files.\n\na second one"]]);
    // Another thread has to ask for itself, and a no does not end the line.
    const other = ps.post(p, "make a file");
    await until(() => get(ps, other.id).asks, "the other thread's question");
    ps.stop(p, other.id);
    await settled(ps, other.id);
    assert.equal(get(ps, other.id).state, "stopped");
  } finally { script = null; }
});
