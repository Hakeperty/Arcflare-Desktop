// Main-process logic that needs no Electron window: the job system, chat
// streaming and its stop, terminal launching, and the ComfyUI connector.
// The engine runs against a throwaway ARCFLARE_HOME and a fake llama-server.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const tmp = mkdtempSync(join(tmpdir(), "arcflare-test-"));
process.env.ARCFLARE_HOME = join(tmp, "home");
const require = createRequire(import.meta.url);
const eng = require("../electron/engine.js");
const image = require("../electron/image.js");

const servers = [];
function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    servers.push(s);
    s.listen(0, "127.0.0.1", () => resolve(s.address().port));
  });
}
after(() => {
  for (const s of servers) { s.closeAllConnections?.(); s.close(); }
  eng.pool.stopAll();
  rmSync(tmp, { recursive: true, force: true });
});

const jobState = (id) => eng.jobs().find((j) => j.id === id);
async function until(fn, what) {
  for (let i = 0; i < 200; i++) { if (fn()) return; await sleep(10); }
  assert.fail(`timed out waiting for ${what}`);
}

// ------------------------------------------------------------------ jobs ----

test("a cancelled job stays cancelled when its work then fails", async () => {
  let aborted = false;
  const job = eng.studioJob("image", "test", ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => { aborted = true; reject(new Error("cancelled")); });
  }), 0);
  await sleep(20);
  eng.cancelJob(job.id);
  await until(() => aborted, "the abort");
  await sleep(20);
  const j = jobState(job.id);
  assert.equal(j.state, "cancelled");
  assert.equal(j.error, null);
  assert.ok(j.ended >= j.started, "a finished job records when it ended");
});

test("cancelling a job that already finished leaves it alone", async () => {
  const job = eng.studioJob("image", "test", async () => ({ file: "x.png" }), 0);
  await until(() => jobState(job.id).state === "done", "the job");
  const ended = jobState(job.id).ended;
  eng.cancelJob(job.id);
  assert.equal(jobState(job.id).state, "done");
  assert.equal(jobState(job.id).ended, ended);
});

test("a running job has no end time; a failed one does, with its error", async () => {
  let fail;
  const job = eng.studioJob("image", "test", () => new Promise((_, reject) => { fail = reject; }), 0);
  await until(() => fail, "the job to start");
  assert.equal(jobState(job.id).ended, null);
  fail(new Error("out of memory"));
  await until(() => jobState(job.id).state === "failed", "the failure");
  assert.equal(jobState(job.id).error, "out of memory");
  assert.ok(jobState(job.id).ended);
});

// -------------------------------------------------------------- terminals ----

test("spawnFirst skips programs that don't exist instead of crashing", async () => {
  const ran = await eng.spawnFirst([
    ["arcflare-no-such-terminal-1", ["-e"]],
    ["arcflare-no-such-terminal-2", ["--"]],
    [process.execPath, ["-e", "0"]],
  ], { stdio: "ignore" });
  assert.equal(ran, process.execPath);
});

test("spawnFirst rejects when nothing can be started", async () => {
  await assert.rejects(eng.spawnFirst([["arcflare-no-such-terminal-1", []]], { stdio: "ignore" }), /ENOENT/);
});

// ------------------------------------------------------------------- chat ----

