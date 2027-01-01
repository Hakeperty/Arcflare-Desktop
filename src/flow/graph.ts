// The pure part of the flow editor: what a graph is, which ports connect, the
// order nodes run in, and how a graph is saved. No React, no Electron — so it
// can be reasoned about (and tested) on its own.

export type PortType = "text" | "image" | "mesh" | "audio" | "any";

export type NodeKind = "prompt" | "rewrite" | "image" | "loadImage" | "to3d" | "tts" | "board" | "circuit" | "preview";

export type FlowNode = {
  id: string;
  kind: NodeKind;
  x: number;
  y: number;
  /** The node's own fields (prompt text, model, steps…), plain JSON. */
  data: Record<string, string | number | boolean>;
};

/** An edge runs from an output port of one node to an input port of another. */
export type FlowEdge = {
  id: string;
  from: string;
  fromPort: string;
  to: string;
  toPort: string;
};

export type Graph = { nodes: FlowNode[]; edges: FlowEdge[] };

export type PortSpec = { name: string; type: PortType };

/** Ports per node kind. Kept here (not with the UI) so the runner and the
 *  validator agree on them without importing React. */
export const PORTS: Record<NodeKind, { inputs: PortSpec[]; outputs: PortSpec[] }> = {
  prompt: { inputs: [], outputs: [{ name: "text", type: "text" }] },
  rewrite: { inputs: [{ name: "text", type: "text" }], outputs: [{ name: "text", type: "text" }] },
  image: { inputs: [{ name: "prompt", type: "text" }], outputs: [{ name: "image", type: "image" }] },
  loadImage: { inputs: [], outputs: [{ name: "image", type: "image" }] },
  to3d: { inputs: [{ name: "image", type: "image" }], outputs: [{ name: "mesh", type: "mesh" }] },
  tts: { inputs: [{ name: "text", type: "text" }], outputs: [{ name: "audio", type: "audio" }] },
  board: { inputs: [{ name: "idea", type: "text" }], outputs: [{ name: "report", type: "text" }] },
  circuit: { inputs: [{ name: "design", type: "text" }], outputs: [{ name: "report", type: "text" }] },
  preview: { inputs: [{ name: "in", type: "any" }], outputs: [] },
};

export const TYPE_COLOR: Record<PortType, string> = {
  text: "#a09d93",
  image: "#ffb020",
  mesh: "#35e0d0",
  audio: "#c08cff",
  any: "#edeae2",
};

export function portType(kind: NodeKind, port: string, dir: "in" | "out"): PortType | null {
  const list = dir === "in" ? PORTS[kind].inputs : PORTS[kind].outputs;
  const p = list.find((x) => x.name === port);
  return p ? p.type : null;
}

/** An output can feed an input of the same type, or an "any" input. */
export function compatible(out: PortType, input: PortType): boolean {
  return input === "any" || out === input;
}

/**
 * Add an edge, enforcing types and one connection per input (the new edge
 * replaces the old). Returns the new graph, or an error message.
 */
export function connect(g: Graph, e: Omit<FlowEdge, "id">, id: string): Graph | string {
  if (e.from === e.to) return "a node cannot feed itself";
  const a = g.nodes.find((n) => n.id === e.from);
  const b = g.nodes.find((n) => n.id === e.to);
  if (!a || !b) return "missing node";
  const ot = portType(a.kind, e.fromPort, "out");
  const it = portType(b.kind, e.toPort, "in");
  if (!ot || !it) return "missing port";
  if (!compatible(ot, it)) return `a ${ot} output cannot go into a ${it} input`;
  const edges = g.edges.filter((x) => !(x.to === e.to && x.toPort === e.toPort));
  const next = { ...g, edges: [...edges, { ...e, id }] };
  if (hasCycle(next)) return "that connection would make a loop";
  return next;
}

export function removeNode(g: Graph, id: string): Graph {
  return { nodes: g.nodes.filter((n) => n.id !== id), edges: g.edges.filter((e) => e.from !== id && e.to !== id) };
}

