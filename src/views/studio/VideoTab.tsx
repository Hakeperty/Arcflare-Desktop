// Video: a prompt, a starting picture, or both, in; an .mp4 out.

import { useEffect, useMemo, useState } from "react";
import { api, fileUrl, type GenModel, type StudioFile } from "../../lib/api";
import { videoProblem } from "../../lib/video";
import { baseName } from "../../lib/path";
import { EmptyState, Field, JobStatus, Panel, useJob } from "../../ui/kit";

export function VideoTab() {
  const [models, setModels] = useState<GenModel[]>([]);
  const [modelId, setModelId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [image, setImage] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [setupId, setSetupId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [starting, setStarting] = useState(false); // the click has been sent, the job is not known yet
  const [recent, setRecent] = useState<StudioFile[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const job = useJob(jobId);
  const setupJob = useJob(setupId);

  const refresh = () => {
    api.genStatus().then((all) => {
      const v = all.filter((x) => x.kind === "video");
      setModels(v);
      setModelId((cur) => cur || (v.find((x) => x.installed) || v[0])?.id || "");
    }).catch((e) => setErr(e.message));
    api.studioFiles("video").then((r) => { setRecent(r); setCurrent((c) => c || r[0]?.path || null); }).catch(() => {});
  };
  useEffect(refresh, []);
  useEffect(() => { if (setupJob?.state === "done") refresh(); }, [setupJob?.state]);
  useEffect(() => {
    if (job?.state === "done" && job.result?.file) { setCurrent(String(job.result.file)); refresh(); }
  }, [job?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const m = useMemo(() => models.find((x) => x.id === modelId), [models, modelId]);
  const problem = videoProblem(m, prompt, image);
  const running = starting || job?.state === "running";

  async function setUp(torch: "cuda" | "cpu") {
    setErr("");
    try { setSetupId((await api.genSetup(modelId, { torch })).id); } catch (e) { setErr((e as Error).message); }
  }

  async function run() {
    if (starting) return;
    setErr("");
    setStarting(true);
    try { setJobId((await api.genVideo({ model: modelId, prompt, image: m?.image && image ? image : undefined })).id); } catch (e) { setErr((e as Error).message); }
    finally { setStarting(false); }
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "360px 1fr", flex: 1, minHeight: 0 }}>
      <div style={{ overflowY: "auto", padding: 18, borderRight: "1px solid var(--border)" }} className="col">
        {models.length === 0 && !err && <div className="dim">No video models were reported by the engine. Update ArcFlare, then reopen this tab.</div>}
        <Field label="model">
          <select className="select" value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {models.map((x) => <option key={x.id} value={x.id}>{x.label}{x.installed ? "" : " (not installed)"} · {x.params} · ~{x.vram} GB</option>)}
          </select>
        </Field>
        {m && <div className="dim" style={{ fontSize: 13 }}>{m.note}</div>}
        {m?.licenseWarning && (
          <div className="panel" style={{ padding: 12, borderColor: "var(--accent)", fontSize: 13 }}>
            <b>{m.license}</b>: {m.licenseWarning}. Register with the licensor before using clips commercially. This is not legal advice; see /licenses.
          </div>
        )}
        {m && !m.installed && (
          <div className="panel" style={{ padding: 12, borderColor: "var(--accent)" }}>
            <div style={{ fontSize: 13, marginBottom: 10 }}>{m.label} isn't set up yet. Setup makes it its own Python environment and installs its packages (a few GB); the weights download on the first run.</div>
            <div className="row wrap">
              <button className="btn primary sm" onClick={() => setUp("cuda")}>set up (NVIDIA)</button>
              <button className="btn sm" onClick={() => setUp("cpu")}>set up (CPU / Mac)</button>
            </div>
            {setupJob && <div style={{ marginTop: 10 }}><JobStatus job={setupJob} /><div className="log" style={{ marginTop: 6 }}>{setupJob.log.slice(-8).join("\n")}</div></div>}
          </div>
        )}
        {m && !m.imageOnly && (
          <Field label="prompt"><textarea className="textarea" rows={5} value={prompt} placeholder="a small boat crossing a calm bay at sunrise" onChange={(e) => setPrompt(e.target.value)} /></Field>
        )}
        {m?.imageOnly && (
          <Field label="motion (optional)"><textarea className="textarea" rows={3} value={prompt} placeholder="the camera slowly pulls back" onChange={(e) => setPrompt(e.target.value)} /></Field>
        )}
        {m?.image && (
          <Field label={m.imageOnly ? "starting picture" : "starting picture (optional)"}>
            <div className="row">
              <input className="input" value={image ? baseName(image) : ""} readOnly placeholder="png, jpg or webp" />
              <button className="btn sm" onClick={async () => { const p = await api.pickFile({ filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "webp"] }] }); if (p) setImage(p); }}>choose…</button>
              {image && <button className="btn ghost sm" onClick={() => setImage("")}>clear</button>}
            </div>
          </Field>
        )}
        <button className="btn primary" onClick={run} disabled={running || !m?.installed || !!problem}>{running ? "generating…" : "generate"}</button>
        {m?.installed && problem && <div className="dim" style={{ fontSize: 12 }}>{problem}</div>}
        {err && <div className="err">{err}</div>}
        {job && <JobStatus job={job} />}
        {job?.state === "failed" && <div className="dim" style={{ fontSize: 12 }}>Nothing was saved. Check the log above; running out of GPU memory is the usual cause, so close other programs and try again.</div>}
      </div>

      <div style={{ display: "flex", flexDirection: "column", minHeight: 0, overflowY: "auto" }}>
        <div className="gridbg" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", minHeight: 240, padding: 20 }}>
          {current
            ? <video key={current} controls loop src={fileUrl(current)} style={{ maxWidth: "100%", maxHeight: "100%", border: "1px solid var(--border)" }} />
            : <EmptyState seed="studio-video" title="Your clips appear here">
                Describe a clip, or choose a picture to animate, then press <b>generate</b>. It runs on this GPU and can take many minutes; nothing is uploaded.
              </EmptyState>}
        </div>
        {current && (
          <div className="row" style={{ padding: "8px 14px", borderTop: "1px solid var(--border)" }}>
            <span className="mono dim truncate grow" style={{ fontSize: 12 }}>{baseName(current)}</span>
            <button className="btn sm" onClick={() => api.saveAs(current, { filters: [{ name: "MP4", extensions: ["mp4"] }] }).catch((e) => setErr((e as Error).message))}>save as…</button>
            <button className="btn sm" onClick={() => api.reveal(current)}>reveal</button>
          </div>
        )}
        {recent.length > 1 && (
          <Panel title={`recent · ${recent.length}`} bodyClass="">
            <div className="row" style={{ overflowX: "auto", padding: 8, gap: 8 }}>
              {recent.slice(0, 30).map((f) => (
                <button key={f.path} className="btn sm" title={f.name} onClick={() => setCurrent(f.path)}
                  style={f.path === current ? { borderColor: "var(--accent)" } : undefined}>{f.name.replace(/^video-/, "").replace(/\.mp4$/, "")}</button>
              ))}
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