async function fakeLlama({ gate } = {}) {
  const port = await listen(async (req, res) => {
    if (req.url === "/health") {
      if (gate) await gate;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end('{"status":"ok"}');
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    send({ choices: [{ delta: { content: "Hel" } }] });
    await sleep(40);
    send({ choices: [{ delta: { content: "lo" } }] });
    // Left open: the test either stops it or asks for the end.
    if (req.headers["x-finish"] !== "no") { send({ choices: [{ delta: {} }], timings: { predicted_per_second: 12.34, prompt_n: 3, predicted_n: 2 } }); res.end("data: [DONE]\n\n"); }
  });
  eng.state.loaded = { id: "fake:q4", servedId: "fake", port, ctx: 4096, name: "fake" };
  return port;
}

test("chat streams deltas and resolves with the text and speed", async () => {
  await fakeLlama();
  const deltas = [];
  const onDelta = (d) => { if (d.requestId === "t1") deltas.push(d.text); };
  eng.bus.on("chat:delta", onDelta);
  const r = await eng.chat("t1", { messages: [{ role: "user", content: "hi" }] });
  eng.bus.off("chat:delta", onDelta);
  assert.equal(r.text, "Hello");
  assert.deepEqual(deltas, ["Hel", "lo"]);
  assert.equal(r.tokPerSec, 12.3);
});

test("a request can switch thinking off, and others leave it as the model has it", async () => {
  const asked = [];
  const port = await listen(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    if (req.url.endsWith("/chat/completions")) { asked.push(JSON.parse(raw)); return res.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'); }
    res.end('{"status":"ok"}');
  });
  eng.state.loaded = { id: "fake:q4", servedId: "fake", port, ctx: 4096, name: "fake" };
  const messages = [{ role: "user", content: "hi" }];
  await eng.chat("no-think", { messages, think: false });
  await eng.chat("as-is", { messages });
  assert.deepEqual(asked.map((b) => b.chat_template_kwargs), [{ enable_thinking: false }, undefined]);
});

/** A llama-server that counts one token per 2 characters (4 per digit, 2 per character that is not ASCII) and refuses a prompt longer than its context, as the real one does. */
async function strictLlama(ctx, { canCount = true } = {}) {
  const asked = [];
  const tokens = (text) => Math.ceil(text.length / 2 + (text.match(/\d/g) || []).length * 3.5 + (text.match(/[^\x00-\x7f]/g) || []).length * 1.5);
  const port = await listen(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    if (req.url === "/health") return res.end('{"status":"ok"}');
    const body = JSON.parse(raw);
    if (req.url === "/tokenize" && !canCount) return res.end('{"error":"Unexpected endpoint or method. (POST /tokenize)"}');
    if (req.url === "/tokenize") return res.end(JSON.stringify({ tokens: Array(tokens(body.content)).fill(1) }));
    asked.push(body.messages);
    const n = body.messages.reduce((a, m) => a + tokens(m.content) + 5, 0);
    if (n > ctx) {
      res.writeHead(400);
      return res.end(JSON.stringify({ error: { code: 400, message: `request (${n} tokens) exceeds the available context size (${ctx} tokens), try increasing it`, type: "exceed_context_size_error", n_prompt_tokens: n, n_ctx: ctx } }));
    }
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`);
    if (body.stream_options?.include_usage) res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: n, completion_tokens: 1 }, timings: { prompt_n: 3, predicted_n: 1 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  eng.state.loaded = { id: "fake:q4", servedId: "fake", port, ctx, name: "fake" };
  return asked;
}
const talk = (turns, size) => Array.from({ length: turns }, (_, i) => [
  { role: "user", content: `q${i} `.padEnd(size, "x") }, { role: "assistant", content: `a${i} `.padEnd(size, "y") }]).flat();

test("a chat longer than the model's context keeps answering: the oldest turns stay behind, the rest is sent", async () => {
  const asked = await strictLlama(8192);
  const system = { role: "system", content: "Be brief." };
  const last = { role: "user", content: "and now?" };
  const history = talk(40, 1000); // about 40,000 tokens
  const r = await eng.chat("long", { messages: [system, ...history, last] });
  assert.equal(r.text, "ok");
  const sent = asked.at(-1);
  assert.deepEqual(sent[0], system);
  assert.deepEqual(sent.slice(1), [...history, last].slice(-(sent.length - 1)), "what is sent is the newest part, unchanged");
  assert.equal(sent[1].role, "user", "whole turns are left out, so the first message is a question");
  assert.equal(r.use.ctx, 8192);
  assert.equal(r.use.model, "fake:q4", "the page shows the figures only while this model is loaded");
  assert.equal(r.use.dropped, history.length + 2 - sent.length);
  assert.ok(r.use.tokens <= 4097, `no room left for a reply: ${r.use.tokens} of 8192`);
  assert.ok(r.use.tokens > 2048, `more was left out than needed: ${r.use.tokens}`);
  // The next message starts from the same turn, so the server can reuse what it has already read.
  await eng.chat("long2", { messages: [system, ...history, last, { role: "assistant", content: "ok" }, last] });
  assert.equal(asked.at(-1)[1].content, sent[1].content);
});

test("a chat that fits is sent whole, and one without a system prompt can drop its first message", async () => {
  const asked = await strictLlama(8192);
  const short = [...talk(2, 100), { role: "user", content: "hi" }];
  const r = await eng.chat("short", { messages: short });
  assert.deepEqual(asked.at(-1), short);
  assert.equal(r.use.dropped, 0);
  await eng.chat("nosys", { messages: [...talk(40, 1000), { role: "user", content: "hi" }] });
  assert.equal(asked.at(-1)[0].role, "user");
  assert.ok(!asked.at(-1)[0].content.startsWith("q0 "));
});

test("a chat whose newest messages are the densest still fits after the older ones are left out", async () => {
  const asked = await strictLlama(8192);
  // The stand-in reads a digit as 4 tokens: the newest turns cost 8 times what the older ones do.
  const messages = [...talk(30, 1000), ...talk(6, 1000).map((m) => ({ ...m, content: "7".repeat(1000) })), { role: "user", content: "hi" }];
  const r = await eng.chat("dense", { messages });
  assert.equal(r.text, "ok");
  assert.ok(asked.at(-1).length >= 2);
  assert.deepEqual(asked.at(-1).map((m) => m.role), ["user", "assistant", "user"], "the last turn is shortened, not lost");
  assert.equal(asked.at(-1).at(-1).content, "hi", "the new message is never shortened");
  // An answer whose question is not there is left out, not shortened.
  await eng.chat("answer-first", { messages: [{ role: "assistant", content: "7".repeat(5000) }, { role: "user", content: "hi" }] });
  assert.deepEqual(asked.at(-1), [{ role: "user", content: "hi" }]);
});

test("a long chat in Chinese or emoji fits too, also when the server cannot count tokens", async () => {
  for (const canCount of [true, false]) {
    for (const text of ["\u4f60\u597d", "\u{1f600}"]) {
      const asked = await strictLlama(8192, { canCount });
      // 5,000 characters: fewer than the context has tokens, and still about 10,000 tokens.
      const messages = [...Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: text.repeat(250) })), { role: "user", content: text }];
      const r = await eng.chat("cjk", { messages });
      assert.equal(r.text, "ok");
      assert.ok(r.use.dropped > 0 && asked.at(-1).length >= 3, `${asked.at(-1).length} of ${messages.length} messages sent`);
    }
  }
});

test("one message too long for the context says so in plain words", async () => {
  await strictLlama(4096);
  await assert.rejects(eng.chat("huge", { messages: [{ role: "user", content: "x".repeat(20000) }] }),
    /10,?005 tokens.*4,?096.*[Ss]horten/);
});

test("stop pressed while the model is still being checked or reloaded stops the chat", async () => {
  let open;
  const gate = new Promise((r) => { open = r; });
  await fakeLlama({ gate });
  const p = eng.chat("t2", { messages: [{ role: "user", content: "hi" }] });
  await sleep(30);          // chat is waiting on the model check
  eng.stopChat("t2");
  open();
  await assert.rejects(p, /stopped/);
});

test("a chat that fails before its request is sent leaves nothing registered", async () => {
  await fakeLlama();
  // The model check passes; the request body then fails to build (a BigInt cannot be sent as JSON).
  await assert.rejects(eng.chat("t3", { messages: [{ role: "user", content: 1n }] }));
  assert.equal(eng.chats.has("t3"), false);
});

test("a chat without any message is refused in plain words", async () => {
  const asked = await strictLlama(4096);
  await assert.rejects(eng.chat("empty", { messages: [] }), /no message to answer/);
  assert.equal(asked.length, 0);
});

test("three model loads in a row run one at a time", async () => {
  const models = require("arcflare/lib/models");
  const serve = require("arcflare/lib/serve");
  const real = { discover: models.discover, resolve: models.resolve, load: serve.loadModel, save: serve.saveConfig };
  let running = 0, most = 0;
  models.discover = () => [];
  models.resolve = (_, id) => ({ id, meta: {} });
  serve.saveConfig = () => {};
  serve.loadModel = async () => {
    most = Math.max(most, ++running);
    await sleep(20);
    running--;
    return { servedId: "x", port: 1, ctx: 4096 };
  };
  try {
    const loaded = await Promise.all(["a:q4", "b:q4", "c:q4"].map((id) => eng.loadModel(id)));
    assert.equal(most, 1);
    assert.deepEqual(loaded.map((l) => l.id), ["a:q4", "b:q4", "c:q4"]);
    assert.equal(eng.state.loading, null);
  } finally {
    models.discover = real.discover; models.resolve = real.resolve; serve.loadModel = real.load; serve.saveConfig = real.save;
    eng.state.loaded = null;
  }
});

test("a harness opened on Windows gets every path quoted and escaped for cmd.exe", () => {
  assert.equal(eng.winStartLine(["C:\\Users\\A&B\\ArcFlare.exe", "C:\\Program Files\\bin\\arcflare.js", "use", "claude"]),
    '/d /c start "ArcFlare" ^"C:\\Users\\A^&B\\ArcFlare.exe^" ^"C:\\Program^ Files\\bin\\arcflare.js^" ^"use^" ^"claude^"');
  assert.throws(() => eng.winStartLine(["C:\\Users\\100%\\ArcFlare.exe"]), /cannot pass a "%"/);
});

// ---------------------------------------------------------------- comfyui ----

test("a ComfyUI workflow takes a multi-line prompt with quotes", async () => {
  let queued = null;
  const port = await listen((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      if (req.url === "/prompt") { queued = JSON.parse(Buffer.concat(chunks).toString()); res.end('{"prompt_id":"p1"}'); }
      else if (req.url.startsWith("/history/")) res.end(JSON.stringify({ p1: { outputs: { 9: { images: [{ filename: "a.png" }] } } } }));
      else res.end("PNG");
    });
  });
  const wf = join(tmp, "wf.json");
  writeFileSync(wf, JSON.stringify({ 6: { inputs: { text: "{{prompt}}" } }, 7: { inputs: { text: "{{negative}}" } }, 3: { inputs: { seed: "{{seed}}" } } }));
  const out = join(tmp, "out.png");
  const prompt = 'a chest,\nbrass "corners"\twith a C:\\path';
  const r = await image.comfyRun(`http://127.0.0.1:${port}`, wf, { prompt, negative: "", seed: 7 }, out);
  assert.equal(r.file, out);
  assert.equal(queued.prompt[6].inputs.text, prompt);
  assert.equal(queued.prompt[3].inputs.seed, "7");
  assert.equal(readFileSync(out, "utf8"), "PNG");
});

test("a failed CLI job reports the CLI's own reason, not just an exit code", () => {
  assert.equal(eng.failureReason(["  finding the latest llama.cpp build", "  ✗ api.github.com answered 403", "  You can also install it yourself"]), "api.github.com answered 403");
  assert.equal(eng.failureReason(["downloading 40%", "done"]), null);
  assert.equal(eng.failureReason([]), null);
});

// ----------------------------------------------------------------- remote ----

test("a phone turn that fails outside the chat does not block the turns after it", async () => {
  const { EventEmitter } = await import("node:events");
  const bus = new EventEmitter();
  let first = true;
  bus.on("rc:turn", () => { if (first) { first = false; throw new Error("window gone"); } });
  const fake = { bus, state: { loaded: null }, chat: async () => ({ text: "ok", tokPerSec: null }), stopChat() {} };
  const remote = require("../electron/remote.js")(fake);
  const err = console.error; console.error = () => {};
  try {
    remote.say("one");
    remote.say("two");
    await until(() => remote.status().history.some((h) => h.role === "assistant" && h.content === "ok"), "the second turn");
  } finally { console.error = err; }
});

test("with the ArcProof compiler here a chat gets its guide, and an edit of a 3D model does not", async () => {
  const dir = join(process.env.ARCFLARE_HOME, "arcproof");
  const asked = await strictLlama(32768);
  const ask = async () => { await eng.chat("ap", { messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }] }); return asked.at(-1); };
  assert.equal((await ask())[0].content, "Be brief.", "without the compiler nothing is added");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", process.platform === "win32" ? "arcproof.exe" : "arcproof"), "x");
  writeFileSync(join(dir, "guide.md"), "GUIDE: every loop has invariants.");
  try {
    const sent = await ask();
    assert.match(sent[0].content, /^Be brief\.\n\n## ArcProof[\s\S]*GUIDE/);
    assert.equal(sent.length, 2);
    await eng.planEdit({ instruction: "make it taller", selection: {}, ops: ["scale"] });
    assert.doesNotMatch(asked.at(-1)[0].content, /ArcProof/);
    // A request for another language gets the rule without the guide.
    await eng.chat("py", { messages: [{ role: "user", content: "Write a Python script that renames files" }] });
    assert.match(asked.at(-1)[0].content, /not for this request/);
    assert.doesNotMatch(asked.at(-1)[0].content, /GUIDE/);
    await eng.chat("bare", { messages: [{ role: "user", content: "hi" }] });
    assert.equal(asked.at(-1)[1].content, "hi", "a chat without a system prompt keeps its question");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the phone chat uses the model's whole context, not a fixed 40 messages", async () => {
  const asked = await strictLlama(65536);
  const remote = require("../electron/remote.js")(eng);
  for (let i = 0; i < 25; i++) remote.say(`message ${i}`);
  await until(() => asked.length === 25 && !remote.status().busy, "25 turns");
  const sent = asked.at(-1);
  assert.equal(sent[0].role, "system");
  assert.equal(sent[1].content, "message 0", "everything fits, so everything is sent");
  assert.equal(remote.status().history.length, 50);
  await strictLlama(4096); // a smaller model is loaded: the same conversation still gets an answer
  remote.say("x".repeat(3000));
  remote.say("still there?");
  await until(() => remote.status().history.length === 54 && !remote.status().busy, "the last two turns");
  assert.equal(remote.status().history.at(-1).content, "ok");
  const { use } = remote.status().history.at(-1); // what the line under the chat shows
  assert.equal(use.ctx, 4096);
  assert.ok(use.tokens > 0 && use.dropped > 0, JSON.stringify(use));
});

async function fakeRelay() {
  const seen = { open: 0, close: 0 };
  let release;
  const gate = new Promise((r) => { release = r; });
  const port = await listen((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", async () => {
      if (req.method === "GET") return setTimeout(() => res.end('{"events":[]}'), 50);
      const type = JSON.parse(body).type;
      if (type in seen) seen[type]++;
      if (type === "open") await gate;
      res.end("{}");
    });
  });
  return { url: `http://127.0.0.1:${port}`, seen, release };
}

