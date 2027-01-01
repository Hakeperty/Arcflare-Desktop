// Running a flow: each node in topological order, outputs passed along edges,
// slow work done as engine jobs and waited on through "job:update" events.

import { api, uid, type Job, type LoadedModel } from "../lib/api";
import { waitForJob } from "../lib/jobs";
import { BOARD_GUIDE, downstream, inputEdge, PORTS, topoSort, type FlowNode, type Graph, type PortType } from "./graph";

/** What travels along an edge: text, or the path of a file the engine wrote. */
export type Value = { type: PortType; value: string };

export type NodeState = {
  status: "idle" | "running" | "done" | "failed" | "skipped";
  progress: number | null;
  stage?: string;
  output?: Value;
  error?: string;
  jobId?: string;
  /** The chat request of a running rewrite node, so stop can end it. */
  chatId?: string;
  /** What a board node made so far, one for each design. */
  rounds?: Round[];
  /** A board node waits for the person: fix the last design, or stop there. */
  asking?: boolean;
};

export type Round = { result: "passed" | "errors" | "unchecked"; said: string; design: string; report: string; file: string };

export type RunHooks = {
  loaded: LoadedModel | null;
  setState: (id: string, s: Partial<NodeState>) => void;
  /** The stop button: true once the person asked to stop. */
  stopped: () => boolean;
  /** Shows the last design to the person. Resolves with what the model should also do (may be empty), or null to stop there. */
  ask: (id: string) => Promise<string | null>;
  /** Whether a board node shows each design before it goes on. Read each time, so it can be switched while it runs. */
  asks: (id: string) => boolean;
};

