import { useCallback, useEffect, useRef, useState } from "react";
import { api, on, platform, type LoadedModel, type ModelProgress, type SystemInfo } from "./lib/api";
import { useJobs } from "./ui/kit";
import { tickets } from "./lib/order";
import { Home } from "./views/Home";
import { Chat } from "./views/Chat";
import { Projects } from "./views/Projects";
import { useProjects, wanting } from "./lib/projects";
import { Agent } from "./views/Agent";
import { Studio } from "./views/Studio";
import { Models } from "./views/Models";
import { Store } from "./views/Store";
import { Harnesses } from "./views/Harnesses";
import { Settings } from "./views/Settings";
import { Jobs } from "./views/Jobs";
import { PhoneButton, PhonePanel, useRemote } from "./ui/Phone";
import { UpdatePill, useUpdates } from "./ui/Update";
import { Welcome } from "./ui/Welcome";
import { setup } from "./lib/setup";

export type View = "home" | "chat" | "projects" | "agent" | "studio" | "models" | "store" | "harnesses" | "jobs" | "settings";

const NAV: { id: View; label: string; key: string; group?: string }[] = [
  { id: "home", label: "home", key: "1" },
  { id: "chat", label: "chat", key: "2" },
  { id: "projects", label: "projects", key: "0" }, // 1 to 9 were taken, and people know them
  { id: "agent", label: "agent", key: "3" },
  { id: "studio", label: "studio", key: "4" },
  { id: "models", label: "models", key: "5", group: "machine" },
  { id: "store", label: "store", key: "6" },
  { id: "harnesses", label: "harnesses", key: "7" },
  { id: "jobs", label: "jobs", key: "8" },
  { id: "settings", label: "settings", key: "9" },
];

