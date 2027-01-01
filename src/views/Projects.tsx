// Projects: post everything that has to be done in one main chat. Each message
// becomes a thread with its own answers, and the threads take turns on the
// model (electron/projects.js). This screen shows where each one stands.

import { useEffect, useRef, useState } from "react";
import { api, MARKS, projects as calls, type LoadedModel, type Project, type Thread, type ThreadMessage } from "../lib/api";
import { lastAnswer, statusOf, type useProjects } from "../lib/projects";
import { EmptyState, Field, Label, pressable } from "../ui/kit";
import { Markdown } from "../ui/md";
import { baseName } from "../lib/path";
import type { View } from "../App";
import { ItemView } from "./Agent";

type Run = (p: Promise<unknown>) => Promise<boolean>;

export function Projects({ data, loaded, go }: { data: ReturnType<typeof useProjects>; loaded: LoadedModel | null; go: (v: View) => void }) {
  const { projects: all, hold } = data;
  const [pid, setPid] = useState<string | null>(null);
  const [tid, setTid] = useState<string | null>(null);
  const [form, setForm] = useState<"new" | "edit" | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [err, setErr] = useState("");
  const project = all.find((p) => p.id === pid) ?? all[0] ?? null;
  const thread = project?.threads.find((t) => t.id === tid) ?? null;
  const feed = useRef<HTMLDivElement>(null);

  /** Say what went wrong; true when it went well. */
  const run: Run = (p) => { setErr(""); return p.then(() => true, (e) => { setErr((e as Error).message); return false; }); };

  // An open thread is seen, also when its answer arrives while it is open.
  useEffect(() => {
    if (project && thread && !thread.seen && thread.state !== "working") void calls.seen(project.id, thread.id).catch(() => {});
  }, [project, thread]);
  useEffect(() => { const el = feed.current; if (el) el.scrollTop = el.scrollHeight; }, [project?.id, project?.threads.length, form]);

  const done = project?.threads.filter((t) => t.done).length ?? 0;
  const shown = project?.threads.filter((t) => showDone || !t.done || t.id === tid) ?? [];
  const waiting = all.some((p) => p.threads.some((t) => t.state === "waiting"));

  return (
    <div className="page flush" style={{ flexDirection: "row" }}>
      <aside className="proj-side">
        <div style={{ padding: 10 }}><button className="btn" style={{ width: "100%" }} onClick={() => setForm("new")}>+ new project</button></div>
        <div style={{ overflowY: "auto", flex: 1 }}>
          {all.map((p) => {
            const asks = p.threads.filter((t) => t.asks).length, fresh = p.threads.filter((t) => !t.seen && !t.asks && t.state !== "working" && t.state !== "waiting").length;
            return (
              <div key={p.id} className={`nav${p === project && form !== "new" ? " on" : ""}`} {...pressable(() => { setPid(p.id); setTid(null); setForm(null); setErr(""); })}>
                <span className="grow truncate">{p.name}</span>
                {p.threads.some((t) => t.state === "working") && <span className="led busy" title="A thread is working" />}
                {asks > 0 && <span className="chip warn">asks</span>}
                {fresh > 0 && <span className="chip ok" title="Threads with something new">{fresh}</span>}
              </div>
            );
          })}
        </div>
      </aside>

      <section className={`proj-main${thread && !form ? " beside" : ""}`}>
        {form || !project ? (
          <div style={{ overflowY: "auto", padding: 24 }}>
            {!project && form !== "new" ? (
              <EmptyState seed="projects" title="Hand over a whole list" action={<button className="btn primary" onClick={() => setForm("new")}>make a project</button>}>
                Each message you post in a project becomes its own thread. Threads take turns on the model on this
                computer, so you can post five things, leave, and read the answers later.
              </EmptyState>
            ) : (
              <ProjectForm key={form} project={form === "edit" ? project : null} onClose={() => setForm(null)}
                onSaved={async (id) => { await data.reload(); setPid(id); setTid(null); setForm(null); }}
                onRemoved={async () => { await data.reload(); setPid(null); setTid(null); setForm(null); }} />
            )}
          </div>
        ) : (
          <>
            <div className="row proj-head">
              <b className="truncate">{project.name}</b>
              {project.folder && <span className="chip" title={project.folder}>{baseName(project.folder)}</span>}
              <span className="grow" />
              {done > 0 && <button className={`btn sm${showDone ? " on" : ""}`} aria-pressed={showDone} onClick={() => setShowDone((v) => !v)}>done ({done})</button>}
              <button className="btn sm" onClick={() => setForm("edit")}>about</button>
            </div>
            {hold && waiting && (
              <div className="row proj-hold"><span className="grow">{hold}</span>{!loaded && <button className="btn sm" onClick={() => go("models")}>models</button>}</div>
            )}
            <div ref={feed} className="proj-feed">
              {shown.length === 0 && (
                <EmptyState seed={project.id} title={done ? "Everything here is done" : "Post the first thing"}>
                  {project.folder ? `A thread can read, change and run things in ${baseName(project.folder)}. It asks before it changes or runs something.`
                    : "Write one thing for each message. Every message gets its own thread."}
                </EmptyState>
              )}
              {shown.map((t) => <Card key={t.id} t={t} all={all} on={t === thread} open={() => setTid(t.id)} />)}
            </div>
            {err && !thread && <div className="err" style={{ padding: "0 16px 8px" }}>{err}</div>}
            <Composer key={project.id} label={`Post in ${project.name}`} placeholder="What has to be done? Each message becomes a thread" button="post"
              send={(text) => run(calls.post(project.id, text))} />
          </>
        )}
      </section>

      {project && thread && !form && (
        <ThreadView key={thread.id} project={project} t={thread} all={all} err={err} run={run} close={() => { setTid(null); setErr(""); }} />
      )}
    </div>
  );
}