function num(v: unknown, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function str(v: unknown): string {
  return v == null ? "" : String(v);
}

async function runJob(node: FlowNode, start: Promise<Job>, hooks: RunHooks): Promise<Record<string, unknown>> {
  const job = await start;
  hooks.setState(node.id, { jobId: job.id, stage: job.stage });
  // Stop pressed while the job was being started saw no job id to cancel.
  if (hooks.stopped()) api.cancelJob(job.id).catch(() => {});
  const done = await waitForJob(job.id, (j) => hooks.setState(node.id, { progress: j.progress, stage: j.stage }));
  if (!done.result) throw new Error("the job finished without a result");
  return done.result;
}

async function runFile(node: FlowNode, start: Promise<Job>, hooks: RunHooks): Promise<string> {
  const { file } = await runJob(node, start, hooks);
  if (typeof file !== "string" || !file) throw new Error("the job finished without a file");
  return file;
}

/** Ask the chat model. Thinking models can wrap the answer; what follows a closing think tag is kept. */
async function askModel(node: FlowNode, hooks: RunHooks, system: string, user: string, maxTokens: number, think?: boolean): Promise<string> {
  if (!hooks.loaded) throw new Error("load a chat model first (Models, or the Chat tab)");
  const chatId = `flow-${uid()}`;
  hooks.setState(node.id, { chatId });
  const r = await api.chat(chatId, {
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    temperature: 0.4,
    maxTokens,
    code: false, // never a program in ArcProof
    think,
  });
  const out = r.text.replace(/^[\s\S]*<\/think>/, "").trim();
  if (!out) throw new Error("the chat model returned nothing");
  return out;
}

const MAX_TRIES = 10;

/** Design a board from an idea, check it, and let the model fix what is wrong, until it passes, the tries are used up or the person stops. */
async function buildBoard(node: FlowNode, idea: string, hooks: RunHooks): Promise<string> {
  const tries = Math.min(MAX_TRIES, Math.max(1, Math.round(num(node.data.tries, 4))));
  const rounds: Round[] = [], wishes: string[] = [];
  let end = "";
  for (let n = 1; ; n++) {
    const last = rounds[rounds.length - 1];
    if (hooks.stopped()) throw new Error("stopped");
    hooks.setState(node.id, { stage: `design ${n} of at most ${tries}: the model is ${last ? "changing it" : "designing"}` });
    const answer = await askModel(node, hooks, BOARD_GUIDE, !last ? idea : [
      idea,
      ...wishes.map((w) => `The user also says:\n${w}`),
      `Your design so far:\n\`\`\`tsx\n${last.design}\`\`\``,
      ...(last.said ? [`The checker says:\n${last.said}`] : []),
      "Write the whole design again with this put right.",
    ].join("\n\n"), 4096, false); // a model that thinks first could use up the 4096 tokens before its design
    if (hooks.stopped()) throw new Error("stopped");
    const round = await runJob(node, api.checkCircuit(answer), hooks) as unknown as Round;
    rounds.push(round);
    hooks.setState(node.id, { rounds: [...rounds] });
    const passed = round.result === "passed";
    if (n >= tries) { if (!passed) end = " The last one did not pass, and there are no tries left."; break; }
    if (hooks.asks(node.id)) {
      hooks.setState(node.id, { asking: true, stage: "waiting for you" });
      const wish = await hooks.ask(node.id);
      hooks.setState(node.id, { asking: false });
      if (hooks.stopped()) throw new Error("stopped");
      if (wish === null) { if (!passed) end = " You stopped at the last one, which did not pass."; break; }
      if (wish.trim()) wishes.push(wish.trim());
    } else if (passed) break;
  }
  // An earlier one that passed is named, so it is not lost behind a later one that did not.
  const good = end ? rounds.map((r) => r.result).lastIndexOf("passed") : -1;
  if (good >= 0) end += ` Design ${good + 1} did pass: ${rounds[good].file}`;
  return `${rounds.length} ${rounds.length === 1 ? "design" : "designs"} made.${end}\n\n${rounds[rounds.length - 1].report}`;
}

/** Run one node given its inputs. Throws with a message meant for the person. */
async function runNode(node: FlowNode, inputs: Record<string, Value>, hooks: RunHooks): Promise<Value | undefined> {
  const d = node.data;
  const input = (name: string) => {
    const v = inputs[name];
    if (!v) throw new Error(`nothing connected to "${name}"`);
    return v.value;
  };
  switch (node.kind) {
    case "prompt": {
      const text = str(d.text).trim();
      if (!text) throw new Error("the prompt is empty");
      return { type: "text", value: text };
    }
    case "rewrite": {
      return { type: "text", value: await askModel(node, hooks, str(d.instruction) || "Rewrite the user's text.", input("text"), 600) };
    }
    case "image": {
      const model = str(d.model);
      if (!model) throw new Error("pick an image model in this node");
      const seed = num(d.seed, -1);
      const file = await runFile(node, api.generateImage({
        backend: "sdcpp",
        model,
        prompt: input("prompt"),
        negative: str(d.negative) || undefined,
        width: num(d.width, 512),
        height: num(d.height, 512),
        steps: num(d.steps, 20),
        seed: seed < 0 ? undefined : seed,
        lowVram: !!d.lowVram,
      }), hooks);
      return { type: "image", value: file };
    }
    case "loadImage": {
      const p = str(d.path);
      if (!p) throw new Error("choose an image file in this node");
      return { type: "image", value: p };
    }
    case "to3d": {
      const model = str(d.model);
      if (!model) throw new Error("pick a 3D model in this node (only installed ones are listed)");
      const file = await runFile(node, api.gen3d({
        model,
        image: input("image"),
        steps: num(d.steps, 30),
        octree: num(d.octree, 256),
      }), hooks);
      return { type: "mesh", value: file };
    }
    case "tts": {
      const model = str(d.model);
      if (!model) throw new Error("pick a speech model in this node (only installed ones are listed)");
      const file = await runFile(node, api.tts({
        model,
        text: input("text"),
        voice: str(d.voice) || undefined,
        lang: str(d.lang) || undefined,
        instruct: str(d.instruct) || undefined,
      }), hooks);
      return { type: "audio", value: file };
    }
    case "board":
      return { type: "text", value: await buildBoard(node, input("idea"), hooks) };
    case "circuit": {
      const r = await runJob(node, api.checkCircuit(input("design")), hooks) as unknown as Round;
      if (r.result === "unchecked") throw new Error(r.said);
      return { type: "text", value: r.report };
    }
    case "preview": {
      const v = inputs.in;
      if (!v) throw new Error("connect something to preview");
      return v;
    }
  }
}

/**
 * Run the whole graph, or (with `from`) one node and everything downstream,
 * reusing `cache` for upstream outputs. A failure marks downstream nodes
 * skipped. Returns the outputs produced, merged into the cache.
 */
export async function runGraph(g: Graph, hooks: RunHooks, cache: Map<string, Value>, from?: string): Promise<Map<string, Value>> {
  const order = topoSort(g);
  if (!order) throw new Error("the flow has a loop; remove a connection to break it");
  const todo = from ? downstream(g, from) : order;
  const outputs = new Map(cache);
  const failed = new Set<string>();

  for (const id of todo) {
    hooks.setState(id, { status: "idle", progress: null, error: undefined, stage: undefined, output: undefined, rounds: undefined, asking: false });
  }

  for (const id of todo) {
    const node = g.nodes.find((n) => n.id === id);
    if (!node) continue;
    if (hooks.stopped()) {
      hooks.setState(id, { status: "skipped", error: "stopped" });
      continue;
    }
    // Inputs from upstream outputs; a missing or failed upstream skips this node.
    const inputs: Record<string, Value> = {};
    let blocked: string | null = null;
    for (const p of PORTS[node.kind].inputs) {
      const e = inputEdge(g, id, p.name);
      if (!e) continue;
      if (failed.has(e.from)) { blocked = "an earlier node failed"; break; }
      const v = outputs.get(e.from);
      if (!v) { blocked = "an earlier node has not run — run the whole flow"; break; }
      inputs[p.name] = v;
    }
    if (blocked) {
      failed.add(id);
      hooks.setState(id, { status: "skipped", error: blocked });
      continue;
    }
    hooks.setState(id, { status: "running", progress: null });
    try {
      const out = await runNode(node, inputs, hooks);
      if (out) outputs.set(id, out);
      hooks.setState(id, { status: "done", progress: 100, output: out });
    } catch (e) {
      failed.add(id);
      hooks.setState(id, { status: "failed", error: (e as Error).message });
    }
  }
  return outputs;
}