test("pressing start twice opens one relay session, and stop closes it", async () => {
  const relay = await fakeRelay();
  process.env.ARCFLARE_RELAY = relay.url;
  const { EventEmitter } = await import("node:events");
  const remote = require("../electron/remote.js")({ bus: new EventEmitter(), state: { loaded: null }, stopChat() {} });
  try {
    const a = remote.start(), b = remote.start();
    await until(() => relay.seen.open > 0, "the open");
    relay.release();
    await Promise.all([a, b]);
    assert.equal(relay.seen.open, 1);
    await remote.stop();
    assert.equal(relay.seen.close, 1);
    assert.equal(remote.status().on, false);
  } finally { delete process.env.ARCFLARE_RELAY; }
});

test("stop pressed while the relay is still answering start leaves phone control off", async () => {
  const relay = await fakeRelay();
  process.env.ARCFLARE_RELAY = relay.url;
  const { EventEmitter } = await import("node:events");
  const remote = require("../electron/remote.js")({ bus: new EventEmitter(), state: { loaded: null }, stopChat() {} });
  try {
    const a = remote.start();
    await until(() => relay.seen.open > 0, "the open");
    await remote.stop();
    relay.release();
    await a;
    assert.equal(remote.status().on, false);
    assert.equal(relay.seen.close, 1);
  } finally { delete process.env.ARCFLARE_RELAY; }
});

