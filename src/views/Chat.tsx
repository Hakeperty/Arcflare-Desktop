// Chat with the model on your GPU. Conversations are kept in this window's
// storage; the model, the prompt and the replies never leave the machine.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, arcproof, on, rc, uid, type ChatMessage, type ContextUse, type LoadedModel, type LocalModel, type ModelProgress, type RcStatus, type RcTurnEvent, type SystemInfo } from "../lib/api";
import { Markdown } from "../ui/md";
import { ArcProofTip } from "../ui/ArcProof";
import { Meter, Progress, fmtCtx, EmptyState, pressable } from "../ui/kit";
import { progressText, type View } from "../App";
import { Term } from "../ui/Term";
import { createBatcher, createSpeedMeter } from "../lib/stream";
import { startersFor } from "../lib/starters";
import { currentUse } from "../lib/contextUse";
import { decode, fileProblem, matches, toMarkdown, withFiles, type ChatFile } from "../lib/chat";

type Turn = ChatMessage & { id: string; files?: ChatFile[]; reasoning?: string; tokPerSec?: number | null; use?: ContextUse; error?: string };
type Convo = { id: string; title: string; system: string; turns: Turn[]; created: number };

const STORE = "arcflare.chats";
const DEFAULT_SYSTEM = "You are a helpful assistant running locally on the user's own computer. Be clear and concise.";

