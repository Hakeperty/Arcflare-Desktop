// Running a flow: stop must be able to end a rewrite node's chat request, so
// the node reports its chat id while it runs. Its text is never a program.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runGraph, type NodeState } from "../../src/flow/runner";
import { TEMPLATES, type Graph } from "../../src/flow/graph";

test("a running rewrite node exposes its chat id, and stopping that chat fails the node", async () => {
  let sent: { code?: boolean } | undefined;
  const pending = new Map<string, (r: { ok: boolean; error?: string; value?: unknown }) => void>();
  (globalThis as any).window = {
    arc: {
      platform: "linux",
      on: () => () => {},
      invoke: (channel: string, id: string, payload?: { code?: boolean }) => {
        if (channel === "chat:send") { sent = payload; return new Promise((resolve) => pending.set(id, resolve)); }
        if (channel === "chat:stop") { pending.get(id)?.({ ok: false, error: "stopped" }); return Promise.resolve({ ok: true }); }
        throw new Error(`unexpected ${channel}`);
      },
    },
  };
  const g: Graph = {
    nodes: [
      { id: "p", kind: "prompt", x: 0, y: 0, data: { text: "a cat" } },
      { id: "r", kind: "rewrite", x: 0, y: 0, data: {} },
    ],
    edges: [{ id: "e", from: "p", fromPort: "text", to: "r", toPort: "text" }],
  };
  const states: Record<string, Partial<NodeState>> = {};
  const done = runGraph(g, {
    loaded: { id: "m", name: "m" } as any,
    stopped: () => false, asks: () => false, ask: async () => null,
    setState: (id, s) => { states[id] = { ...states[id], ...s }; },
  }, new Map());
  for (let i = 0; i < 50 && !states.r?.chatId; i++) await new Promise((r) => setTimeout(r, 1));
  assert.ok(states.r?.chatId, "rewrite node did not report its chat id");
  assert.equal(sent?.code, false, "a rewrite is never a program, so it does not get ArcProof's guide");
  await (globalThis as any).window.arc.invoke("chat:stop", states.r!.chatId);
  await done;
  assert.equal(states.r?.status, "failed");
  assert.equal(states.r?.error, "stopped");
});

test("stop pressed while a job is still being started cancels that job once it exists", async () => {
  let release!: () => void;
  const started = new Promise<void>((r) => { release = r; });
  const cancelled: string[] = [];
  let onUpdate: ((j: unknown) => void) | null = null;
  (globalThis as any).window = {
    arc: {
      platform: "linux",
      on: (_ev: string, fn: (j: unknown) => void) => { onUpdate = fn; return () => {}; },
      invoke: async (channel: string, arg: unknown) => {
        if (channel === "image:generate") { await started; return { ok: true, value: { id: "j1", state: "running", stage: "start" } }; }
        if (channel === "jobs:cancel") {
          cancelled.push(arg as string);
          onUpdate?.({ id: arg, state: "cancelled" });
          return { ok: true };
        }
        if (channel === "jobs:list") return { ok: true, value: cancelled.length ? [{ id: "j1", state: "cancelled" }] : [] };
        throw new Error(`unexpected ${channel}`);
      },
    },
  };
  const g: Graph = {
    nodes: [
      { id: "p", kind: "prompt", x: 0, y: 0, data: { text: "a cat" } },
      { id: "i", kind: "image", x: 0, y: 0, data: { model: "sd" } },
    ],
    edges: [{ id: "e", from: "p", fromPort: "text", to: "i", toPort: "prompt" }],
  };
  let stopped = false;
  const states: Record<string, Partial<NodeState>> = {};
  const done = runGraph(g, {
    loaded: null,
    stopped: () => stopped, asks: () => false, ask: async () => null,
    setState: (id, s) => { states[id] = { ...states[id], ...s }; },
  }, new Map());
  await new Promise((r) => setTimeout(r, 1));
  stopped = true;   // the stop button, before the job id is known
  release();
  await done;
  assert.deepEqual(cancelled, ["j1"]);
  assert.equal(states.i?.status, "failed");
  assert.equal(states.i?.error, "cancelled");
});

/** An app whose model gives these answers, and whose ArcLab finds "bad R1" in every design that says bad. */
function boardApp(answers: string[]) {
  const asked: string[] = [];
  let report: unknown;
  (globalThis as any).window = {
    arc: {
      platform: "linux",
      on: () => () => {},
      invoke: async (channel: string, arg: string, payload?: { messages: { content: string }[]; think?: boolean }) => {
        if (channel === "chat:send") {
          assert.equal(payload!.think, false); // or a thinking model uses up its answer before the design
          asked.push(payload!.messages[1].content); return { ok: true, value: { text: answers[asked.length - 1] } };
        }
        if (channel === "arclab:check") {
          const result = /bad/.test(arg) ? "errors" : /odd/.test(arg) ? "unchecked" : "passed";
          report = { design: arg, result, said: { errors: "bad R1", unchecked: "cannot check", passed: "" }[result], report: `report: ${result}`, file: `/${asked.length}.tsx` };
          return { ok: true, value: { id: "j", state: "running", stage: "" } };
        }
        if (channel === "jobs:list") return { ok: true, value: [{ id: "j", state: "done", result: report }] };
        throw new Error(`unexpected ${channel}`);
      },
    },
  };
  return asked;
}
async function runBoard(data: Record<string, number | boolean>, ask: (string | null)[] = []) {
  let n = 0;
  const g = TEMPLATES.find((t) => /circuit/.test(t.name))!.build(() => `n${n++}`);
  const board = g.nodes.find((x) => x.kind === "board")!;
  Object.assign(board.data, data);
  const state: Partial<NodeState> = {};
  const out = await runGraph(g, {
    loaded: { id: "m", name: "m" } as any, stopped: () => false,
    asks: () => data.ask === true, ask: async () => ask.shift() ?? null,
    setState: (id, s) => { if (id === board.id) Object.assign(state, s); },
  }, new Map());
  return { state, text: out.get(board.id)?.value };
}

test("a board is fixed with what the checker said until it passes, also when it could not be checked", async () => {
  const asked = boardApp(["bad one", "odd two", "good", "never asked"]);
  const { state, text } = await runBoard({ tries: 5 });
  assert.equal(asked.length, 3);
  assert.match(asked[1], /power light[\s\S]*bad one[\s\S]*The checker says:\nbad R1/);
  assert.match(asked[2], /odd two[\s\S]*cannot check/);
  assert.deepEqual(state.rounds?.map((r) => r.result), ["errors", "unchecked", "passed"]);
  assert.equal(text, "3 designs made.\n\nreport: passed");
});

test("a board that never passes ends at the limit and says so", async () => {
  const asked = boardApp(["bad", "bad", "bad"]);
  const { text } = await runBoard({ tries: 2 });
  assert.equal(asked.length, 2);
  assert.match(text!, /^2 designs made\. The last one did not pass, and there are no tries left\.\n\nreport: errors/);
});

test("with a look after each check the person's wishes go along, in every later round, and the person ends it", async () => {
  const asked = boardApp(["good", "bad", "bad again"]);
  const { text } = await runBoard({ tries: 9, ask: true }, ["make it blue", " ", null]);
  assert.equal(asked.length, 3);
  assert.match(asked[1], /The user also says:\nmake it blue/);
  assert.match(asked[2], /make it blue[\s\S]*bad R1/);
  assert.match(text!, /^3 designs made\. You stopped at the last one, which did not pass\. Design 1 did pass: \/1\.tsx\n/);
});