test("start, stop, then start again before the relay answers leaves phone control on", async () => {
  const relay = await fakeRelay();
  process.env.ARCFLARE_RELAY = relay.url;
  const { EventEmitter } = await import("node:events");
  const remote = require("../electron/remote.js")({ bus: new EventEmitter(), state: { loaded: null }, stopChat() {} });
  try {
    const a = remote.start();
    await until(() => relay.seen.open > 0, "the first open");
    await remote.stop();
    const b = remote.start();
    await until(() => relay.seen.open > 1, "the second open");
    relay.release();
    await Promise.all([a, b]);
    assert.equal(remote.status().on, true);
    assert.equal(relay.seen.close, 1);   // only the stale first session
    await remote.stop();
    assert.equal(relay.seen.close, 2);
  } finally { delete process.env.ARCFLARE_RELAY; }
});

// ------------------------------------------------------------------ agent ----

test("MCP servers that finish starting after the agent session closed are stopped", async () => {
  const { EventEmitter } = await import("node:events");
  const { mkdirSync } = await import("node:fs");
  const run = require("arcflare/lib/agent/run");
  const real = run.connectMcp;
  let finish;
  run.connectMcp = () => new Promise((r) => { finish = r; });
  let stopped = 0;
  try {
    const fake = { bus: new EventEmitter(), ensureChatModel: async () => ({ id: "fake:q4", port: 1, servedId: "fake", ctx: 4096 }) };
    const agents = require("../electron/agent.js")(fake);
    const dir = join(tmp, "proj");
    mkdirSync(dir, { recursive: true });
    const s = await agents.open(dir, { machine: false, desktop: false, web: false });
    const p = agents.send(s.sessionId, "hi");
    await until(() => finish, "the MCP servers to start");
    agents.close(s.sessionId);
    finish({ reg: { stopAll: () => { stopped++; }, all: () => [] }, results: [] });
    await assert.rejects(p, /closed/);
    assert.equal(stopped, 1);
  } finally { run.connectMcp = real; }
});

