// Projects: one place for a piece of work, with a main chat and a thread for
// every message posted in it.
//
// A graphics card runs one model at a time, so threads take turns: the one that
// has waited longest goes next. The line is kept here, not in the page, so it
// goes on while another screen is open. In a project with a folder a thread is
// the coding agent (agent.js); without one it is a plain chat.
//
// Everything is in one file. The page gets a whole thread whenever it changes,
// so it never has to put pieces of a reply together.

const fs = require("fs");
const path = require("path");

const MARKS = ["good", "not right", "come back to this"];
const TOLD = ["good", "not right"]; // the other one is a reminder for the user, not for the model
const MAX_TEXT = 100000;  // characters of one message
const MAX_STEPS = 80;     // what the agent did for one reply, as it is kept
const MAX_OUT = 1500;     // characters of a tool's answer, as it is kept
const SYSTEM = "You are a helpful assistant running locally on the user's own computer. Be clear and concise. Start with the answer.";

const newId = () => Math.random().toString(36).slice(2, 12);
const clean = (v, max) => String(v ?? "").trim().slice(0, max);

/** The thread as the model reads it: one message a turn, with what the user marked on the answer before it. */
function conversation(thread) {
  const out = [];
  let marks = [];
  for (const m of thread.messages) {
    if (m.role === "model") {
      if (m.text) out.push({ role: "assistant", content: m.text });
      marks = m.marks.filter((k) => TOLD.includes(k));
      continue;
    }
    const last = out[out.length - 1];
    if (last && last.role === "user") last.content += `\n\n${m.text}`;
    else out.push({ role: "user", content: marks.length ? `[I marked your last answer: ${marks.join(", ")}]\n\n${m.text}` : m.text });
    marks = [];
  }
  return out;
}

/** What is kept of the agent's steps: enough to see what it did, not every byte it read. */
const keep = (items) => items.filter((i) => i.kind !== "user").slice(-MAX_STEPS).map((i) => ({
  ...i,
  ...(i.kind === "assistant" ? { reasoning: "" } : {}),
  ...(i.kind === "tool" ? { args: "", out: i.out && i.out.length > MAX_OUT ? i.out.slice(0, MAX_OUT) + "\n…" : i.out } : {}),
  ...(i.approval ? { approval: { ...i.approval, preview: undefined } } : {}),
}));

