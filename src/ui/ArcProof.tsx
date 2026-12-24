// Getting ArcProof's compiler: the offer in the studio's game tab, and the panel in Settings. What is downloaded, how large it
// is and where it comes from is said before the button is pressed.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, arcproof, type ArcProofState, type Job } from "../lib/api";
import { JobStatus, useJob } from "./kit";

export type ArcProof = { state: ArcProofState | null; job: Job | null; busy: boolean; err: string; look: () => void; install: () => void };

export function useArcProof(): ArcProof {
  const [state, setState] = useState<ArcProofState | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const alive = useRef(true);
  const job = useJob(jobId);

  const refresh = useCallback(async (asked = false) => {
    try {
      const s = await arcproof.state(asked);
      if (!alive.current) return;
      setState(s); setErr(s.error ?? "");
      if (s.job) setJobId(s.job); // an install that was started before this screen was opened
    } catch (e) { if (alive.current) setErr((e as Error).message); }
  }, []);
  useEffect(() => { alive.current = true; refresh(); return () => { alive.current = false; }; }, [refresh]);
  useEffect(() => { if (job?.state === "done") refresh(); }, [job?.state, refresh]);

  const look = async () => { setBusy(true); await refresh(true); setBusy(false); };
  const install = async () => {
    setBusy(true); setErr("");
    try { setJobId((await arcproof.install()).id); } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  return { state, job, busy, err, look, install };
}

const size = (bytes: number) => `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`;

/** The offer itself. In the game tab it is only there when it is needed: without a compiler, or when there is a newer one. */
export function ArcProofOffer({ arc, settings = false }: { arc: ArcProof; settings?: boolean }) {
  const { state: s, job, busy, err, look, install } = arc;
  if (!s) return settings ? <span className="muted">{err || "…"}</span> : null;
  const running = job?.state === "running";
  const missing = !!s.chosen && !s.compiler;
  const release = missing && !settings ? null : s.release;
  const change = !!release && s.installed && (s.update || (settings && s.byHand));
  const offer = !!release && (change || (!s.installed && (settings || !s.compiler)));
  if (!settings && s.compiler && !offer && !running && job?.state !== "failed") return null;
  const said = s.installed
    ? s.byHand ? "ArcProof is here. It was put there by hand, so its version is not known." : `ArcProof ${s.version} is here${s.update ? "" : release ? ", and it is the newest" : ""}.`
    : s.compiler ? "ArcProof is not in ArcFlare's folder. The Game tab uses another compiler." : "Checking and playing games needs the ArcProof compiler, which is not here yet.";
  return (
    <div className={settings ? "col" : "agent-approval col"} style={{ gap: 8, fontSize: 13 }} data-arcproof>
      {missing ? <span>The compiler that is chosen in Settings is not there: <span className="mono">{s.chosen}</span>. Choose another one, or empty the field and save.</span>
        : s.note && !s.installed ? <span>{s.note[0].toUpperCase() + s.note.slice(1)}</span> : <span>{said}</span>}
      {offer && release && !running && (
        <span className="muted">
          {change && `ArcProof ${release.version} is out. `}The download is {size(release.bytes)}, from github.com/Hakeperty/ArcProof: the compiler, its guide and its library.
          It is free to use, under its own licence.{!s.installed && " Chat and the agent will write new programs in it too."}{change && s.byHand && " Your own files move to a folder beside it."}
        </span>
      )}
      <div className="row wrap" style={{ gap: 6 }}>
        {offer && release && !running && <button className="btn sm primary" disabled={busy} onClick={install}>{change ? (s.byHand ? "change to" : "update to") : "install"} ArcProof {release.version}</button>}
        {s.canLook && !offer && !running && (settings || (!missing && !s.release)) && <button className="btn sm" disabled={busy} title="asks GitHub for the newest release" onClick={look}>{busy ? "looking…" : s.installed ? "check for a new one" : "look for ArcProof"}</button>}
        {running && <button className="btn sm danger" onClick={() => api.cancelJob(job.id).catch(() => {})}>cancel</button>}
        {s.page && <button className="btn sm ghost" onClick={() => api.openExternal(s.page!).catch(() => {})}>releases page</button>}
      </div>
      {job && (running || job.state === "failed") && <JobStatus job={job} />}
      {err && <div className="err" role="alert">{err}</div>}
    </div>
  );
}

/**
 * Said once, under the first request for a new program, when ArcProof is not here (the engine decides when: arcproof.offer).
 * "no thanks" ends it for good; Settings keeps its own button.
 */
export function ArcProofTip({ onClose }: { onClose: () => void }) {
  const [jobId, setJobId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const job = useJob(jobId);
  const get = async () => {
    setErr("");
    try { setJobId((await arcproof.install()).id); } catch (e) { setErr((e as Error).message); }
  };
  if (job?.state === "done") {
    return (
      <div className="row wrap muted" style={{ gap: 8, fontSize: 12 }} data-arcproof-tip>
        <span>ArcProof is installed. New programs are written in it from your next message.</span>
        <button className="btn ghost sm" onClick={onClose}>close</button>
      </div>
    );
  }
  return (
    <div className="col" style={{ gap: 6, fontSize: 12 }} data-arcproof-tip>
      <div className="row wrap" style={{ gap: 8 }}>
        <span className="muted">ArcFlare can write programs in ArcProof, a language that proves a program before it runs. It is not on this computer yet (less than 2 MB).</span>
        {!jobId && (
          <span className="row" style={{ gap: 8 }}>
            <button className="btn sm" onClick={get}>get ArcProof</button>
            <button className="btn ghost sm" onClick={onClose}>no thanks</button>
          </span>
        )}
      </div>
      {job && <JobStatus job={job} />}
      {err && <div className="err" role="alert">{err}</div>}
    </div>
  );
}