test("an open agent session writes in ArcProof from the next message after it was installed, and keeps the conversation", async () => {
  const asked = await strictLlama(32768);
  const dir = join(process.env.ARCFLARE_HOME, "arcproof"), folder = join(tmp, "proj-arcproof");
  mkdirSync(folder, { recursive: true });
  const agents = require("../electron/agent.js")(eng);
  const s = await agents.open(folder, { machine: false, desktop: false, web: false });
  const say = async (text) => { await agents.send(s.sessionId, text); return asked.at(-1); };
  try {
    assert.doesNotMatch((await say("one"))[0].content, /ArcProof first/);
    mkdirSync(join(dir, "bin"), { recursive: true });
    mkdirSync(join(dir, "skills", "arcproof"), { recursive: true });
    writeFileSync(join(dir, "bin", process.platform === "win32" ? "arcproof.exe" : "arcproof"), "x");
    writeFileSync(join(dir, "guide.md"), "GUIDE");
    writeFileSync(join(dir, "skills", "arcproof", "SKILL.md"), "---\nname: arcproof\ndescription: d\n---\nx\n");
    const sent = await say("two");
    assert.match(sent[0].content, /ArcProof first/);
    assert.deepEqual(sent.slice(1).map((m) => m.content), ["one", "ok", "two"]);
    const before = sent[0].content;
    assert.equal((await say("three"))[0].content, before, "and then it stays as it is");
  } finally { agents.close(s.sessionId); rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------- comfyui (2) ----

test("a ComfyUI workflow that finishes without an image fails instead of waiting forever", async () => {
  const port = await listen((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url === "/prompt") res.end('{"prompt_id":"p2"}');
      else res.end(JSON.stringify({ p2: { status: { status_str: "success", completed: true }, outputs: { 9: { gifs: [{ filename: "a.mp4" }] } } } }));
    });
  });
  const wf = join(tmp, "wf2.json");
  writeFileSync(wf, JSON.stringify({ 6: { inputs: { text: "{{prompt}}" } } }));
  await assert.rejects(image.comfyRun(`http://127.0.0.1:${port}`, wf, { prompt: "x" }, join(tmp, "out2.png")), /without saving an image/);
});

