// The ArcFlare coding agent, inside the app.
//
// The same Agent the CLI runs (arcflare/lib/agent): same system prompt, tools,
// skills, MCP servers and trust gate for a folder's own MCP config. What this
// file adds is what a window needs instead of a terminal: a transcript kept in
// the main process (so leaving the screen loses nothing), approvals answered
// by buttons, and a stop button.
//
// One session per folder, and one for each project thread that has its turn
// (projects.js). Only one turn runs at a time across sessions — they
// share one model on one GPU anyway.

const fs = require("fs");
const http = require("http");
const path = require("path");

const { Agent } = require("arcflare/lib/agent/agent");
const run = require("arcflare/lib/agent/run");
const skillsmod = require("arcflare/lib/agent/skills");
const trust = require("arcflare/lib/agent/trust");
const models = require("arcflare/lib/models");
let arcproof = null;
try { arcproof = require("arcflare/lib/arcproof"); } catch { /* older engine */ }

const MAX_TOOL_OUT = 6000;   // characters of a tool result kept for the screen
const MAX_ITEMS = 600;       // transcript entries kept per session
const MAX_COMMAND = 20000;   // characters of a command shown on an approval card
const KIND_LABEL = { bash: "shell commands", write: "file changes", mcp: "MCP calls" };

// Line diffs for write previews; older engines don't have the helper.
let diffmod = null;
try { diffmod = require("arcflare/lib/agent/diff"); } catch { /* older engine */ }

/** What an approval card shows: the whole command, a diff, or the call. */
function preview(kind, detail, call) {
  if (call && kind === "bash") {
    const cmd = String(call.command ?? detail ?? "");
    return { type: "command", text: cmd.slice(0, MAX_COMMAND), more: Math.max(0, cmd.length - MAX_COMMAND), cwd: call.cwd || null };
  }
  if (call && kind === "write" && diffmod) {
    if (call.isNew) {
      const lines = diffmod.splitLines(call.newText);
      return {
        type: "diff", file: call.rel || call.path, isNew: true, del: 0, add: lines.length,
        rows: [...lines.slice(0, 40).map((t) => ({ sign: "+", text: t })),
          ...(lines.length > 40 ? [{ sign: "…", text: `${lines.length - 40} more lines` }] : [])],
      };
    }
    const rows = diffmod.lineDiff(call.oldText, call.newText);
    const { del, add } = diffmod.diffStat(rows);
    return { type: "diff", file: call.rel || call.path, isNew: false, del, add, rows: diffmod.capRows(rows, 80) };
  }
  if (call && kind === "mcp") {
    let text = "";
    try { text = JSON.stringify(call.args || {}, null, 2); } catch { text = String(detail); }
    return { type: "call", name: call.name || "", text: text.slice(0, 8000) };
  }
  return { type: "text", text: String(detail ?? "").slice(0, 8000) };
}

// ------------------------------------------------------------------ stop ----
//
// Fallback for engines without Agent.abort(): its model requests go through its own http.Agent to
// /v1/chat/completions, so they can be recognised here and destroyed: that
// rejects the stream, and the Agent's loop ends the turn through its normal
// error path. Requests made by the Chat screen carry no `agent` option and are
// never touched.
const inflight = new Set();
let tracking = 0;
const origRequest = http.request;
http.request = function patchedRequest(...args) {
  const req = origRequest.apply(this, args);
  const o = args[0];
  if (tracking > 0 && o && typeof o === "object" && o.agent && o.path === "/v1/chat/completions") {
    inflight.add(req);
    req.on("close", () => inflight.delete(req));
  }
  return req;
};

// --------------------------------------------------------------- helpers ----

function gitBranch(dir) {
  try {
    const head = fs.readFileSync(path.join(dir, ".git", "HEAD"), "utf8").trim();
    const m = /^ref: refs\/heads\/(.+)$/.exec(head);
    return m ? m[1] : head.slice(0, 8);
  } catch { return null; }
}

/** The machine server, started through this same executable in Node mode. */
function machineServer(parts = null) {
  let bin = require.resolve("arcflare/bin/arcflare-mcp.js");
  const unpacked = bin.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  if (unpacked !== bin && fs.existsSync(unpacked)) bin = unpacked;
  return { command: process.execPath, args: [bin, ...(parts ? ["--only", parts.join(",")] : [])], env: { ELECTRON_RUN_AS_NODE: "1" } };
}