/** A thread as one entry of the main chat: what was asked, where it stands, and how the answer begins. */
function Card({ t, all, on, open }: { t: Thread; all: Project[]; on: boolean; open: () => void }) {
  const answer = lastAnswer(t);
  const marks = MARKS.filter((k) => t.messages.some((m) => m.marks?.includes(k)));
  const more = t.messages.length - 1;
  return (
    <div className={`card click proj-card${on ? " on" : ""}${t.done ? " is-done" : ""}`} {...pressable(open)}>
      <div className="proj-ask">{t.messages[0].text}</div>
      {answer && <div className="muted" style={{ marginTop: 6, fontSize: 13 }}>{answer}</div>}
      {t.note && <div className={t.state === "failed" ? "err" : "dim"} style={{ marginTop: 6, fontSize: 13 }}>{t.note}</div>}
      <div className="row wrap" style={{ marginTop: 10, gap: 8 }}>
        <StatusChip t={t} all={all} />
        {marks.map((k) => <span key={k} className="chip">{k}</span>)}
        {more > 0 && <span className="dim mono" style={{ fontSize: 11 }}>{more} {more === 1 ? "reply" : "replies"}</span>}
      </div>
    </div>
  );
}

function StatusChip({ t, all }: { t: Thread; all: Project[] }) {
  const s = statusOf(t, all);
  return <span className={`chip ${s.tone}`}>{t.state === "working" && !t.asks && <span className="led busy" />}{s.text}</span>;
}

function ThreadView({ project, t, all, err, run, close }: { project: Project; t: Thread; all: Project[]; err: string; run: Run; close: () => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [t.messages]);
  const active = t.state === "working" || t.state === "waiting";
  const last = t.messages[t.messages.length - 1];
  return (
    <section className="proj-thread" aria-label="Thread">
      <div className="row proj-head">
        <StatusChip t={t} all={all} />
        <span className="grow" />
        {active
          ? <button className="btn sm danger" onClick={() => run(calls.stop(project.id, t.id))}>stop</button>
          : <>
              <button className="btn sm" title="Ask the model for this again" onClick={() => run(calls.again(project.id, t.id))}>{t.state === "answered" ? "answer again" : "run again"}</button>
              <button className={`btn sm${t.done ? " on" : ""}`} aria-pressed={t.done} title={t.done ? "Put it back in the main chat" : "Nothing left to do here: hide it from the main chat"}
                onClick={() => run(calls.done(project.id, t.id, !t.done)).then((ok) => { if (ok && !t.done) close(); })}>done</button>
            </>}
        <button className="btn sm ghost" aria-label="Close the thread" onClick={close}>×</button>
      </div>
      <div ref={scroller} className="selectable proj-feed" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {t.messages.map((m) => m.role === "user"
          ? <div key={m.id} className="proj-said">{m.text}</div>
          : <Answer key={m.id} m={m} live={t.state === "working" && m === [...t.messages].reverse().find((x) => x.role === "model")} project={project} t={t} run={run} />)}
        {t.note && <div className={t.state === "failed" ? "err" : "dim"} style={{ fontSize: 13 }}>{t.note}</div>}
        {err && <div className="err">{err}</div>}
      </div>
      <Composer label="Reply in this thread" button="reply" send={(text) => { stick.current = true; return run(calls.reply(project.id, t.id, text)); }}
        placeholder={active && last.role === "user" ? "Add to it before its turn" : "Reply in this thread"} />
    </section>
  );
}