test("cancelling a ComfyUI image stops it in ComfyUI, and never interrupts another prompt", async () => {
  for (const running of ["p3", "p9"]) {
    const calls = [];
    const ac = new AbortController();
    const port = await listen((req, res) => {
      const chunks = [];
      req.on("data", (d) => chunks.push(d));
      req.on("end", () => {
        calls.push(`${req.method} ${req.url} ${Buffer.concat(chunks).toString()}`);
        if (req.url === "/prompt") { res.end('{"prompt_id":"p3"}'); setTimeout(() => ac.abort(), 200); }
        else if (req.method === "GET" && req.url === "/queue") res.end(JSON.stringify({ queue_running: [[0, running, {}, {}, []]], queue_pending: [] }));
        else res.end("{}"); // still running: no history entry yet
      });
    });
    const wf = join(tmp, "wf3.json");
    writeFileSync(wf, JSON.stringify({ 6: { inputs: { text: "{{prompt}}" } } }));
    await assert.rejects(image.comfyRun(`http://127.0.0.1:${port}`, wf, { prompt: "x" }, join(tmp, "out3.png"), { signal: ac.signal }), /cancelled/);
    assert.ok(calls.includes('POST /queue {"delete":["p3"]}'), calls.join(" | "));
    // Interrupt only when our prompt is the one running: an older ComfyUI stops whatever runs.
    assert.strictEqual(calls.some((c) => c.startsWith("POST /interrupt")), running === "p3", calls.join(" | "));
  }
});

// ------------------------------------------------------------- gen setup ----

test("studio setup refuses a model or torch value that would be read as another CLI flag", () => {
  assert.throws(() => eng.genSetup("--torch-from=/bin/sh"), /no studio model/);
  assert.throws(() => eng.genSetup(""), /no studio model/);
  const id = eng.genStatus()[0].id;
  assert.throws(() => eng.genSetup(id, { torch: "--torch-from=/bin/sh" }), /unknown torch build/);
});

// -------------------------------------------------------------- first run ----

test("the first-run screen's GPU lookup does not hold up the main process", async () => {
  const handlers = {};
  require("../electron/setup.js")((ch, fn) => { handlers[ch] = fn; }, null);
  let ticked = false;
  setImmediate(() => { ticked = true; });
  const st = await handlers["setup:state"]();
  // A lookup that ran the GPU tools synchronously would answer before the event loop turned once.
  assert.equal(ticked, true);
  assert.equal(typeof st.gpu.vendor, "string");
  assert.equal(st.build.folder, require("../electron/setup.js").suggestBuild(st.gpu.vendor).folder);
});

test("the first-run screen names the release file that exists for each machine", () => {
  const { suggestBuild } = require("../electron/setup.js");
  assert.match(suggestBuild("apple", "darwin", "arm64").file, /macos-arm64\.tar\.gz$/);
  assert.match(suggestBuild("apple", "darwin", "x64").why, /Intel Mac/);
  assert.doesNotMatch(suggestBuild("apple", "darwin", "x64").file, /arm64/);
  assert.match(suggestBuild("nvidia", "linux", "x64").file, /ubuntu-cuda-12\.8 or 13\.5-x64\.tar\.gz.*cudart/);
  assert.equal(suggestBuild("nvidia", "linux", "arm64").backend, "cuda");
  assert.match(suggestBuild("amd", "win32", "arm64").file, /win-vulkan-arm64\.zip$/);
  assert.match(suggestBuild("amd", "linux", "x64").file, /ubuntu-vulkan-x64\.tar\.gz$/);
});

// ----------------------------------------------------------------- files ----

