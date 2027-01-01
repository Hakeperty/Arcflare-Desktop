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
    stopped: () => false,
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
    stopped: () => stopped,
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

test("the circuit node gives the design to ArcLab and passes its report on, and the design may be long", async () => {
  let maxTokens: number | undefined, design = "";
  (globalThis as any).window = {
    arc: {
      platform: "linux",
      on: () => () => {},
      invoke: async (channel: string, arg: string, payload?: { maxTokens?: number }) => {
        if (channel === "chat:send") { maxTokens = payload?.maxTokens; return { ok: true, value: { text: "<board/>" } }; }
        if (channel === "arclab:check") { design = arg; return { ok: true, value: { id: "j", state: "running", stage: "" } }; }
        if (channel === "jobs:list") return { ok: true, value: [{ id: "j", state: "done", result: { file: "/b.tsx", report: "No errors found." } }] };
        throw new Error(`unexpected ${channel}`);
      },
    },
  };
  let n = 0;
  const g = TEMPLATES.find((t) => /circuit/.test(t.name))!.build(() => `n${n++}`);
  const out = await runGraph(g, { loaded: { id: "m", name: "m" } as any, stopped: () => false, setState: () => {} }, new Map());
  assert.equal(design, "<board/>");
  assert.equal(maxTokens, 4096);
  assert.deepEqual(out.get(g.nodes[3].id), { type: "text", value: "No errors found." });
});