module.exports = function createProjects(eng, agents, { file, tools }) {
  let current = null;         // { project, thread, reply, sessionId, requestId, stopped } while a thread has its turn
  let hold = null;            // why nobody gets a turn: no model, for example
  let closed = false;
  const allowed = new Map();  // thread id -> the kinds of tool calls that were allowed for it, until the app closes
  const projects = load();

  function load() {
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
    try {
      const all = JSON.parse(text).projects;
      // What was under way or waiting when the app closed does not start by itself: that would load a model unasked.
      for (const t of all.flatMap((p) => p.threads)) if (t.state === "working" || t.state === "waiting") halt(t, "ArcFlare was closed before this was finished");
      return all;
    } catch {
      fs.renameSync(file, `${file}.broken-${Date.now()}`); // kept, never written over
      return [];
    }
  }

  function halt(t, why) { t.state = "stopped"; t.note = why; }

  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ projects }));
    fs.renameSync(`${file}.tmp`, file);
  }

  const project = (pid) => projects.find((p) => p.id === pid) || fail("that project is gone");
  const thread = (pid, tid) => project(pid).threads.find((t) => t.id === tid) || fail("that thread is gone");
  function fail(text) { throw new Error(text); }

  /** The agent's entries of the turn in progress. */
  function liveItems() {
    try { return agents.state(current.sessionId).items.filter((i) => i.kind !== "user"); } catch { return []; }
  }

  function show(t) {
    if (!current || current.thread !== t) return { ...t, asks: false };
    const items = current.sessionId ? liveItems() : [];
    return {
      ...t,
      asks: items.some((i) => i.approval && i.approval.state === "pending"),
      messages: t.messages.map((m) => (m === current.reply && current.sessionId ? { ...m, items } : m)),
    };
  }
  const list = () => ({ hold, projects: projects.map((p) => ({ ...p, threads: p.threads.map(show) })) });
  const push = (p, t) => eng.bus.emit("project:thread", { projectId: p.id, hold, thread: show(t) });
  function changed(p, t) { save(); push(p, t); }

  // A reply arrives a token at a time; the page gets it a few times a second.
  let timer = null;
  function soon() {
    if (timer) return;
    timer = setTimeout(() => { timer = null; if (current) push(current.project, current.thread); }, 120);
  }
  eng.bus.on("chat:delta", (d) => {
    if (!current || d.requestId !== current.requestId) return;
    if (d.kind === "content") { current.reply.text += d.text; soon(); }
  });
  for (const ev of ["agent:item", "agent:delta"]) eng.bus.on(ev, (e) => { if (current && e.sessionId === current.sessionId) soon(); });
  // The moments somebody can have a turn again: a model is loaded, the agent screen is done, a studio job gave the card back.
  eng.bus.on("model:loaded", () => { void pump(); });
  eng.bus.on("agent:status", (s) => { if (!s.busy) void pump(); });
  eng.bus.on("job:update", (j) => { if (j.state !== "running") void pump(); });

  /** The studio took the card from the chat model and is not done with it. */
  const studioHasCard = () => eng.state.freedForStudio && eng.jobs().some((j) => j.state === "running" && ["3d", "tts", "video", "image"].includes(j.kind));

  function next() {
    let best = null;
    for (const p of projects) for (const t of p.threads) if (t.state === "waiting" && (!best || t.queued < best.thread.queued)) best = { project: p, thread: t };
    return best;
  }

  let choosing = false;
  async function pump() {
    if (current || choosing || closed) return;
    const first = next();
    if (!first) return;
    const wait = studioHasCard() ? "The studio is using the graphics card. Threads go on when it is done."
      : first.project.folder && agents.busy() ? "The agent screen is using the model. Threads go on when it is done." : null;
    choosing = true;
    try {
      if (!wait) await eng.ensureChatModel();
      hold = wait;
    } catch (e) {
      hold = /no model loaded/.test(e.message) ? "No model is loaded. Load one under Models, and the threads start." : e.message;
    } finally { choosing = false; }
    // Loading a model takes a while: what waited may be stopped or gone by now.
    const turn = next();
    if (!turn || closed) return;
    if (hold) { push(turn.project, turn.thread); return; }
    if (turn.project.folder && agents.busy()) return void pump();
    await run(turn);
    void pump();
  }

  async function run({ project: p, thread: t }) {
    const reply = { id: newId(), role: "model", text: "", at: Date.now(), marks: [] };
    const talk = conversation(t);
    t.messages.push(reply);
    t.state = "working";
    t.note = null;
    current = { project: p, thread: t, reply, sessionId: null, requestId: null, stopped: false };
    const mine = current;
    let error = null;
    try {
      changed(p, t);
      if (p.folder) await askAgent(mine, talk);
      else {
        mine.requestId = `project-${reply.id}`;
        const r = await eng.chat(mine.requestId, { messages: [{ role: "system", content: [SYSTEM, about(p)].filter(Boolean).join("\n\n") }, ...talk] });
        reply.text = r.text;
        reply.tokPerSec = r.tokPerSec;
        if (r.use && r.use.dropped) reply.dropped = r.use.dropped;
        if (!r.text.trim()) throw new Error("the model gave no answer");
      }
    } catch (e) { error = e.message; }
    if (mine.sessionId) reply.items = keep(liveItems());
    if (mine.stopped || error) reply.cut = true;
    current = null;
    if (mine.sessionId) agents.close(mine.sessionId);
    if (mine.stopped) halt(t, mine.stopped);
    else if (error) { t.state = "failed"; t.note = error; }
    // Something was added while the model was writing: back in line for it.
    else if (t.messages[t.messages.length - 1] !== reply) enqueue(t);
    else t.state = "answered";
    if (!mine.stopped) t.seen = false;
    // A project that was removed meanwhile is not shown again.
    if (projects.includes(p)) { try { changed(p, t); } catch (e) { console.error("[projects] not saved:", e.message); push(p, t); } }
  }

  const about = (p) => (p.about ? `About this project, from the user:\n${p.about}` : "");

  /** One turn of the coding agent. Its session ends with the turn, so waiting threads hold no tool servers. */
  async function askAgent(mine, talk) {
    const { project: p, thread: t, reply } = mine;
    if (!allowed.has(t.id)) allowed.set(t.id, new Set());
    const question = talk.pop();
    const s = await agents.open(p.folder, { ...tools(), own: true, history: talk, allowKinds: allowed.get(t.id) });
    mine.sessionId = s.sessionId;
    if (mine.stopped) return;
    await agents.send(s.sessionId, [about(p), question.content].filter(Boolean).join("\n\n"));
    const items = liveItems();
    const last = items[items.length - 1];
    if (last && last.kind === "error") throw new Error(last.text);
    const answer = [...items].reverse().find((i) => i.kind === "assistant" && i.content.trim());
    if (answer) reply.text = answer.content;
    else if (!mine.stopped) throw new Error("the model gave no answer");
  }

  // Counts up, so two messages in the same millisecond keep their order.
  let line = Date.now();
  function enqueue(t) { t.state = "waiting"; t.note = null; t.done = false; t.queued = ++line; }

  function add(p, t, text) {
    const body = String(text ?? "").trim() || fail("empty message");
    if (body.length > MAX_TEXT) fail(`that is too long for one message: the limit is ${MAX_TEXT.toLocaleString("en")} characters`);
    if (!p.threads.includes(t)) p.threads.push(t);
    t.messages.push({ id: newId(), role: "user", text: body, at: Date.now() });
    if (t.state !== "waiting" && t.state !== "working") enqueue(t); // one that waits keeps its place
    t.done = false;
    changed(p, t);
    void pump();
    return show(t);
  }

  return {
    list,
    /** Make a project (no id) or change one. main.js has checked the folder. */
    save(pid, { name, about: text, folder }) {
      const title = clean(name, 80) || fail("give the project a name");
      const p = pid ? project(pid) : { id: newId(), created: Date.now(), threads: [] };
      if (pid && (folder || null) !== p.folder && current && current.project === p) fail("wait for the thread that is working, or stop it, before you change the folder");
      Object.assign(p, { name: title, about: clean(text, 8000), folder: folder || null });
      if (!pid) projects.unshift(p);
      save();
      return p.id;
    },
    remove(pid) {
      const p = project(pid);
      projects.splice(projects.indexOf(p), 1);
      if (current && current.project === p) halted(current, "removed");
      save();
    },
    post(pid, text) {
      return add(project(pid), { id: newId(), state: "new", queued: 0, note: null, seen: true, done: false, messages: [] }, text);
    },
    reply: (pid, tid, text) => add(project(pid), thread(pid, tid), text),
    /** Put a mark on an answer, or take it off. The model reads it with the next message. */
    mark(pid, tid, mid, mark) {
      if (!MARKS.includes(mark)) fail("unknown mark");
      const t = thread(pid, tid);
      const m = t.messages.find((x) => x.id === mid && x.role === "model") || fail("that answer is gone");
      m.marks = m.marks.includes(mark) ? m.marks.filter((x) => x !== mark) : [...m.marks, mark];
      changed(project(pid), t);
    },
    seen(pid, tid) { const t = thread(pid, tid); if (!t.seen) { t.seen = true; changed(project(pid), t); } },
    done(pid, tid, on) {
      const t = thread(pid, tid);
      if (on && (t.state === "working" || t.state === "waiting")) fail("stop the thread first");
      t.done = !!on;
      changed(project(pid), t);
    },
    stop(pid, tid) {
      const t = thread(pid, tid);
      if (current && current.thread === t) halted(current, "You stopped this.");
      else if (t.state === "waiting") { halt(t, "You stopped this before its turn."); changed(project(pid), t); }
    },
    /** Answer again: the last answer makes room for a new one. */
    again(pid, tid) {
      const t = thread(pid, tid);
      if (t.state === "working" || t.state === "waiting") return;
      // Only an answer that is the last word, or was cut off: one that later messages build on stays.
      const i = t.messages.map((m) => m.role).lastIndexOf("model");
      if (i >= 0 && (i === t.messages.length - 1 || t.messages[i].cut)) t.messages.splice(i, 1);
      enqueue(t);
      changed(project(pid), t);
      void pump();
    },
    answer(pid, tid, approvalId, decision) {
      if (!current || current.thread !== thread(pid, tid) || !current.sessionId) return false;
      return agents.answer(current.sessionId, approvalId, decision);
    },
    shutdown() {
      closed = true;
      if (current) halted(current, "ArcFlare was closed before this was finished");
      for (const p of projects) for (const t of p.threads) if (t.state === "waiting") halt(t, "ArcFlare was closed before its turn");
      if (projects.length) save();
    },
    reopen() { closed = false; },
  };

  function halted(c, why) {
    c.stopped = why;
    if (c.requestId) eng.stopChat(c.requestId);
    if (c.sessionId) agents.stop(c.sessionId);
  }
};
module.exports.conversation = conversation;