test("an exported file is binary, named plainly and written inside the folder", () => {
  const { safeName, writeExport } = require("../electron/files.js");
  assert.equal(safeName(".."), "export.bin");
  assert.equal(safeName("."), "export.bin");
  assert.equal(safeName("../../x y.glb"), "x_y.glb");
  const dir = join(tmp, "exports");
  mkdirSync(dir);
  const out = writeExport(dir, "m.glb", new Uint8Array([1, 2, 3]).buffer);
  assert.equal(out, join(dir, "m.glb"));
  assert.deepEqual([...readFileSync(out)], [1, 2, 3]);
  // A view is written at its own offset, not the whole backing buffer.
  assert.deepEqual([...readFileSync(writeExport(dir, "v.glb", new Uint8Array([9, 8, 7, 6]).subarray(1, 3)))], [8, 7]);
  assert.throws(() => writeExport(dir, "t.glb", "text"), /binary/);
  assert.throws(() => writeExport(dir, "o.glb", { length: 3 }), /binary/);
  assert.throws(() => writeExport(dir, "n.glb", undefined), /binary/);
});

test("only a .glb mesh can be written from the page, so no program can be planted", () => {
  const { writeExport } = require("../electron/files.js");
  const dir = join(tmp, "exports2");
  mkdirSync(dir);
  for (const name of ["llama-server.exe", "run.bat", "x.glb.exe", "..", "noext"]) {
    assert.throws(() => writeExport(dir, name, new Uint8Array([1]).buffer), /only \.glb/, name);
  }
  assert.equal(writeExport(dir, "Edited.GLB", new Uint8Array([1]).buffer), join(dir, "Edited.GLB"));
});

// ---------------------------------------------------------------- remote ----

test("turning phone control off drops the phone messages still waiting for the model", async () => {
  const { EventEmitter } = await import("node:events");
  const rc = require("arcflare/lib/rc");
  const RealSession = rc.RemoteSession;
  const inbox = [];
  let wake = null;
  rc.RemoteSession = class {
    constructor() { this.active = false; this.connected = false; this.clients = 0; }
    async open() { this.active = true; this.connected = true; }
    async close() { this.active = false; if (wake) wake({ text: "" }); }
    emit() {}
    nextMessage() { return inbox.length ? Promise.resolve(inbox.shift()) : new Promise((r) => { wake = r; }); }
    consumed() {}
  };
  after(() => { rc.RemoteSession = RealSession; });
  const asked = [];
  let release = null;
  const fake = {
    bus: new EventEmitter(),
    state: { loaded: null },
    chat: (_id, { messages }) => { asked.push(messages[messages.length - 1].content); return new Promise((r) => { release = r; }); },
    stopChat: () => release && release({ text: "stopped" }),
  };
  const remote = require("../electron/remote.js")(fake);
  await remote.start();
  inbox.push({ text: "one" }, { text: "two" }, { text: "three" });
  wake({ text: "zero" });
  await until(() => asked.length === 1, "the first phone message to reach the model");
  await remote.stop();
  await sleep(50);
  assert.deepEqual(asked, ["zero"], "messages queued before Stop must not run");
});

test("finished jobs are not kept forever, running ones always are", async () => {
  const running = eng.studioJob("image", "keeps running", ({ signal }) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(new Error("x")))), 0);
  for (let i = 0; i < 150; i++) eng.studioJob("image", "quick", async () => ({}), 0);
  await until(() => eng.jobs().filter((j) => j.state === "done").length >= 100, "the quick jobs");
  await sleep(50);
  eng.studioJob("image", "one more", async () => ({}), 0);
  assert.ok(eng.jobs().length <= 102, `kept ${eng.jobs().length} jobs`);
  assert.ok(jobState(running.id), "a running job is never dropped");
  eng.cancelJob(running.id);
});

test("a settings patch with a profile or GPU choice the app does not have is refused", () => {
  const { applyPatch } = require("../electron/settings.js");
  const profiles = { lean: {}, balanced: {}, max: {} };
  assert.deepEqual(applyPatch({}, { memoryProfile: "max", studioVram: "keep", web: false, bogus: 1 }, profiles), { memoryProfile: "max", studioVram: "keep", web: false });
  assert.throws(() => applyPatch({}, { memoryProfile: "huge" }, profiles), /memoryProfile must be one of/);
  assert.throws(() => applyPatch({}, { studioVram: "always" }, profiles), /studioVram must be one of/);
  assert.deepEqual(applyPatch({ memoryProfile: "odd" }, { memoryProfile: "odd" }, profiles), { memoryProfile: "odd" });
  assert.throws(() => applyPatch({}, "text", profiles), /must be an object/);
  assert.throws(() => applyPatch({}, ["a"], profiles), /must be an object/);
});

// ------------------------------------------------------------------ video ----
test("video refuses a model that is not a video model before starting a job", () => {
  assert.throws(() => eng.video({ model: "--bogus", prompt: "x" }), /no video model/);
  const notVideo = eng.genStatus().find((m) => m.kind !== "video").id;
  assert.throws(() => eng.video({ model: notVideo, prompt: "x" }), /no video model/);
});