export function App() {
  const [view, setView] = useState<View>("home");
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [loaded, setLoaded] = useState<LoadedModel | null>(null);
  const [progress, setProgress] = useState<ModelProgress | null>(null);
  const jobs = useJobs();
  const projects = useProjects();
  const wants = wanting(projects.projects);
  const remote = useRemote();
  const update = useUpdates();
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [phoneChat, setPhoneChat] = useState(0); // bump to show the Phone conversation
  const running = jobs.filter((j) => j.state === "running");
  // First run: open the welcome wizard until it's finished (or forced in dev).
  const [setupDone, setSetupDone] = useState<boolean | null>(null);
  const [welcome, setWelcome] = useState(false);
  useEffect(() => {
    setup.state().then((st) => { setSetupDone(st.done); if (!st.done || st.forced) setWelcome(true); }).catch(() => setSetupDone(true));
  }, []);
  // Counts model:loaded/unloaded events: a slow system info read that started
  // before one of them must not put back the model state it replaced.
  const modelEvents = useRef(0);
  // Only the newest system info read is shown, so an older one cannot put back stale free VRAM.
  const [infoRead] = useState(tickets);
  const refreshInfo = useCallback(() => {
    const n = modelEvents.current;
    const newest = infoRead();
    return api.systemInfo().then((i) => {
      if (!newest()) return;
      setInfo(i);
      if (n === modelEvents.current) setLoaded(i.loaded);
    }).catch(() => {});
  }, [infoRead]);

  // System info now and every 15 s: free VRAM moves as models load and unload.
  useEffect(() => {
    refreshInfo();
    const t = setInterval(refreshInfo, 15000);
    return () => clearInterval(t);
  }, [refreshInfo]);

  useEffect(() => {
    const offs = [
      on("model:progress", (p: ModelProgress) => setProgress(p)),
      on("model:loaded", (m: LoadedModel) => { modelEvents.current++; setLoaded(m); setProgress(null); refreshInfo(); }),
      on("model:unloaded", () => { modelEvents.current++; setLoaded(null); refreshInfo(); }),
    ];
    return () => offs.forEach((f) => f());
  }, [refreshInfo])

  // Ctrl/Cmd + 0..9 switch views, like tabs in a browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const n = NAV.find((x) => x.key === e.key);
      if (n) { e.preventDefault(); setView(n.id); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const mac = platform() === "darwin";
  const loadingNow = progress && !["loaded", "failed"].includes(progress.stage);

  const dialog = welcome || phoneOpen; // the page behind an open dialog takes no focus

  return (
    <div className="app">
      <header className={`titlebar${mac ? " mac" : ""}`} inert={dialog}>
        <span className="brand">arc<b>flare</b></span>
        <span>{"//"} {view}</span>
        <span className="grow" />
        <UpdatePill status={update} />
        <PhoneButton status={remote} onClick={() => setPhoneOpen(true)} />
        {loaded ? (
          <span className="row nodrag" style={{ gap: 6 }} title={`${loaded.id} · ${loaded.ctx} ctx`}>
            <span className="led on" /> {loaded.name}
          </span>
        ) : loadingNow ? (
          <span className="row" style={{ gap: 6 }}><span className="led busy" /> loading…</span>
        ) : (
          <span className="row" style={{ gap: 6 }}><span className="led off" /> no model</span>
        )}
      </header>

      <div className="body" inert={dialog}>
        <nav className="sidebar">
          {NAV.map((n) => (
            <div key={n.id}>
              {n.group && <div className="nav-group">{n.group}</div>}
              <button className={`nav${view === n.id ? " on" : ""}`} onClick={() => setView(n.id)}>
                <span className="dim">/</span>{n.label}
                {n.id === "jobs" && running.length > 0 && <span className="chip warn" style={{ marginLeft: "auto" }}>{running.length}</span>}
                {n.id === "projects" && wants > 0 && <span className="chip warn" style={{ marginLeft: "auto" }} title="Threads with a question or something new">{wants}</span>}
                {!(n.id === "jobs" && running.length > 0) && !(n.id === "projects" && wants > 0) && <span className="k">{mac ? "⌘" : "^"}{n.key}</span>}
              </button>
            </div>
          ))}
          <span className="grow" />
          <div className="label foot" style={{ lineHeight: 1.8 }}>
            engine {info?.engineVersion ?? "…"}<br />
            {info?.llamaServer ? <span style={{ color: "var(--accent-2)" }}>llama.cpp found</span> : <span style={{ color: "var(--danger)" }}>no llama.cpp</span>}
          </div>
        </nav>

        <main className="main">
          {view === "home" && <Home info={info} loaded={loaded} go={setView} jobs={jobs} setupDone={setupDone} openSetup={() => setWelcome(true)} />}
          {/* Chat stays mounted: a reply that is still streaming keeps arriving
              (and can still be stopped) while another screen is open. */}
          <div style={{ display: view === "chat" ? "contents" : "none" }}>
            <Chat active={view === "chat"} loaded={loaded} progress={progress} go={setView} remote={remote} phoneChat={phoneChat} openPhone={() => setPhoneOpen(true)} info={info} openSetup={() => setWelcome(true)} />
          </div>
          {view === "projects" && <Projects data={projects} loaded={loaded} go={setView} />}
          {view === "agent" && <Agent loaded={loaded} go={setView} />}
          {view === "studio" && <Studio loaded={loaded} />}
          {view === "models" && <Models loaded={loaded} progress={progress} go={setView} freeGb={info?.gpu.freeGb ?? null} />}
          {view === "store" && <Store loaded={loaded} go={setView} />}
          {view === "harnesses" && <Harnesses loaded={loaded} />}
          {view === "jobs" && <Jobs jobs={jobs} />}
          {view === "settings" && <Settings info={info} update={update} openSetup={() => setWelcome(true)} />}
        </main>
      </div>

      {welcome && (
        <Welcome info={info} onRefresh={refreshInfo} go={setView}
          onClose={(finished) => { setWelcome(false); if (finished) setSetupDone(true); refreshInfo(); }} />
      )}

      {phoneOpen && (
        <PhonePanel status={remote} onClose={() => setPhoneOpen(false)}
          onOpenChat={() => { setView("chat"); setPhoneChat((n) => n + 1); }} />
      )}

      <footer className="statusbar">
        <span className="row" style={{ gap: 6 }}>
          <span className={`led ${info?.serverRunning ? "on" : "off"}`} /> server {info?.serverRunning ? "up" : "idle"}
        </span>
        <span>{gpuText(info)}</span>
        {loaded && <span>ctx {Math.round(loaded.ctx / 1024)}K</span>}
        {progress && loadingNow && <span style={{ color: "var(--accent)" }}>{progressText(progress)}</span>}
        <span className="sp" />
        {remote?.on && <span style={{ color: "var(--accent-2)" }}>phone {remote.connected ? "connected" : "connecting"}{remote.clients ? ` · ${remote.clients} watching` : ""}</span>}
        {running.length > 0 && <span style={{ color: "var(--accent)" }}>{running.length} job{running.length > 1 ? "s" : ""} running · {running[0].title} · {running[0].stage}</span>}
        <span>{info?.platform ?? ""}</span>
      </footer>
    </div>
  );
}

/** Free GPU memory for the status bar, without a "?" for what isn't known. */
function gpuText(info: SystemInfo | null): string {
  const free = info?.gpu.freeGb, total = info?.gpu.totalGb;
  if (free == null) return info ? "gpu memory unknown" : "gpu …";
  return total ? `gpu ${free} / ${total} GB free` : `gpu ${free} GB free`;
}

export function progressText(p: ModelProgress): string {
  switch (p.stage) {
    case "planning": return "planning context…";
    case "reloading": return "reloading the chat model…";
    case "server-starting": return `starting llama-server… ${Math.round((p.ms || 0) / 1000)}s`;
    case "server-ready": return "server ready";
    case "loading": return `loading at ${Math.round((p.ctx || 0) / 1024)}K context…`;
    case "retry":
      if (p.reason === "offload") return "too big for the GPU — putting part of the model on the CPU";
      return p.reason === "batch" ? "did not fit — smaller batch, same context" : `did not fit — retrying at ${Math.round((p.ctx || 0) / 1024)}K`;
    case "loaded": return p.offloaded ? "loaded — part of the model runs on the CPU, so replies are slower" : "loaded";
    case "failed": return `failed: ${p.error}`;
  }
}
