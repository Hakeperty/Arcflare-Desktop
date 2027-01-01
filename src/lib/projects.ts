// What the Projects screen says about threads, apart from the screen so it can be tested.

import { useEffect, useState } from "react";
import { on, projects, type Project, type ProjectList, type ProjectThreadEvent, type Thread } from "./api";

export type Status = { text: string; tone: "" | "ok" | "warn" | "bad" };

/** One thread's state in words. `all`: every project, because they share one line for the model. */
export function statusOf(t: Thread, all: Project[]): Status {
  if (t.asks) return { text: "asks you", tone: "warn" };
  if (t.state === "working") return { text: "working", tone: "ok" };
  if (t.state === "waiting") {
    const before = all.flatMap((p) => p.threads).filter((x) => x.state === "working" || (x.state === "waiting" && x.queued < t.queued)).length;
    return { text: before ? `waiting, ${before} before it` : "next", tone: "" };
  }
  if (t.state === "failed") return { text: "failed", tone: "bad" };
  if (t.state === "stopped") return { text: "stopped", tone: "" };
  if (t.done) return { text: "done", tone: "" };
  return t.seen ? { text: "answered", tone: "" } : { text: "new answer", tone: "ok" };
}

/** How many threads want the person: a question to answer, or something not looked at yet. */
export const wanting = (ps: Project[]) => ps.flatMap((p) => p.threads).filter((t) => t.asks || (!t.seen && t.state !== "waiting" && t.state !== "working")).length;

/** The newest thing worth showing of a thread in the main chat. */
export function lastAnswer(t: Thread): string {
  const m = [...t.messages].reverse().find((x) => x.role === "model" && x.text.trim());
  // As plain words: a preview cut in the middle of a table or a code block shows neither.
  const plain = (m?.text ?? "").replace(/```[^\n]*\n?/g, "").replace(/^\s*[-+]\s+/gm, "").replace(/[*_`#>|]+/g, "").replace(/\s+/g, " ").trim();
  return plain.length > 240 ? plain.slice(0, 240) + "…" : plain;
}

/** The saved list with one thread put in its place (or added). */
export function withThread(list: ProjectList, e: ProjectThreadEvent): ProjectList {
  return { hold: e.hold, projects: list.projects.map((p) => (p.id !== e.projectId ? p : {
    ...p, threads: p.threads.some((t) => t.id === e.thread.id) ? p.threads.map((t) => (t.id === e.thread.id ? e.thread : t)) : [...p.threads, e.thread],
  })) };
}

/** Every project, kept up to date. `reload` after a project is made, changed or removed. */
export function useProjects() {
  const [list, setList] = useState<ProjectList>({ hold: null, projects: [] });
  const reload = () => projects.list().then(setList);
  useEffect(() => {
    // Events are whole threads, so one that arrives before the first read is simply read again.
    const off = on("project:thread", (e: ProjectThreadEvent) => setList((l) => withThread(l, e)));
    reload().catch(() => {});
    return off;
  }, []);
  return { ...list, reload };
}