export function removeEdge(g: Graph, id: string): Graph {
  return { ...g, edges: g.edges.filter((e) => e.id !== id) };
}

/** Kahn's algorithm. Returns node ids in run order, or null if there is a cycle. */
export function topoSort(g: Graph): string[] | null {
  const indeg = new Map<string, number>(g.nodes.map((n) => [n.id, 0]));
  for (const e of g.edges) if (indeg.has(e.to) && indeg.has(e.from)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  // Stable: ready nodes in left-to-right, top-to-bottom order.
  const pos = new Map(g.nodes.map((n) => [n.id, n]));
  const byPos = (a: string, b: string) => {
    const na = pos.get(a)!, nb = pos.get(b)!;
    return na.x - nb.x || na.y - nb.y;
  };
  const ready = [...indeg].filter(([, d]) => d === 0).map(([id]) => id).sort(byPos);
  const out: string[] = [];
  while (ready.length) {
    const id = ready.shift()!;
    out.push(id);
    for (const e of g.edges) {
      if (e.from !== id || !indeg.has(e.to)) continue;
      const d = (indeg.get(e.to) ?? 0) - 1;
      indeg.set(e.to, d);
      if (d === 0) { ready.push(e.to); ready.sort(byPos); }
    }
  }
  return out.length === g.nodes.length ? out : null;
}

export function hasCycle(g: Graph): boolean {
  return topoSort(g) === null;
}

/** A node and everything downstream of it, in run order. */
export function downstream(g: Graph, start: string): string[] {
  const order = topoSort(g) ?? [];
  const keep = new Set([start]);
  for (const id of order) {
    if (keep.has(id)) for (const e of g.edges) if (e.from === id) keep.add(e.to);
  }
  return order.filter((id) => keep.has(id));
}

/** The edge feeding an input port, if any. */
export function inputEdge(g: Graph, nodeId: string, port: string): FlowEdge | undefined {
  return g.edges.find((e) => e.to === nodeId && e.toPort === port);
}

// ------------------------------------------------------------ persistence ----

const KINDS = Object.keys(PORTS) as NodeKind[];

/** Parse a saved graph, dropping anything malformed rather than failing. */
export function parseGraph(text: string): Graph | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(r.nodes) || !Array.isArray(r.edges)) return null;
  const nodes: FlowNode[] = [];
  for (const n of r.nodes as Record<string, unknown>[]) {
    if (!n || typeof n.id !== "string" || !KINDS.includes(n.kind as NodeKind)) continue;
    const data: FlowNode["data"] = {};
    if (n.data && typeof n.data === "object") {
      for (const [k, v] of Object.entries(n.data as Record<string, unknown>)) {
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") data[k] = v;
      }
    }
    nodes.push({ id: n.id, kind: n.kind as NodeKind, x: Number(n.x) || 0, y: Number(n.y) || 0, data });
  }
  const ids = new Set(nodes.map((n) => n.id));
  let g: Graph = { nodes, edges: [] };
  for (const e of r.edges as Record<string, unknown>[]) {
    if (!e || typeof e.id !== "string" || !ids.has(e.from as string) || !ids.has(e.to as string)) continue;
    const next = connect(g, { from: e.from as string, fromPort: String(e.fromPort), to: e.to as string, toPort: String(e.toPort) }, e.id);
    if (typeof next !== "string") g = next;
  }
  return g;
}

export function serializeGraph(g: Graph): string {
  return JSON.stringify({ version: 1, nodes: g.nodes, edges: g.edges }, null, 2);
}

// -------------------------------------------------------------- templates ----

/** The nodes that need ArcLab: only offered when its folder is chosen. */
export const NEEDS_ARCLAB: NodeKind[] = ["board", "circuit"];