// gen image arrived in the engine with CLI 1.6.0.
const flux = eng.genStatus().find((m) => m.kind === "image");
test("the engine's image model is offered with its sign-in note, and no other model makes pictures", { skip: !flux && "this engine has no gen image yet" }, () => {
  assert.match(flux.gated, /sign in to Hugging Face/);
  assert.equal(flux.hf, "black-forest-labs/FLUX.1-schnell");
  for (const model of ["--bogus", eng.genStatus().find((m) => m.kind === "video").id]) {
    assert.throws(() => eng.picture({ model, prompt: "x" }), /no image model/);
  }
});

// gen video arrived in the engine with ArcFlare-Code fb49091; CI checks out the engine's default branch.
const engineHasVideo = eng.genStatus().some((m) => m.kind === "video");
test("genStatus lists the video models with their licence line", { skip: !engineHasVideo && "this engine has no gen video yet" }, () => {
  const cog = eng.genStatus().find((m) => m.id === "cogvideox-5b");
  assert.equal(cog.kind, "video");
  assert.match(cog.licenseWarning, /registration/);
});

test("two studio jobs started in the same second get different output files", () => {
  const { stampPath } = require("../electron/files.js");
  const now = new Date("2026-12-16T10:00:00.500Z");
  const a = stampPath(tmp, "video", "mp4", now);
  const b = stampPath(tmp, "video", "mp4", now);
  assert.notEqual(a, b);
  assert.match(a, /video-2026-12-16T10-00-00\.mp4$/);
  assert.match(b, /video-2026-12-16T10-00-00-2\.mp4$/);
  writeFileSync(join(tmp, "image-2026-12-16T10-00-00.png"), "x"); // already on disk from an earlier run
  assert.match(stampPath(tmp, "image", "png", now), /-2\.png$/);
});

test("an image seed too large to be exact is refused before it reaches the engine", () => {
  assert.doesNotThrow(() => image.checkSeed(undefined));
  assert.doesNotThrow(() => image.checkSeed(0));
  assert.doesNotThrow(() => image.checkSeed(123456789));
  // Number("99999999999999999999") is 1e+20, which sd.cpp cannot read as a seed.
  for (const bad of [Number("99999999999999999999"), -1, 1.5, NaN, "7"]) assert.throws(() => image.checkSeed(bad), /seed/);
});

test("a second set-up of the same model joins the running one instead of starting another", async () => {
  const a = eng.genSetup("triposr");
  const b = eng.genSetup("triposr");
  assert.equal(b.id, a.id);
  assert.equal(eng.jobs().filter((j) => j.kind === "setup").length, 1);
  eng.cancelJob(a.id);
  await until(() => jobState(a.id).state === "cancelled", "the set-up to stop");
  const c = eng.genSetup("triposr"); // a finished set-up does not block a new one
  assert.notEqual(c.id, a.id);
  eng.cancelJob(c.id);
});

test("the same download started twice joins the running one, and the hub shares the Studio's set-up check", async () => {
  process.env.ARCFLARE_HUB = "http://127.0.0.1:1"; // offline: the catalogue bundled with the engine
  try {
    const a = await eng.hubInstall("gemma3-270m");
    const b = await eng.hubInstall("gemma3-270m");
    const studio = eng.genSetup("triposr");
    const hub = await eng.hubInstall("triposr");
    for (const j of [a, b, studio, hub]) eng.cancelJob(j.id);
    assert.equal(b.id, a.id);
    assert.equal(hub.id, studio.id);
    assert.notEqual((await eng.hubInstall("gemma3-270m")).id, a.id, "a stopped download can be started again");
  } finally {
    delete process.env.ARCFLARE_HUB;
    for (const j of eng.jobs()) eng.cancelJob(j.id);
  }
});

test("cancelling a CLI job also stops the programs it started, such as pip", { skip: process.platform === "win32" && "taskkill is checked by hand on Windows" }, async () => {
  // Loaded into the job's arcflare process: it starts a child, as the CLI does with pip, notes its pid and stays up.
  const pidFile = join(tmp, "grandchild.pid");
  const preload = join(tmp, "start-grandchild.cjs");
  // The child must not inherit the preload, or every child would start another.
  writeFileSync(preload, `delete process.env.NODE_OPTIONS; const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); process.exit = () => {}; setTimeout(() => {}, 60000);`);
  const before = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require ${preload}`;
  let job;
  try { job = eng.cliJob("setup", "stand-in set-up", ["--version"], {}); } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = before;
  }
  let grandchild = 0;
  // Starting node with the preload can take seconds on a busy machine, longer than until() waits.
  for (let i = 0; i < 300 && !grandchild; i++) { try { grandchild = Number(readFileSync(pidFile, "utf8")); } catch { await sleep(50); } }
  assert.ok(grandchild > 0, "the job's process did not start its child within 15 s");
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  assert.ok(alive(grandchild));
  eng.cancelJob(job.id);
  await until(() => !alive(grandchild), "the grandchild to stop");
});
