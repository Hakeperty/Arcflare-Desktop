// Flow: chain the studio's tools as a graph — prompt → image → 3D, text →
// speech — and run it in one go. The graph logic lives in src/flow/graph.ts,
// running it in src/flow/runner.ts; this file is the canvas.

import { useEffect, useMemo, useRef, useState } from "react";
import { api, fileUrl, uid, type GenModel, type ImageModels, type LoadedModel } from "../../lib/api";
import { Progress } from "../../ui/kit";
import {
  NEEDS_ARCLAB, PORTS, TEMPLATES, TYPE_COLOR, connect, downstream, parseGraph, portType, removeEdge, removeNode, serializeGraph,
  type FlowNode, type Graph, type NodeKind,
} from "../../flow/graph";
import { runGraph, type NodeState, type Round, type Value } from "../../flow/runner";
import type { Handoff } from "../Studio";

const STORE = "arcflare.flow";
const NODE_W = 240;

const TITLES: Record<NodeKind, string> = {
  prompt: "prompt", rewrite: "rewrite with chat", image: "image", loadImage: "load image",
  to3d: "image → 3d", tts: "text → speech", board: "build board", circuit: "check circuit", preview: "preview",
};

function initialGraph(): Graph {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved) { const g = parseGraph(saved); if (g && g.nodes.length) return g; }
  } catch { /* storage blocked */ }
  return TEMPLATES[0].build(uid);
}

type Drag =
  | { kind: "pan"; sx: number; sy: number; ox: number; oy: number }
  | { kind: "node"; id: string; sx: number; sy: number; nx: number; ny: number }
  | { kind: "wire"; from: string; fromPort: string; x: number; y: number };