/** What a chat model needs to know to write a board that ArcLab can read. */
export const BOARD_GUIDE = `Design the circuit board that the user asks for in tscircuit (TSX). Reply with the whole design in one code block and nothing else.
Every pin is connected to a named net. Net names have only letters, digits and _. Do not import anything and do not give positions.
Say which net is fed from outside, with its voltage and current, in a comment that starts with "// arclab: supply". The ground net is GND.
A chip is <chip name="U1" manufacturerPartNumber="NE555P" footprint="dip8" connections={{ pin1: "net.GND", pin2: "net.THR" }} />, with each of its pins by number.
For a timer also say in a comment what the user wants: // arclab: time U1 1s. An NE555P that blinks takes 0.7 x (R1 + 2 x R2) x C seconds.
A capacitor is <capacitor name="C1" capacitance="100nF" maxVoltageRating="16V" footprint="0603" connections={{ pin1: "net.V5", pin2: "net.GND" }} />.
A button is <pushbutton name="SW1" footprint="pushbutton" connections={{ pin1: "net.V5", pin3: "net.LIGHT" }} />. Use only pin1 and pin3, because pin1 and pin2 are joined inside many buttons.
The resistor of an LED is (supply - LED voltage) / wanted current. The LED voltage is 2 V for red, yellow and green, and 3 V for blue and white.

Example, a 5 V light:
// arclab: supply V5 5V 100mA
export default () => (
  <board width="20mm" height="15mm">
    <pinheader name="J1" pinCount={2} pinLabels={["V5", "GND"]} connections={{ V5: "net.V5", GND: "net.GND" }} />
    <resistor name="R1" resistance="1k" footprint="0603" connections={{ pin1: "net.V5", pin2: "net.LIGHT" }} />
    <led name="D1" color="green" footprint="0603" connections={{ anode: "net.LIGHT", cathode: "net.GND" }} />
  </board>
)`;

type T = { name: string; /** Only offered with ArcLab. */ arclab?: true; build: (id: () => string) => Graph };

function chain(id: () => string, specs: { kind: NodeKind; data?: FlowNode["data"] }[]): Graph {
  const nodes: FlowNode[] = specs.map((s, i) => ({ id: id(), kind: s.kind, x: 40 + i * 300, y: 80 + (i % 2) * 40, data: s.data ?? {} }));
  let g: Graph = { nodes, edges: [] };
  for (let i = 0; i < nodes.length - 1; i++) {
    const out = PORTS[nodes[i].kind].outputs[0];
    const inp = PORTS[nodes[i + 1].kind].inputs[0];
    const next = connect(g, { from: nodes[i].id, fromPort: out.name, to: nodes[i + 1].id, toPort: inp.name }, id());
    if (typeof next !== "string") g = next;
  }
  return g;
}

export const TEMPLATES: T[] = [
  {
    name: "Text → 3D model",
    build: (id) => chain(id, [
      { kind: "prompt", data: { text: "a small wooden treasure chest with brass corners" } },
      { kind: "rewrite", data: { instruction: "Rewrite this as an image prompt for a single object, centred, three-quarter view, plain white background, flat even lighting. Reply with the prompt only." } },
      { kind: "image", data: { width: 512, height: 512, steps: 20, seed: -1 } },
      { kind: "to3d", data: { steps: 30, octree: 256 } },
      { kind: "preview" },
    ]),
  },
  {
    name: "Photo → 3D",
    build: (id) => chain(id, [
      { kind: "loadImage" },
      { kind: "to3d", data: { steps: 30, octree: 256 } },
      { kind: "preview" },
    ]),
  },
  {
    name: "Narrate",
    build: (id) => chain(id, [
      { kind: "prompt", data: { text: "Explain in three sentences why the sky is blue." } },
      { kind: "rewrite", data: { instruction: "Answer this as a short, friendly spoken narration. Plain sentences, no lists or markdown." } },
      { kind: "tts", data: {} },
      { kind: "preview" },
    ]),
  },
  {
    name: "Text → circuit board",
    arclab: true,
    build: (id) => chain(id, [
      { kind: "prompt", data: { text: "A power light: a header brings in 3.3 V, at most 100 mA, and a red LED is on with about 3 mA. 20 x 15 mm." } },
      { kind: "board", data: { tries: 4, ask: false } },
      { kind: "preview" },
    ]),
  },
];