function Answer({ m, live, project, t, run }: { m: ThreadMessage; live: boolean; project: Project; t: Thread; run: Run }) {
  const [steps, setSteps] = useState(false);
  const items = m.items ?? [];
  const tools = items.filter((i) => i.kind === "tool").length;
  return (
    <div className="col" style={{ gap: 6 }}>
      {/* While the agent works every step is shown; afterwards only its answer, with the steps behind a button. */}
      {!live && tools > 0 && <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} aria-expanded={steps} onClick={() => setSteps((v) => !v)}>{steps ? "▾" : "▸"} {tools} step{tools === 1 ? "" : "s"}</button>}
      {(live || steps) && items.map((it, i) => (
        <ItemView key={it.id} it={it} live={live && i === items.length - 1} onAnswer={(id, d) => run(calls.answer(project.id, t.id, id, d))} />
      ))}
      {/* The agent's words are among its steps while it works. */}
      {m.text && !(steps && items.length) && <div className={live ? "md-live" : undefined}><Markdown text={m.text} /></div>}
      {live && !m.text && items.length === 0 && <span className="led busy" role="img" aria-label="The model is thinking" />}
      {m.note && <div className="err">{m.note}</div>}
      {m.dropped ? <div className="muted" style={{ fontSize: 12 }}>The thread is longer than the model can read at once: its oldest messages were left out.</div> : null}
      {!live && m.text && (
        <div className="row wrap" style={{ gap: 6 }}>
          {MARKS.map((k) => {
            const on = !!m.marks?.includes(k);
            return <button key={k} className={`mark${on ? " on" : ""}`} aria-pressed={on} onClick={() => run(calls.mark(project.id, t.id, m.id, k))}
              title={k === "come back to this" ? "A reminder for you, shown in the main chat" : "The model reads this with your next message in the thread"}>{k}</button>;
          })}
          {m.tokPerSec != null && <span className="dim mono" style={{ fontSize: 11 }}>{m.tokPerSec} tok/s</span>}
        </div>
      )}
    </div>
  );
}

function Composer({ label, placeholder, button, send }: { label: string; placeholder: string; button: string; send: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState("");
  async function submit() {
    const t = text.trim();
    if (!t) return;
    setText("");
    if (!(await send(t))) setText((now) => now || text); // put back, unless something new was typed
  }
  return (
    <div className="row proj-write">
      <textarea className="textarea grow" style={{ resize: "none" }} rows={Math.min(8, Math.max(2, text.split("\n").length))} value={text} aria-label={label} placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} />
      <button className="btn primary" disabled={!text.trim()} onClick={submit}>{button}</button>
    </div>
  );
}

function ProjectForm({ project, onSaved, onRemoved, onClose }: { project: Project | null; onSaved: (id: string) => void; onRemoved: () => void; onClose: () => void }) {
  const [name, setName] = useState(project?.name ?? "");
  const [about, setAbout] = useState(project?.about ?? "");
  const [folder, setFolder] = useState<string | null>(project?.folder ?? null);
  const [err, setErr] = useState("");
  const fail = (e: unknown) => setErr((e as Error).message);
  return (
    <form className="col" style={{ maxWidth: 560, gap: 16 }} onSubmit={(e) => { e.preventDefault(); calls.save(project?.id ?? null, { name, about, folder }).then(onSaved).catch(fail); }}>
      <div><Label>project</Label><div className="h1">{project ? project.name : "New project"}</div></div>
      <Field label="name"><input className="input" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="what every thread should know (optional)">
        <textarea className="textarea" rows={5} value={about} maxLength={8000} onChange={(e) => setAbout(e.target.value)} placeholder="What it is, who it is for, and rules to keep to" />
      </Field>
      <div className="field">
        <span>folder (optional)</span>
        <div className="row wrap">
          <button type="button" className="btn sm" onClick={() => api.pickFile({ directory: true, title: "Folder the threads work in" }).then((f) => { if (f) setFolder(f); }).catch(fail)}>{folder ? "another folder" : "pick a folder"}</button>
          {folder && <><span className="mono truncate" style={{ fontSize: 12, minWidth: 0 }} title={folder}>{folder}</span><button type="button" className="btn ghost sm" onClick={() => setFolder(null)}>no folder</button></>}
        </div>
        <div className="muted" style={{ fontSize: 13 }}>With a folder, each thread is the coding agent: it reads, changes and runs things there, and asks first. Without one, threads only write answers.</div>
      </div>
      {err && <div className="err">{err}</div>}
      <div className="row">
        <button className="btn primary" disabled={!name.trim()}>{project ? "save" : "make it"}</button>
        <button type="button" className="btn" onClick={onClose}>cancel</button>
        <span className="grow" />
        {project && <button type="button" className="btn danger" onClick={() => {
          if (window.confirm(`Delete "${project.name}" and its ${project.threads.length} thread${project.threads.length === 1 ? "" : "s"}? This cannot be undone. Files in its folder stay.`)) calls.remove(project.id).then(onRemoved).catch(fail);
        }}>delete</button>}
      </div>
    </form>
  );
}