/**
 * Which parts of ArcFlare's server a session gets, from its three switches:
 * null for all of it, a list for some, [] for none. An engine from before the
 * switches existed knows only the first one.
 */
function serverParts(s) {
  if (typeof run.serverParts === "function") return run.serverParts({ machine: s.machine, desktop: s.desktop, web: s.web });
  return s.machine ? null : [];
}

function summarize(args) {
  const a = args || {};
  let d = a.path || a.pattern || a.command || a.name || a.query || a.tool || a.url || "";
  if (typeof d !== "string") d = JSON.stringify(d);
  return String(d).slice(0, 200);
}

const id = () => Math.random().toString(36).slice(2, 10);

// --------------------------------------------------------------- sessions ----

module.exports = function createAgents(eng) {
  const sessions = new Map(); // sessionId -> session
  let running = null;         // sessionId with a turn in flight

  const emit = (ch, p) => eng.bus.emit(ch, p);

  function publicSession(s) {
    return {
      sessionId: s.id, folder: s.folder, branch: gitBranch(s.folder), model: s.modelName,
      auto: s.auto, machine: s.machine, desktop: s.desktop, web: s.web, arc: s.arcName || null,
      switches: typeof run.serverParts === "function",
      busy: running === s.id, stopping: !!s.stopping,
      notes: s.notes, stats: s.stats, items: s.items,
    };
  }
  const pushStatus = (s) => emit("agent:status", {
    sessionId: s.id, busy: running === s.id, stopping: !!s.stopping, auto: s.auto, stats: s.stats, model: s.modelName,
  });

  function upsert(s, item) {
    const i = s.items.findIndex((x) => x.id === item.id);
    if (i >= 0) s.items[i] = item; else s.items.push(item);
    if (s.items.length > MAX_ITEMS) s.items.splice(0, s.items.length - MAX_ITEMS);
    emit("agent:item", { sessionId: s.id, item });
  }

  /** The last assistant entry of the turn in progress, made if needed. */
  function assistantItem(s) {
    const last = s.items[s.items.length - 1];
    if (last && last.kind === "assistant" && !last.done) return last;
    const item = { id: id(), kind: "assistant", content: "", reasoning: "", done: false };
    upsert(s, item);
    return item;
  }

  function onEvent(s, ev) {
    switch (ev.type) {
      case "content":
      case "reasoning": {
        if (s.stopping) return;
        const item = assistantItem(s);
        if (ev.type === "content") item.content += ev.text; else item.reasoning += ev.text;
        emit("agent:delta", { sessionId: s.id, itemId: item.id, kind: ev.type, text: ev.text });
        return;
      }
      case "tool": {
        const last = s.items[s.items.length - 1];
        if (last && last.kind === "assistant" && !last.done) { last.done = true; upsert(s, last); }
        let args = "";
        try { args = JSON.stringify(ev.args || {}, null, 2).slice(0, 4000); } catch { /* unserialisable */ }
        upsert(s, { id: id(), kind: "tool", name: ev.name, detail: summarize(ev.args), args, out: null, state: "running" });
        return;
      }
      case "tool_result": {
        const item = [...s.items].reverse().find((x) => x.kind === "tool" && x.name === ev.name && x.state === "running");
        if (!item) return;
        const out = String(ev.out ?? "");
        item.out = out.length > MAX_TOOL_OUT ? out.slice(0, MAX_TOOL_OUT) + `\n… (${out.length - MAX_TOOL_OUT} more characters)` : out;
        item.state = out.startsWith("ERROR") ? "error" : out.startsWith("SKIPPED") ? "skipped" : "done";
        upsert(s, item);
        return;
      }
      case "compact":
        upsert(s, { id: id(), kind: "note", text: `context compacted (${ev.actions.length} change${ev.actions.length === 1 ? "" : "s"}) to stay inside the window` });
        return;
      case "error":
        // A stop shows up here as the destroyed request; say it plainly.
        upsert(s, s.stopping
          ? { id: id(), kind: "note", text: "stopped" }
          : { id: id(), kind: "error", text: /^stopped after 0 steps/.test(ev.text) ? "stopped" : ev.text });
        return;
      case "done": {
        const last = s.items[s.items.length - 1];
        if (last && last.kind === "assistant" && !last.done) { last.done = true; upsert(s, last); }
        return;
      }
    }
  }

  /**
   * The approver the Agent's tools call. The question is attached to the tool
   * card that asked it (the Agent announces a tool, then asks), with the whole
   * command, the diff a write makes, or the MCP call; buttons answer it.
   * `call` is the structured tool call from engines that pass one.
   */
  function approver(s) {
    return (kind, detail, call) => {
      if (s.auto || s.allowKinds.has(kind)) return Promise.resolve(true);
      if (s.stopping) return Promise.resolve(false);
      const approval = { id: id(), what: kind, state: "pending", preview: preview(kind, detail, call), canEdit: kind === "bash" && !!diffmod };
      const tool = [...s.items].reverse().find((x) => x.kind === "tool" && x.state === "running" && !x.approval);
      let item;
      if (tool) { tool.approval = approval; item = tool; }
      else item = { id: approval.id, kind: "approval", what: kind, detail: String(detail).slice(0, 4000), state: "pending", approval };
      upsert(s, item);
      return new Promise((resolve) => s.pending.set(approval.id, { item, approval, resolve }));
    };
  }

  function settle(s, p, state, value) {
    p.approval.state = state;
    if (p.item.kind === "approval") p.item.state = state;
    upsert(s, p.item);
    p.resolve(value);
  }

  function settleApprovals(s, allow) {
    for (const [, p] of s.pending) settle(s, p, allow ? "allowed" : "denied", allow);
    s.pending.clear();
  }

  /** What an agent's instructions were made for. When it is not the same any more, the agent is made again and keeps the conversation. */
  const keyOf = (m, arc) => ({ model: `${m.port}|${m.servedId}|${m.ctx}|${arc ? arc.id : ""}`, arcproof: !!(arcproof && arcproof.active()) });

  async function build(s) {
    const m = await eng.ensureChatModel();
    const meta = (() => { try { const mod = models.resolve(models.discover({ meta: true }), m.id); return mod ? models.loadMeta(mod) || {} : {}; } catch { return {}; } })();

    const { cfg: mcpCfg, gate } = run.resolveMcpConfig(s.folder, { machine: false });
    const parts = serverParts(s);
    if ((parts === null || parts.length) && !(mcpCfg.servers && mcpCfg.servers.arcflare)) {
      mcpCfg.servers = { arcflare: machineServer(parts), ...(mcpCfg.servers || {}) };
    }
    // The Arc chosen in Models, if any: its instructions lead the system prompt.
    const arc = eng.activeArc ? eng.activeArc() : null;
    s.arcName = arc ? arc.name : null;
    s.notes = [];
    const withheld = trust.explain(gate);
    if (withheld) s.notes.push(withheld);
    const skills = skillsmod.discover(s.folder);
    if (skills.length) s.notes.push(`${skills.length} skill${skills.length === 1 ? "" : "s"}: ${skills.map((k) => k.name).slice(0, 6).join(", ")}`);
    const { reg, results } = await run.connectMcp(mcpCfg);
    // Closed while its servers were starting: stop them, or they outlive the session.
    if (!sessions.has(s.id)) { reg.stopAll(); throw new Error("the agent session was closed"); }
    for (const r of results) s.notes.push(r.ok ? `mcp ${r.name}: ${r.tools} tools` : `mcp ${r.name}: ${r.error}`);
    if (s.reg) s.reg.stopAll();
    s.reg = reg;

    const previous = s.agent ? s.agent.messages.slice(1) : s.history;
    s.agent = new Agent({
      port: m.port, model: m.servedId, cwd: s.folder,
      mcp: reg.all().length ? reg : null,
      skills, nCtx: m.ctx, maxSteps: 40,
      // What the model file declares wins over the Arc's general setting.
      sampling: arc ? { ...(arc.sampling || {}), ...(meta.sampling || {}) } : meta.sampling || null,
      systemPrompt: arc ? eng.arcs.compose(arc, { surface: "agent", nCtx: m.ctx }) : undefined,
      approve: approver(s),
      onEvent: (ev) => onEvent(s, ev),
    });
    // A model reload keeps the conversation; the system prompt is the same.
    if (previous.length) s.agent.messages.push(...previous);
    // Refuse any tool the model asks for after Stop was pressed.
    const exec = s.agent.execute;
    s.agent.execute = (name, args) => (s.stopping ? Promise.resolve("ERROR: stopped by the user") : exec(name, args));
    s.modelKey = keyOf(m, arc);
    s.modelName = m.name || m.id;
  }

  async function open(folder, opts = {}) {
    const dir = path.resolve(String(folder || ""));
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error("pick a folder");
    const existing = opts.own ? null : [...sessions.values()].find((s) => s.folder === dir && !s.own);
    const same = (k) => opts[k] === undefined || opts[k] === existing[k];
    if (existing && same("machine") && same("desktop") && same("web")) return publicSession(existing);
    if (existing) dispose(existing.id);
    const s = {
      id: id(), folder: dir, machine: opts.machine !== false,
      // Desktop control follows the machine tools unless it has its own answer; the web is on unless turned off.
      desktop: typeof opts.desktop === "boolean" ? opts.desktop : opts.machine !== false,
      web: opts.web !== false,
      // A project thread: its session is its own, goes on from what was said, and remembers what was allowed in it.
      own: !!opts.own, history: opts.history || [],
      auto: false, allowKinds: opts.allowKinds || new Set(),
      agent: null, reg: null, items: [], pending: new Map(), notes: [], stopping: false,
      stats: null, modelKey: null, modelName: null,
    };
    sessions.set(s.id, s);
    return publicSession(s);
  }

  function get(sessionId) {
    const s = sessions.get(sessionId);
    if (!s) throw new Error("that agent session is gone — open the folder again");
    return s;
  }

  async function send(sessionId, text) {
    const s = get(sessionId);
    const body = String(text || "").trim();
    if (!body) throw new Error("empty message");
    if (running) throw new Error(running === s.id ? "a turn is already running" : "another folder's agent or a project thread is working — wait or stop it");
    running = s.id;
    s.stopping = false;
    upsert(s, { id: id(), kind: "user", text: body });
    pushStatus(s);
    tracking++;
    try {
      const m = await eng.ensureChatModel();
      const arcNow = eng.activeArc ? eng.activeArc() : null;
      const key = keyOf(m, arcNow);
      if (!s.agent || s.modelKey.model !== key.model || s.modelKey.arcproof !== key.arcproof) {
        upsert(s, { id: id(), kind: "note", text: !s.agent ? "starting the agent…" : s.modelKey.model !== key.model ? "the model changed — reconnecting, the conversation is kept"
          : `ArcProof is ${key.arcproof ? "here now" : "no longer here"} — the agent starts again, the conversation is kept` });
        await build(s);
      }
      // Stop pressed while the model was (re)loading or the session starting:
      // end here, before anything is generated.
      if (s.stopping) {
        upsert(s, { id: id(), kind: "note", text: "stopped" });
        s.agent.messages.push({ role: "user", content: body }, { role: "assistant", content: "[stopped by the user]" });
        return { ok: false, stats: null };
      }
      const t0 = Date.now();
      // The Agent's stats add up over the session; this turn is the difference.
      const before = { steps: s.agent.stats.steps, toolCalls: s.agent.stats.toolCalls, tps: s.agent.stats.tps.length };
      const r = await s.agent.send(body);
      const st = s.agent.stats;
      const tpsList = st.tps.slice(before.tps);
      const tps = tpsList.length ? tpsList.reduce((a, b) => a + b, 0) / tpsList.length : null;
      s.stats = {
        steps: st.steps - before.steps, toolCalls: st.toolCalls - before.toolCalls,
        tokPerSec: tps ? Math.round(tps * 10) / 10 : null, seconds: Math.round((Date.now() - t0) / 100) / 10,
      };
      // A stopped turn leaves the question unanswered in the history; record
      // what was said so far, so the next turn alternates user/assistant.
      const msgs = s.agent.messages;
      if (s.stopping && msgs.length && msgs[msgs.length - 1].role !== "assistant") {
        // Only this turn's words: the entries after the question just asked.
        const lastUser = s.items.map((x) => x.kind).lastIndexOf("user");
        const said = s.items.slice(lastUser + 1).filter((x) => x.kind === "assistant").map((x) => x.content).join("\n\n");
        msgs.push({ role: "assistant", content: (said ? said + "\n\n" : "") + "[stopped by the user]" });
      }
      return { ok: !!(r && r.ok), stats: s.stats };
    } catch (e) {
      upsert(s, { id: id(), kind: "error", text: e.message });
      throw e;
    } finally {
      tracking--;
      settleApprovals(s, false);
      const last = s.items[s.items.length - 1];
      if (last && last.kind === "assistant" && !last.done) { last.done = true; upsert(s, last); }
      if (s.agent) s.agent.maxSteps = 40;
      s.stopping = false;
      running = null;
      pushStatus(s);
    }
  }

  function stop(sessionId) {
    const s = get(sessionId);
    if (running !== s.id) return false;
    s.stopping = true;
    if (s.agent) s.agent.maxSteps = 0;   // no further model calls this turn
    settleApprovals(s, false);
    // Engines with Agent.abort() stop the model stream and any running shell
    // command (with its children). Older engines: destroy the request instead.
    if (s.agent && typeof s.agent.abort === "function") s.agent.abort();
    else for (const req of inflight) req.destroy(new Error("stopped"));
    pushStatus(s);
    return true;
  }

  /**
   * An answer from a card. `d` is a decision — { action: allow | deny | skip |
   * edit, session?, command?, reason? } — or, from older screens, a boolean
   * with `always` meaning "for this session".
   */
  function answer(sessionId, approvalId, d, always) {
    const s = get(sessionId);
    const p = s.pending.get(approvalId);
    if (!p) return false;
    s.pending.delete(approvalId);
    const dec = typeof d === "object" && d ? d : { action: d ? "allow" : "deny", session: !!always };
    const kind = p.approval.what;
    // An older engine only knows true/false, and would treat any object as "yes": there, skip and edit must be a
    // plain no, or "skip" would run the command. Engines with structured answers ship lib/agent/diff (diffmod).
    if (!diffmod && (dec.action === "skip" || dec.action === "edit")) {
      settle(s, p, "denied", false);
      return true;
    }
    switch (dec.action) {
      case "allow":
        if (dec.session) s.allowKinds.add(kind);
        settle(s, p, dec.session ? `allowed ${KIND_LABEL[kind] || kind} for this session` : "allowed", true);
        break;
      case "edit": {
        const command = String(dec.command || "").trim();
        if (!command) { settle(s, p, "skipped", { action: "skip" }); break; }
        p.approval.ran = command;
        settle(s, p, "edited, then ran", { action: "edit", command });
        break;
      }
      case "skip":
        p.approval.reason = dec.reason ? String(dec.reason).slice(0, 500) : undefined;
        settle(s, p, "skipped", { action: "skip", reason: p.approval.reason });
        break;
      default:
        settle(s, p, "denied", false);
    }
    return true;
  }

  function setAuto(sessionId, on) {
    const s = get(sessionId);
    s.auto = !!on;
    if (s.auto) settleApprovals(s, true);
    pushStatus(s);
    return s.auto;
  }

  /** Forget the conversation (and restart the session's MCP servers on next use). */
  function clear(sessionId) {
    const s = get(sessionId);
    if (running === s.id) throw new Error("stop the turn first");
    if (s.reg) s.reg.stopAll();
    s.reg = null; s.agent = null; s.items = []; s.stats = null; s.allowKinds = new Set(); s.modelKey = null; s.history = [];
    pushStatus(s);
    return publicSession(s);
  }

  function dispose(sessionId) {
    const s = sessions.get(sessionId);
    if (!s) return;
    if (running === s.id) stop(s.id);
    if (s.reg) s.reg.stopAll();
    sessions.delete(sessionId);
  }

  return {
    open,
    state: (sessionId) => publicSession(get(sessionId)),
    busy: () => running !== null,
    /** The sessions of the agent screen. */
    list: () => [...sessions.values()].filter((s) => !s.own).map((s) => ({ sessionId: s.id, folder: s.folder, busy: running === s.id })),
    send, stop, answer, setAuto, clear, close: dispose,
    /** `threads` false: only the sessions of the agent screen. */
    shutdown: ({ threads = true } = {}) => { for (const s of [...sessions.values()]) if (threads || !s.own) dispose(s.id); },
  };
};