export function FlowTab({ handoff, loaded, active }: { handoff: Handoff; loaded: LoadedModel | null; active: boolean }) {
  const [graph, setGraph] = useState<Graph>(initialGraph);
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const [states, setStates] = useState<Record<string, NodeState>>({});
  const [selected, setSelected] = useState<{ node?: string; edge?: string }>({});
  const [drag, setDrag] = useState<Drag | null>(null);
  const [msg, setMsg] = useState("");
  const [running, setRunning] = useState(false);
  const stopped = useRef(false);
  const graphRef = useRef(graph); graphRef.current = graph;
  // A board node that waits for an answer, by node id.
  const answers = useRef(new Map<string, (wish: string | null) => void>());
  const answer = (id: string, wish: string | null) => { answers.current.get(id)?.(wish); answers.current.delete(id); };
  const cache = useRef(new Map<string, Value>());
  const canvas = useRef<HTMLDivElement>(null);
  const [imgModels, setImgModels] = useState<ImageModels | null>(null);
  const [gen, setGen] = useState<GenModel[]>([]);
  // Circuit boards are only offered to someone who chose ArcLab's folder in Settings.
  const [arclab, setArclab] = useState(false);
  useEffect(() => { if (active) api.settings().then((s) => setArclab(!!s.arclab)).catch(() => {}); }, [active]);

  useEffect(() => {
    api.imageModels().then(setImgModels).catch(() => {});
    api.genStatus().then(setGen).catch(() => {});
  }, []);
  useEffect(() => { try { localStorage.setItem(STORE, serializeGraph(graph)); } catch { /* full */ } }, [graph]);

  // Delete removes the selected node or wire (not while typing in a field).
  // Only while this tab is the one showing: the studio keeps its tabs mounted,
  // and Backspace on another tab must not delete a node nobody can see.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (typing || (e.key !== "Delete" && e.key !== "Backspace")) return;
      if (selected.node) setGraph((g) => { forget(g, selected.node!); return removeNode(g, selected.node!); });
      else if (selected.edge) setGraph((g) => { forget(g, g.edges.find((x) => x.id === selected.edge)?.to); return removeEdge(g, selected.edge!); });
      setSelected({});
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, active]);

  // A node whose settings or inputs changed makes its cached output, and everything
  // built from it, stale: "run from here" further down must not reuse them.
  const forget = (g: Graph, id?: string) => { if (id) for (const d of downstream(g, id)) cache.current.delete(d); };

  const setNodeData = (id: string, k: string, v: string | number | boolean) =>
    setGraph((g) => { forget(g, id); return { ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, [k]: v } } : n)) }; });

  const toWorld = (cx: number, cy: number) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z };
  };

  // Port positions, measured from the DOM so wires follow real layout.
  const portEls = useRef(new Map<string, HTMLElement>());
  const portPos = (nodeId: string, port: string, dir: "in" | "out") => {
    const el = portEls.current.get(`${nodeId}:${dir}:${port}`);
    if (!el || !canvas.current) return null;
    const r = el.getBoundingClientRect();
    return toWorld(r.left + r.width / 2, r.top + r.height / 2);
  };
  const [, force] = useState(0);
  const viewRef = useRef(view); viewRef.current = view;
  const fittedView = useRef<typeof view | null>(null);
  const fitLatest = useRef<() => void>(() => {});
  useEffect(() => { force((n) => n + 1); }, [graph, view]);
  // Measure again when the canvas appears or resizes: a tab that mounted while
  // hidden measured every port at 0,0, which drew all the wires as dots.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    // A view still showing the last "fit" is refitted to the new size; one the user moved is left alone.
    const ro = new ResizeObserver(() => { if (viewRef.current === fittedView.current) fitLatest.current(); force((n) => n + 1); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Zoom and pan so every node is on screen (never zooming in past 100%). */
  function fitView(nodes: FlowNode[] = graph.nodes) {
    const el = canvas.current;
    const w = el?.clientWidth ?? 0, h = el?.clientHeight ?? 0;
    if (!el || !w || !h || !nodes.length) { setView({ x: 0, y: 0, z: 1 }); return; }
    const height = (n: FlowNode) => (el.querySelector<HTMLElement>(`[data-node="${n.id}"]`)?.offsetHeight ?? 240);
    const x0 = Math.min(...nodes.map((n) => n.x)), x1 = Math.max(...nodes.map((n) => n.x + NODE_W));
    const y0 = Math.min(...nodes.map((n) => n.y)), y1 = Math.max(...nodes.map((n) => n.y + height(n)));
    const pad = 28;
    const z = Math.min(1, Math.max(0.35, Math.min((w - pad * 2) / (x1 - x0), (h - pad * 2) / (y1 - y0))));
    // Centred, so a short row of nodes doesn't sit against the top of an empty canvas.
    const v = { z, x: (w - (x1 - x0) * z) / 2 - x0 * z, y: Math.max(pad, (h - (y1 - y0) * z) / 2) - y0 * z };
    fittedView.current = v;
    setView(v);
  }
  fitLatest.current = () => fitView();
  // The first time the canvas has a size (the tab mounts hidden), show the whole flow.
  const fitted = useRef(false);
  useEffect(() => {
    if (!active || fitted.current) return;
    fitted.current = true;
    fitView();
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  function onWheel(e: React.WheelEvent) {
    const r = canvas.current!.getBoundingClientRect();
    const z = Math.min(2, Math.max(0.35, view.z * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
    // Zoom around the cursor.
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    setView({ z, x: mx - ((mx - view.x) / view.z) * z, y: my - ((my - view.y) / view.z) * z });
  }

  function onMove(e: React.PointerEvent) {
    if (!drag) return;
    if (drag.kind === "pan") setView((v) => ({ ...v, x: drag.ox + e.clientX - drag.sx, y: drag.oy + e.clientY - drag.sy }));
    else if (drag.kind === "node") {
      const dx = (e.clientX - drag.sx) / view.z, dy = (e.clientY - drag.sy) / view.z;
      setGraph((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === drag.id ? { ...n, x: drag.nx + dx, y: drag.ny + dy } : n)) }));
    } else {
      const p = toWorld(e.clientX, e.clientY);
      setDrag({ ...drag, x: p.x, y: p.y });
    }
  }

  function dropWire(toNode: string, toPort: string) {
    if (drag?.kind !== "wire") return;
    const next = connect(graph, { from: drag.from, fromPort: drag.fromPort, to: toNode, toPort }, uid());
    if (typeof next === "string") setMsg(next);
    else { forget(next, toNode); setGraph(next); setMsg(""); }
    setDrag(null);
  }

  function addNode(kind: NodeKind) {
    const r = canvas.current!.getBoundingClientRect();
    const c = toWorld(r.left + r.width / 2 - NODE_W / 2, r.top + r.height / 3);
    const node: FlowNode = { id: uid(), kind, x: c.x, y: c.y, data: defaults(kind, imgModels, gen) };
    setGraph((g) => ({ ...g, nodes: [...g.nodes, node] }));
    setSelected({ node: node.id });
  }

  async function run(from?: string) {
    setMsg("");
    stopped.current = false;
    setRunning(true);
    try {
      cache.current = await runGraph(graph, {
        loaded,
        stopped: () => stopped.current,
        asks: (id) => graphRef.current.nodes.find((n) => n.id === id)?.data.ask === true,
        ask: (id) => new Promise((resolve) => { answers.current.set(id, resolve); }),
        setState: (id, s) => setStates((m) => ({ ...m, [id]: { ...(m[id] || { status: "idle", progress: null }), ...s } })),
      }, cache.current, from);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  function stop() {
    stopped.current = true;
    for (const id of [...answers.current.keys()]) answer(id, null);
    for (const s of Object.values(states)) {
      if (s.status !== "running") continue;
      if (s.jobId) api.cancelJob(s.jobId);
      if (s.chatId) api.stopChat(s.chatId);
    }
  }

  function loadTemplate(i: number) {
    const g = TEMPLATES[i].build(uid);
    setGraph(g);
    setStates({});
    cache.current = new Map();
    fitView(g.nodes);
  }

  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);

  return (
    <div style={{ display: "grid", gridTemplateColumns: "190px 1fr", flex: 1, minHeight: 0 }}>
      {/* palette */}
      <div style={{ borderRight: "1px solid var(--border)", padding: 10, overflowY: "auto" }} className="col">
        <div className="label"><span className="a">[ add ]</span> // nodes</div>
        {(Object.keys(PORTS) as NodeKind[]).filter((k) => arclab || !NEEDS_ARCLAB.includes(k)).map((k) => (
          <button key={k} className="btn sm" style={{ justifyContent: "flex-start" }} onClick={() => addNode(k)}>+ {TITLES[k]}</button>
        ))}
        <div className="label" style={{ marginTop: 10 }}>templates</div>
        {TEMPLATES.map((t, i) => (arclab || !t.arclab) && <button key={t.name} className="btn ghost sm" style={{ justifyContent: "flex-start" }} onClick={() => loadTemplate(i)}>{t.name}</button>)}
        <div className="label" style={{ marginTop: 10 }}>file</div>
        <button className="btn ghost sm" style={{ justifyContent: "flex-start" }} onClick={() => {
          const blob = new Blob([serializeGraph(graph)], { type: "application/json" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob); a.download = "arcflare-flow.json"; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }}>save as json</button>
        <label className="btn ghost sm" style={{ justifyContent: "flex-start" }}>
          load json
          <input type="file" accept=".json" style={{ display: "none" }} onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const g = parseGraph(await f.text());
            if (g) { setGraph(g); setStates({}); cache.current = new Map(); fitView(g.nodes); setMsg(""); } else setMsg("that file isn't a flow");
            e.target.value = ""; // so choosing the same file again loads it again
          }} />
        </label>
        <div className="dim" style={{ fontSize: 11, marginTop: 10, lineHeight: 1.5 }}>
          Drag from an output (right) to an input (left). Wheel zooms, drag the background to pan, Delete removes.
        </div>
      </div>

      {/* canvas */}
      <div style={{ position: "relative", display: "flex", flexDirection: "column", minWidth: 0 }}>
        <div className="row" style={{ padding: "6px 10px", borderBottom: "1px solid var(--border)" }}>
          {running
            ? <button className="btn danger sm" onClick={stop}>stop</button>
            : <button className="btn primary sm" onClick={() => run()}>run flow</button>}
          <button className="btn sm" onClick={() => fitView()} title="Show the whole flow">fit view</button>
          {msg && <span className="err" style={{ fontSize: 12 }}>{msg}</span>}
          <span className="grow" />
          <span className="dim mono" style={{ fontSize: 11 }}>{graph.nodes.length} nodes · {Math.round(view.z * 100)}%</span>
        </div>
        <div ref={canvas} className="gridbg" style={{ flex: 1, position: "relative", overflow: "hidden", cursor: drag?.kind === "pan" ? "grabbing" : "default" }}
          onWheel={onWheel}
          onPointerDown={(e) => {
            if (e.target !== e.currentTarget) return;
            setSelected({});
            (e.target as Element).setPointerCapture(e.pointerId);
            setDrag({ kind: "pan", sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y });
          }}
          onPointerMove={onMove}
          onPointerUp={() => { if (drag?.kind !== "wire") setDrag(null); else setDrag(null); }}>
          <div style={{ position: "absolute", left: 0, top: 0, transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`, transformOrigin: "0 0" }}>
            {/* wires */}
            <svg style={{ position: "absolute", left: 0, top: 0, overflow: "visible", width: 1, height: 1, pointerEvents: "none" }}>
              {graph.edges.map((e) => {
                const a = portPos(e.from, e.fromPort, "out");
                const b = portPos(e.to, e.toPort, "in");
                const from = nodeById.get(e.from);
                if (!a || !b || !from) return null;
                const t = portType(from.kind, e.fromPort, "out") || "any";
                const on = selected.edge === e.id;
                return (
                  <path key={e.id} d={curve(a, b)} fill="none" stroke={TYPE_COLOR[t]} strokeWidth={on ? 3 : 2} opacity={on ? 1 : 0.85}
                    style={{ pointerEvents: "stroke", cursor: "pointer" }}
                    onPointerDown={(ev) => { ev.stopPropagation(); setSelected({ edge: e.id }); }} />
                );
              })}
              {drag?.kind === "wire" && (() => {
                const a = portPos(drag.from, drag.fromPort, "out");
                return a ? <path d={curve(a, { x: drag.x, y: drag.y })} fill="none" stroke="var(--accent)" strokeWidth={2} strokeDasharray="6 4" /> : null;
              })()}
            </svg>

            {graph.nodes.map((n) => (
              <NodeBox key={n.id} node={n} state={states[n.id]} selected={selected.node === n.id}
                portEls={portEls.current} imgModels={imgModels} gen={gen} loaded={loaded} running={running}
                onSelect={() => setSelected({ node: n.id })}
                onDragStart={(e) => {
                  setSelected({ node: n.id });
                  (e.target as Element).setPointerCapture(e.pointerId);
                  setDrag({ kind: "node", id: n.id, sx: e.clientX, sy: e.clientY, nx: n.x, ny: n.y });
                }}
                onWireStart={(port, e) => {
                  e.stopPropagation();
                  const p = toWorld(e.clientX, e.clientY);
                  setDrag({ kind: "wire", from: n.id, fromPort: port, x: p.x, y: p.y });
                }}
                onWireDrop={(port) => dropWire(n.id, port)}
                onData={(k, v) => setNodeData(n.id, k, v)}
                onRunFrom={() => run(n.id)}
                onAnswer={(wish) => answer(n.id, wish)}
                handoff={handoff} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function curve(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = Math.max(60, Math.abs(b.x - a.x) * 0.5);
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
}

function defaults(kind: NodeKind, img: ImageModels | null, gen: GenModel[]): FlowNode["data"] {
  const first3d = gen.find((m) => m.kind === "3d" && m.installed)?.id || "";
  const firstTts = gen.find((m) => m.kind === "tts" && m.installed)?.id || "";
  switch (kind) {
    case "prompt": return { text: "" };
    case "rewrite": return { instruction: "Rewrite this as a detailed image prompt. Reply with the prompt only." };
    case "image": return { model: img?.models[0]?.path || "", width: 512, height: 512, steps: 20, seed: -1 };
    case "to3d": return { model: first3d, steps: 30, octree: 256 };
    case "board": return { tries: 4, ask: false };
    case "tts": return { model: firstTts };
    default: return {};
  }
}

// ---------------------------------------------------------------- one node --

function NodeBox(p: {
  node: FlowNode; state?: NodeState; selected: boolean; portEls: Map<string, HTMLElement>;
  imgModels: ImageModels | null; gen: GenModel[]; loaded: LoadedModel | null; running: boolean;
  onSelect: () => void; onDragStart: (e: React.PointerEvent) => void;
  onWireStart: (port: string, e: React.PointerEvent) => void; onWireDrop: (port: string) => void;
  onData: (k: string, v: string | number | boolean) => void; onRunFrom: () => void; onAnswer: (wish: string | null) => void; handoff: Handoff;
}) {
  const { node: n, state: s } = p;
  const spec = PORTS[n.kind];
  const d = n.data;
  const led = !s ? "off" : s.status === "running" ? "busy" : s.status === "done" ? "on" : s.status === "failed" ? "err" : "off";
  const reg = (key: string) => (el: HTMLElement | null) => { if (el) p.portEls.set(key, el); else p.portEls.delete(key); };
  const field = (k: string, label: string, el: React.ReactNode) => (
    <label className="field" key={k}><span>{label}</span>{el}</label>
  );
  const installed = (kind: "3d" | "tts") => p.gen.filter((m) => m.kind === kind && m.installed);

  return (
    <div className="panel" data-node={n.id} onPointerDown={(e) => { e.stopPropagation(); p.onSelect(); }}
      style={{ position: "absolute", left: n.x, top: n.y, width: NODE_W, borderColor: p.selected ? "var(--accent)" : undefined, boxShadow: "0 6px 24px rgba(0,0,0,.35)" }}>
      <div className="panel-h" style={{ cursor: "move" }} onPointerDown={(e) => { e.stopPropagation(); p.onDragStart(e); }}>
        <span className={`led ${led}`} />
        <span className="grow truncate">{TITLES[n.kind]}</span>
        <button className="btn ghost sm" style={{ height: 20, padding: "0 6px" }} title="run from here" disabled={p.running}
          onPointerDown={(e) => e.stopPropagation()} onClick={p.onRunFrom}>▶</button>
      </div>

      {/* ports */}
      <div style={{ position: "relative", minHeight: 8 }}>
        {spec.inputs.map((port, i) => (
          <div key={port.name} ref={reg(`${n.id}:in:${port.name}`)} title={`${port.name} (${port.type})`}
            onPointerUp={() => p.onWireDrop(port.name)}
            style={{ position: "absolute", left: -7, top: 6 + i * 18, width: 12, height: 12, background: TYPE_COLOR[port.type], border: "2px solid var(--bg)", cursor: "crosshair" }} />
        ))}
        {spec.outputs.map((port, i) => (
          <div key={port.name} ref={reg(`${n.id}:out:${port.name}`)} title={`${port.name} (${port.type})`}
            onPointerDown={(e) => p.onWireStart(port.name, e)}
            style={{ position: "absolute", right: -7, top: 6 + i * 18, width: 12, height: 12, background: TYPE_COLOR[port.type], border: "2px solid var(--bg)", cursor: "crosshair" }} />
        ))}
      </div>

      <div className="col" style={{ padding: 10, gap: 8 }} onPointerDown={(e) => e.stopPropagation()}>
        {n.kind === "prompt" && field("text", "text", <textarea className="textarea" rows={3} value={String(d.text ?? "")} onChange={(e) => p.onData("text", e.target.value)} />)}
        {n.kind === "rewrite" && (
          <>
            {field("instruction", "instruction", <textarea className="textarea" rows={3} value={String(d.instruction ?? "")} onChange={(e) => p.onData("instruction", e.target.value)} />)}
            {!p.loaded && <span className="dim" style={{ fontSize: 11 }}>needs a loaded chat model</span>}
          </>
        )}
        {n.kind === "image" && (
          <>
            {field("model", "model", (
              <select className="select" value={String(d.model ?? "")} onChange={(e) => p.onData("model", e.target.value)}>
                <option value="">{p.imgModels?.models.length ? "choose…" : "no image models"}</option>
                {p.imgModels?.models.map((m) => <option key={m.path} value={m.path}>{m.name}</option>)}
              </select>
            ))}
            <div className="grid2" style={{ gap: 6 }}>
              {field("steps", "steps", <input className="input" type="number" value={Number(d.steps ?? 20)} onChange={(e) => p.onData("steps", Number(e.target.value))} />)}
              {field("seed", "seed", <input className="input" type="number" title="-1 picks a random seed each run" value={Number(d.seed ?? -1)} onChange={(e) => p.onData("seed", Number(e.target.value))} />)}
            </div>
          </>
        )}
        {n.kind === "loadImage" && (
          <>
            {d.path ? <img src={fileUrl(String(d.path))} style={{ width: "100%", maxHeight: 120, objectFit: "contain" }} /> : null}
            <button className="btn sm" onClick={async () => { const f = await api.pickFile({ filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "webp"] }] }); if (f) p.onData("path", f); }}>choose image…</button>
          </>
        )}
        {n.kind === "to3d" && field("model", "3d model", (
          <select className="select" value={String(d.model ?? "")} onChange={(e) => p.onData("model", e.target.value)}>
            <option value="">{installed("3d").length ? "choose…" : "none set up"}</option>
            {installed("3d").map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        ))}
        {n.kind === "tts" && (
          <>
            {field("model", "speech model", (
              <select className="select" value={String(d.model ?? "")} onChange={(e) => p.onData("model", e.target.value)}>
                <option value="">{installed("tts").length ? "choose…" : "none set up"}</option>
                {installed("tts").map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            ))}
            {field("voice", "voice", <input className="input" value={String(d.voice ?? "")} placeholder="default" onChange={(e) => p.onData("voice", e.target.value)} />)}
          </>
        )}

        {n.kind === "board" && (
          <>
            {field("tries", "designs at most", <input className="input" type="number" min={1} max={10} value={Number(d.tries ?? 4)} onChange={(e) => p.onData("tries", Number(e.target.value))} />)}
            <label className="row" style={{ gap: 8, fontSize: 12 }}>
              <input type="checkbox" checked={d.ask === true} onChange={(e) => p.onData("ask", e.target.checked)} />
              let me look after each check
            </label>
            {!p.loaded && <span className="dim" style={{ fontSize: 11 }}>needs a loaded chat model</span>}
            {s?.rounds?.map((r, i) => (
              <details key={i} style={{ fontSize: 12 }}>
                <summary className={r.result === "passed" ? undefined : "err"} style={{ cursor: "pointer" }}>design {i + 1}: {ROUND[r.result]}</summary>
                <div className="log selectable" style={{ maxHeight: 160 }}>{r.said ? `${r.said}\n\n` : ""}{r.design}</div>
              </details>
            ))}
            {s?.asking && <Ask key={s.rounds?.length} passed={s.rounds?.[s.rounds.length - 1]?.result === "passed"} onAnswer={p.onAnswer} />}
          </>
        )}

        {s?.status === "running" && !s.asking && <Progress value={s.progress} />}
        {s?.stage && s.status === "running" && <span className="dim mono" style={{ fontSize: 11 }}>{s.stage}</span>}
        {s?.error && <span className="err" style={{ fontSize: 12 }}>{s.error}</span>}
        {s?.output && <Output v={s.output} handoff={p.handoff} big={n.kind === "preview"} />}
      </div>
    </div>
  );
}

const ROUND: Record<Round["result"], string> = { passed: "no errors found", errors: "errors found", unchecked: "could not be checked" };

/** The step in which a person looks at a design before the model goes on. */
function Ask({ passed, onAnswer }: { passed: boolean; onAnswer: (wish: string | null) => void }) {
  const [wish, setWish] = useState("");
  return (
    <div className="col" style={{ gap: 6 }}>
      <textarea className="textarea" rows={2} aria-label="What the model should change" placeholder={passed ? "what should it change?" : "anything else to change? (optional)"} value={wish} onChange={(e) => setWish(e.target.value)} />
      <div className="row wrap" style={{ gap: 6 }}>
        <button className={`btn sm${passed ? "" : " primary"}`} disabled={passed && !wish.trim()} onClick={() => onAnswer(wish)}>{passed ? "change it" : "fix it"}</button>
        <button className={`btn sm${passed ? " primary" : ""}`} onClick={() => onAnswer(null)}>use this one</button>
      </div>
    </div>
  );
}

function Output({ v, handoff, big }: { v: Value; handoff: Handoff; big: boolean }) {
  if (v.type === "text") return <div className="log selectable" style={{ maxHeight: big ? 220 : 90 }}>{v.value}</div>;
  if (v.type === "image") return <img src={fileUrl(v.value)} style={{ width: "100%", maxHeight: big ? 220 : 110, objectFit: "contain", border: "1px solid var(--border)" }} />;
  if (v.type === "audio") return <audio controls src={fileUrl(v.value)} style={{ width: "100%", height: 32 }} />;
  if (v.type === "mesh") return (
    <div className="col" style={{ gap: 6 }}>
      <span className="chip ok truncate">{v.value.split(/[\\/]/).pop()}</span>
      <button className="btn primary sm" onClick={() => handoff.openMesh(v.value)}>open in 3d editor</button>
    </div>
  );
  return null;
}