function loadConvos(): Convo[] {
  try { const v = JSON.parse(localStorage.getItem(STORE) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
function saveConvos(c: Convo[]) {
  const keep = c.slice(0, 100);
  try { localStorage.setItem(STORE, JSON.stringify(keep)); } catch {
    // Storage is full (about 5 million characters): the chats matter more than their copies of attached files. The names stay, so the reader sees what was there.
    const slim = keep.map((x) => ({ ...x, turns: x.turns.map(({ files, ...t }) => (files ? { ...t, content: `[${files.map((f) => f.name).join(", ")}] ${t.content}`.trim() } : t)) }));
    try { localStorage.setItem(STORE, JSON.stringify(slim)); } catch { /* storage blocked */ }
  }
}
const newConvo = (): Convo => ({ id: uid(), title: "New chat", system: DEFAULT_SYSTEM, turns: [], created: Date.now() });

export function Chat({ active, loaded, progress, go, remote, phoneChat, openPhone, info, openSetup }: {
  /** False while another screen is showing (this one stays mounted, hidden). */
  active: boolean;
  loaded: LoadedModel | null; progress: ModelProgress | null; go: (v: View) => void;
  remote: RcStatus | null; phoneChat: number; openPhone: () => void;
  info: SystemInfo | null; openSetup: () => void;
}) {
  const [phoneMode, setPhoneMode] = useState(phoneChat > 0);
  useEffect(() => { if (phoneChat > 0) setPhoneMode(true); }, [phoneChat]);
  const [convos, setConvos] = useState<Convo[]>(() => { const c = loadConvos(); return c.length ? c : [newConvo()]; });
  const [activeId, setActiveId] = useState(() => convos[0].id);
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<ChatFile[]>([]);
  const [fileErr, setFileErr] = useState("");
  const [editing, setEditing] = useState<string | null>(null); // the id of the question being edited
  const [query, setQuery] = useState("");
  const filePicker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null); // requestId while streaming
  const [tip, setTip] = useState(false); // once: ArcProof can be installed
  const [models, setModels] = useState<LocalModel[]>([]);
  const [pick, setPick] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [showSystem, setShowSystem] = useState(false);
  // The Arc in use, by name. Its instructions are added in the main process and never come here.
  const [arcName, setArcName] = useState<string | null>(null);
  useEffect(() => {
    api.arcs().then((l) => setArcName(l.arcs.find((a) => a.id === l.active)?.name ?? null)).catch(() => setArcName(null));
  }, [loaded?.id]);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const convo = convos.find((c) => c.id === activeId) || convos[0];
  // Saving writes every conversation to storage. While a reply streams the state changes many times a
  // second, so the save waits for a quiet moment (and runs at once when the window closes).
  const latest = useRef(convos);
  latest.current = convos;
  useEffect(() => {
    const t = setTimeout(() => saveConvos(convos), busy ? 1500 : 250);
    return () => clearTimeout(t);
  }, [convos, busy]);
  useEffect(() => {
    const now = () => saveConvos(latest.current);
    window.addEventListener("beforeunload", now);
    return () => { window.removeEventListener("beforeunload", now); now(); };
  }, []);
  // Each time the screen is shown: a model downloaded meanwhile should be in the list.
  useEffect(() => {
    if (!active) return;
    api.models().then((m) => { setModels(m); setPick((p) => p || m[0]?.id || ""); }).catch(() => {});
  }, [active]);
  useEffect(() => { if (loaded) setPick(loaded.id); }, [loaded]);

  const patch = (id: string, fn: (c: Convo) => Convo) => setConvos((cs) => cs.map((c) => (c.id === id ? fn(c) : c)));

  // Stream deltas into the last assistant turn of the conversation that asked.
  // Deltas are collected and applied once per frame, not once per token.
  const streaming = useRef<{ requestId: string; convoId: string; turnId: string } | null>(null);
  const meter = useRef(createSpeedMeter());
  const [liveRate, setLiveRate] = useState<{ tps: number | null; tokens: number } | null>(null);
  const batch = useRef(createBatcher((b) => {
    const s = streaming.current;
    if (!s) return;
    patch(s.convoId, (c) => ({
      ...c,
      turns: c.turns.map((t) => (t.id !== s.turnId ? t
        : { ...t, reasoning: b.reasoning ? (t.reasoning || "") + b.reasoning : t.reasoning, content: t.content + b.content })),
    }));
    setLiveRate({ tps: meter.current.rate(), tokens: meter.current.count() });
  }));
  useEffect(() => on("chat:delta", (d: { requestId: string; kind: string; text: string }) => {
    const s = streaming.current;
    if (!s || d.requestId !== s.requestId) return;
    meter.current.tick();
    batch.current.push(d.kind, d.text);
  }), []);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [convo.turns, active]);

  async function send(text: string, history?: Turn[], attached?: ChatFile[]) {
    const body = text.trim();
    if ((!body && !attached?.length) || busy) return;
    const base = history ?? convo.turns;
    const user: Turn = { id: uid(), role: "user", content: body, ...(attached?.length ? { files: attached } : {}) };
    if (body && !attached?.length) arcproof.offer(body).then((yes) => { if (yes) setTip(true); }).catch(() => {});
    const reply: Turn = { id: uid(), role: "assistant", content: "" };
    const turns = [...base, user, reply];
    const title = base.length === 0 ? (body || attached![0].name).slice(0, 48) : convo.title;
    patch(convo.id, (c) => ({ ...c, title, turns }));
    const requestId = uid();
    streaming.current = { requestId, convoId: convo.id, turnId: reply.id };
    meter.current.reset();
    setLiveRate(null);
    stick.current = true;
    setBusy(requestId);
    const messages: ChatMessage[] = [
      ...(convo.system.trim() ? [{ role: "system" as const, content: convo.system }] : []),
      ...[...base, user].map((t) => ({ role: t.role, content: withFiles(t) })),
    ];
    try {
      const r = await api.chat(requestId, { messages });
      batch.current.cancel(); // r.text is the whole reply; a late frame must not add its tail twice
      patch(convo.id, (c) => ({ ...c, turns: c.turns.map((t) => (t.id === reply.id ? { ...t, content: r.text || t.content, tokPerSec: r.tokPerSec, use: r.use } : t)) }));
    } catch (e) {
      const msg = (e as Error).message;
      batch.current.flush(); // keep what had arrived
      patch(convo.id, (c) => ({ ...c, turns: c.turns.map((t) => (t.id === reply.id ? { ...t, error: msg === "stopped" ? undefined : msg } : t)) }));
    } finally {
      streaming.current = null;
      setLiveRate(null);
      setBusy(null);
    }
  }

  function regenerate() {
    const turns = convo.turns;
    const lastUser = [...turns].reverse().find((t) => t.role === "user");
    if (!lastUser) return;
    const idx = turns.lastIndexOf(lastUser);
    send(lastUser.content, turns.slice(0, idx), lastUser.files);
  }

  const editAt = editing ? convo.turns.findIndex((t) => t.id === editing) : -1;
  function submit() {
    if (busy || (!input.trim() && !files.length)) return;
    void send(input, editAt >= 0 ? convo.turns.slice(0, editAt) : undefined, files);
    putBack();
  }
  // Editing borrows the message box: what was being written comes back afterwards.
  const composer = useRef({ input, files, editing });
  composer.current = { input, files, editing };
  const draft = useRef<{ input: string; files: ChatFile[] }>({ input: "", files: [] });
  const putBack = useCallback(() => {
    setInput(draft.current.input); setFiles(draft.current.files); setFileErr(""); setEditing(null);
    draft.current = { input: "", files: [] };
  }, []);
  // Files and an edit belong to the chat they were made in.
  useEffect(() => () => { if (composer.current.editing) putBack(); setFiles([]); setFileErr(""); }, [convo.id, putBack]);
  // Stable, so the turns above a streaming reply are not rendered again.
  const edit = useCallback((t: Turn) => {
    if (!composer.current.editing) draft.current = { input: composer.current.input, files: composer.current.files };
    setEditing(t.id); setInput(t.content); setFiles(t.files ?? []); setFileErr("");
  }, []);

  async function attach(list: FileList) {
    const picked = [...list];
    // Checked by size first: reading a 20 GB model file into the page would end it.
    const big = picked.find((f) => f.size > 1_000_000);
    if (big) { setFileErr(`${big.name} is too large for a message.`); return; }
    try {
      const added = await Promise.all(picked.map(async (f) => ({ name: f.name, text: decode(await f.arrayBuffer()) })));
      const all = [...composer.current.files, ...added];
      const problem = fileProblem(all);
      setFileErr(problem ?? "");
      if (!problem) setFiles(all);
    } catch { setFileErr("That could not be read. Folders cannot be attached."); }
  }

  function saveChat() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toMarkdown(convo)], { type: "text/markdown" }));
    a.download = `${convo.title.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "chat"}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }

  async function loadPicked() {
    if (!pick) return;
    setLoadErr("");
    try { await api.loadModel(pick); } catch (e) { setLoadErr((e as Error).message); }
  }

  const shown = useMemo(() => (query ? convos.filter((c) => matches(c, query)) : convos), [convos, query]);
  const loadingNow = progress && !["loaded", "failed"].includes(progress.stage);
  const picked = useMemo(() => models.find((m) => m.id === pick), [models, pick]);

  return (
    <div className="page flush" style={{ flexDirection: "row" }}>
      {/* conversations */}
      <aside style={{ width: 230, borderRight: "1px solid var(--border)", display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div style={{ padding: 10 }}>
          <button className="btn" style={{ width: "100%" }} onClick={() => { const c = newConvo(); setQuery(""); setConvos((cs) => [c, ...cs]); setActiveId(c.id); setPhoneMode(false); }}>
            + new chat
          </button>
          {(convos.length > 1 || query) && <input className="input" style={{ width: "100%", marginTop: 8 }} type="search" placeholder="search chats" aria-label="Search chats"
            value={query} onChange={(e) => setQuery(e.target.value)} />}
        </div>
        <div style={{ overflowY: "auto", flex: 1 }}>
          <div className={`nav${phoneMode ? " on" : ""}`} style={{ fontSize: 12 }} {...pressable(() => setPhoneMode(true))} title="The conversation your phone sees">
            <span className={`led ${remote?.on ? (remote.connected ? "on" : "busy") : "off"}`} />
            <span className="grow truncate">phone</span>
            {remote?.on && remote.clients > 0 && <span className="dim">{remote.clients}</span>}
          </div>
          {shown.length === 0 && <div className="dim" style={{ padding: "6px 14px", fontSize: 12 }}>No chat has that.</div>}
          {shown.map((c) => (
            <div key={c.id} className={`nav${!phoneMode && c.id === convo.id ? " on" : ""}`} style={{ fontFamily: "var(--sans)", fontSize: 13 }}
              {...pressable(() => { setActiveId(c.id); setPhoneMode(false); })}>
              <span className="grow truncate">{c.title}</span>
              <button className="btn ghost sm" title="Delete this chat" aria-label={`Delete ${c.title}`} onClick={(e) => {
                e.stopPropagation();
                setConvos((cs) => { const rest = cs.filter((x) => x.id !== c.id); if (!rest.length) rest.push(newConvo()); if (c.id === convo.id) setActiveId(rest[0].id); return rest; });
              }}>×</button>
            </div>
          ))}
        </div>
      </aside>

      {phoneMode && <PhoneConversation remote={remote} loaded={loaded} openPhone={openPhone} />}

      {/* conversation */}
      <section style={{ flex: 1, minWidth: 0, display: phoneMode ? "none" : "flex", flexDirection: "column" }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void attach(e.dataTransfer.files); } }}>
        <div className="row wrap" style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)", gap: 8 }}>
          <select className="select" style={{ maxWidth: 520, minWidth: 220, flex: "1 1 220px" }} value={pick} onChange={(e) => setPick(e.target.value)} disabled={!!loadingNow}>
            {models.length === 0 && <option value="">no models found</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>{m.id} · {m.sizeGb} GB{m.fits === false ? " · too big" : ""}</option>
            ))}
          </select>
          {loaded && loaded.id === pick
            ? <span className="chip ok"><span className="led on" /> loaded · {fmtCtx(loaded.ctx)} <Term k="context">ctx</Term></span>
            : <button className="btn primary sm" onClick={loadPicked} disabled={!pick || !!loadingNow}>{loadingNow ? "loading…" : "load"}</button>}
          {loaded && loaded.id === pick && loaded.offloaded && <span className="dim mono" style={{ fontSize: 11 }}>part of the model runs on the CPU, so replies are slower</span>}
          {picked && picked.bestCtx && !(loaded && loaded.id === pick) && <span className="dim mono" style={{ fontSize: 11 }}>up to {fmtCtx(picked.bestCtx)} ctx fits</span>}
          <span className="grow" />
          {arcName && <button className="chip ok" style={{ cursor: "pointer", background: "none" }} onClick={() => go("models")}
            title="This chat runs under an Arc's instructions. Anything in the system prompt box is added after them. Change it in Models → Arcs.">{arcName}</button>}
          <button className={`btn sm${showSystem ? " on" : ""}`} onClick={() => setShowSystem((v) => !v)}>{arcName ? "your additions" : "system prompt"}</button>
          {convo.turns.length > 0 && <button className="btn sm" title="Save this chat as a Markdown file" onClick={saveChat} disabled={!!busy}>save</button>}
          {models.length === 0 && <button className="btn sm" onClick={() => go("models")}>get a model</button>}
        </div>
        {loadingNow && progress && (
          <div style={{ padding: "8px 16px", borderBottom: "1px solid var(--border)" }}>
            <div className="mono dim" style={{ fontSize: 12, marginBottom: 6 }}>{progressText(progress)}</div>
            <Progress value={null} />
          </div>
        )}
        {loadErr && <div className="err" style={{ padding: "8px 16px" }}>{loadErr}</div>}
        {showSystem && (
          <div style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)" }}>
            <textarea className="textarea" rows={3} value={convo.system} onChange={(e) => patch(convo.id, (c) => ({ ...c, system: e.target.value }))} />
          </div>
        )}

        <div ref={scroller} className="selectable" style={{ flex: 1, overflowY: "auto", padding: "18px 0" }}
          onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
          <div style={{ maxWidth: 820, margin: "0 auto", padding: "0 24px" }} className="col">
            {convo.turns.length === 0 && (
              loaded
                ? <EmptyState seed={`chat-${loaded.id}`} title={`Ask ${loaded.name} anything`}
                    prompts={startersFor(loaded.id)} onPrompt={(t) => (t.endsWith(":") ? setInput(t + "\n") : busy === null ? void send(t) : undefined)}>
                    It runs on this computer. Nothing you type is sent anywhere.
                  </EmptyState>
                : info && !info.llamaServer
                  ? <EmptyState mood="search" seed="chat-engine" title="Set up the engine first"
                      action={<button className="btn primary" onClick={openSetup}>set up the engine</button>}>
                      Models need llama.cpp to run, and it was not found on this computer.
                    </EmptyState>
                : models.length
                  ? <EmptyState mood="search" seed="chat-load" title="Pick a model and press load">
                      ArcFlare sizes its context to the VRAM you have free, then you can chat.
                    </EmptyState>
                  : <EmptyState mood="search" seed="chat-none" title="No models yet"
                      action={<button className="btn primary" onClick={() => go("models")}>get one</button>}>
                      Download one that fits your GPU from the hub.
                    </EmptyState>
            )}
            {convo.turns.map((t, i) => {
              const live = busy !== null && i === convo.turns.length - 1;
              return <TurnView key={t.id} t={t} streaming={live} rate={live ? liveRate : null} onEdit={busy ? undefined : edit} />;
            })}
          </div>
        </div>

        <div style={{ borderTop: "1px solid var(--border)", padding: "12px 16px" }}>
          {tip && <div style={{ maxWidth: 820, margin: "0 auto 8px" }}><ArcProofTip onClose={() => setTip(false)} /></div>}
          {(editAt >= 0 || files.length > 0 || fileErr) && (
            <div style={{ maxWidth: 820, margin: "0 auto 8px" }} className="row wrap">
              {editAt >= 0 && <span className="muted" style={{ fontSize: 12 }}>Editing: sending replaces this question and everything after it.{" "}
                <button className="btn ghost sm" onClick={putBack}>cancel</button></span>}
              {files.map((f, i) => (
                <span key={i} className="chip">{f.name}
                  <button className="btn ghost sm" aria-label={`Remove ${f.name}`} onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))}>×</button></span>
              ))}
              {fileErr && <span className="err">{fileErr}</span>}
            </div>
          )}
          <div style={{ maxWidth: 820, margin: "0 auto" }} className="row">
            <input ref={filePicker} type="file" multiple hidden onChange={(e) => { if (e.target.files) void attach(e.target.files); e.target.value = ""; }} />
            <textarea className="textarea grow" style={{ resize: "none" }} rows={Math.min(8, Math.max(2, input.split("\n").length))} value={input}
              placeholder={loaded ? "Message — Enter to send, Shift+Enter for a new line" : "Load a model to start"}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
            <div className="col" style={{ gap: 6 }}>
              {busy
                ? <button className="btn danger" onClick={() => api.stopChat(busy)}>stop</button>
                : <button className="btn primary" onClick={submit} disabled={!input.trim() && !files.length}>send</button>}
              <button className="btn sm ghost" title="Attach text or code files, or drop them on the chat" onClick={() => filePicker.current?.click()}>attach</button>
              {convo.turns.length > 0 && <button className="btn sm ghost" title="Ask the last question again" onClick={regenerate} disabled={!!busy}>retry</button>}
            </div>
          </div>
          <ContextLine loaded={loaded} turns={busy && streaming.current?.convoId === convo.id ? convo.turns.slice(0, -2) : convo.turns} />
        </div>
      </section>
    </div>
  );
}

/** How much of the model's context the conversation took at its last reply, and whether older messages were left out.
    While the next reply streams, `turns` ends before its question, so the line stays put. */
function ContextLine({ turns, loaded }: { turns: Turn[]; loaded: LoadedModel | null }) {
  const use = currentUse(turns, loaded);
  if (!use) return null;
  const n = (x: number) => x.toLocaleString("en");
  return (
    <div style={{ maxWidth: 820, margin: "8px auto 0" }}>
      {use.tokens != null && <Meter need={use.tokens} of={use.ctx} label={<><Term k="context">context</Term>: {n(use.tokens)} of {n(use.ctx)} tokens used</>} />}
      {use.dropped > 0 && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>The model no longer sees the {use.dropped === 1 ? "oldest message" : `oldest ${use.dropped} messages`} of this chat.</div>}
    </div>
  );
}

// Memoised: while one reply streams, the turns above it are the same objects and are not rendered again.
const TurnView = memo(function TurnView({ t, streaming, rate, onEdit }: {
  t: Turn; streaming: boolean; rate?: { tps: number | null; tokens: number } | null; onEdit?: (t: Turn) => void;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  if (t.role === "user") {
    return (
      <div style={{ alignSelf: "flex-end", maxWidth: "80%", display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
        <div style={{ background: "var(--surface-2)", border: "1px solid var(--border)", padding: "10px 14px", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {t.files?.map((f, i) => <div key={i} className="dim mono" style={{ fontSize: 12 }}>{f.name}</div>)}
          {t.content}
        </div>
        {onEdit && <button className="btn ghost sm" title="Change this question and ask again from here" onClick={() => onEdit(t)}>edit</button>}
      </div>
    );
  }
  return (
    <div style={{ maxWidth: "100%" }}>
      {t.reasoning && (
        <div style={{ marginBottom: 6 }}>
          <button className="btn ghost sm" onClick={() => setOpen((v) => !v)}>{open ? "▾" : "▸"} thinking{streaming && !t.content ? "…" : ""}</button>
          {open && <div className="log" style={{ maxHeight: 260, marginTop: 4 }}>{t.reasoning}</div>}
        </div>
      )}
      {t.content
        ? <div className={streaming ? "md-live" : undefined}><Markdown text={t.content} /></div>
        : streaming && !t.reasoning ? <span className="led busy" /> : null}
      {t.error && <div className="err">{t.error}</div>}
      {streaming && rate && rate.tokens > 0 && (
        <div className="dim mono" style={{ fontSize: 11, marginTop: 4 }}>
          {rate.tps != null ? <>{rate.tps} <Term k="toks">tok/s</Term> · </> : null}{rate.tokens} tokens
        </div>
      )}
      {!streaming && t.content && (
        <div className="row dim mono" style={{ fontSize: 11, marginTop: 4 }}>
          <button className="btn ghost sm" title="Copy this answer" onClick={() => {
            navigator.clipboard.writeText(t.content).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {});
          }}>{copied ? "copied" : "copy"}</button>
          {t.tokPerSec != null && <span>{t.tokPerSec} <Term k="toks">tok/s</Term></span>}
        </div>
      )}
    </div>
  );
});

/**
 * The phone's conversation. It lives in the main process (so the phone works
 * with this screen closed); this shows it, streams replies, and lets you type
 * into it from here too.
 */
function PhoneConversation({ remote, loaded, openPhone }: { remote: RcStatus | null; loaded: LoadedModel | null; openPhone: () => void }) {
  const [input, setInput] = useState("");
  const [live, setLive] = useState<{ requestId: string; reasoning: string; content: string } | null>(null);
  const [err, setErr] = useState("");
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = "";
    const batch = createBatcher((b) => {
      const id = current;
      setLive((l) => (!l || l.requestId !== id ? l : { ...l, reasoning: l.reasoning + b.reasoning, content: l.content + b.content }));
    });
    const offTurn = on("rc:turn", (t: RcTurnEvent) => {
      batch.cancel();
      if (t.phase === "start") { current = t.requestId; setLive({ requestId: t.requestId, reasoning: "", content: "" }); }
      else setLive((l) => (l && l.requestId === t.requestId ? null : l));
      if (t.phase === "error" && t.error !== "stopped") setErr(t.error);
    });
    const offDelta = on("chat:delta", (d: { requestId: string; kind: string; text: string }) => {
      if (d.requestId === current) batch.push(d.kind, d.text);
    });
    return () => { offTurn(); offDelta(); batch.cancel(); };
  }, []);

  const history = remote?.history ?? [];
  // While a reply streams, the history already holds its question; the reply
  // itself is the live one below.
  const turns: Turn[] = history.map((h, i) => ({ id: String(i), role: h.role, content: h.content, from: h.from, use: h.use } as Turn & { from?: string }));
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [history.length, live?.content]);

  async function send() {
    const t = input.trim();
    if (!t) return;
    setErr("");
    try { await rc.say(t); setInput(""); } catch (e) { setErr((e as Error).message); }
  }

  return (
    <section style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
      <div className="row" style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)", gap: 8 }}>
        <span className="mono" style={{ fontSize: 12 }}>
          <span className={`led ${remote?.on ? (remote.connected ? "on" : "busy") : "off"}`} />{" "}
          {remote?.on ? (remote.connected ? `phone link on · ${remote.clients} watching` : "connecting…") : "phone link off"}
        </span>
        <span className="dim mono" style={{ fontSize: 11 }}>{loaded ? `answers with ${loaded.name}` : "load a model to answer"}</span>
        <span className="grow" />
        <button className="btn sm" onClick={() => rc.clear().catch((e) => setErr((e as Error).message))} disabled={!history.length || !!live}>clear</button>
        <button className={`btn sm${remote?.on ? " on" : " primary"}`} onClick={openPhone}>{remote?.on ? "qr code" : "connect a phone"}</button>
      </div>
      <div ref={scroller} className="selectable" style={{ flex: 1, overflowY: "auto", padding: "18px 0" }}>
        <div style={{ maxWidth: 820, margin: "0 auto", padding: "0 24px" }} className="col">
          {turns.length === 0 && !live && (
            <EmptyState seed="phone" title={remote?.on ? "Waiting for your phone" : "Chat from your phone"}
              action={remote?.on ? undefined : <button className="btn primary" onClick={openPhone}>connect a phone</button>}>
              {remote?.on ? <>Messages typed there show up here, and the model answers on this computer.</>
                : <>Scan the code with your phone&apos;s camera. It gets a chat with the model on this computer, from any network.</>}
            </EmptyState>
          )}
          {turns.map((t) => (
            <div key={t.id} className="col" style={{ gap: 0, alignItems: t.role === "user" ? "flex-end" : "stretch" }}>
              {t.role === "user" && (t as Turn & { from?: string }).from === "phone" && <div className="from-phone">from phone</div>}
              <TurnView t={t} streaming={false} />
            </div>
          ))}
          {live && <TurnView t={{ id: "live", role: "assistant", content: live.content, reasoning: live.reasoning || undefined }} streaming />}
          {err && <div className="err">{err}</div>}
        </div>
      </div>
      <div style={{ borderTop: "1px solid var(--border)", padding: "12px 16px" }}>
        <div style={{ maxWidth: 820, margin: "0 auto" }} className="row">
          <textarea className="textarea grow" rows={2} value={input}
            placeholder="Type here too — the phone sees it. Enter to send"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          <button className="btn primary" onClick={send} disabled={!input.trim()}>send</button>
        </div>
        <ContextLine loaded={loaded} turns={live ? turns.slice(0, -1) : turns} />
      </div>
    </section>
  );
}
