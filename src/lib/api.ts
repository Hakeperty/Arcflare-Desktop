// The typed contract between the UI and the main process. Every screen talks
// to the engine through these functions; electron/preload.js is the only door.

type Envelope<T> = { ok: true; value: T } | { ok: false; error: string; log?: string | null };

declare global {
  interface Window {
    arc: {
      platform: string;
      invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<Envelope<T>>;
      on(event: string, fn: (payload: any) => void): () => void;
    };
  }
}

export class ApiError extends Error {
  log: string | null;
  constructor(message: string, log?: string | null) {
    super(message);
    this.log = log ?? null;
  }
}

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const r = await window.arc.invoke<T>(channel, ...args);
  if (!r.ok) throw new ApiError(r.error, r.log);
  return r.value;
}

export const on = (event: string, fn: (payload: any) => void) => window.arc.on(event, fn);
export const platform = () => window.arc.platform;

// ------------------------------------------------------------------ types ----

export type SystemInfo = {
  platform: string;
  arch: string;
  engineVersion: string;
  gpu: { freeGb: number | null; totalGb: number | null };
  ramGb: number;
  llamaServer: string | null;
  serverRunning: boolean;
  loaded: LoadedModel | null;
  python: string | null;
  home: string;
};

export type LocalModel = {
  id: string;
  name: string;
  file: string;
  sizeGb: number;
  quant: string;
  trainCtx: number | null;
  moe: string | null;
  vision: boolean;
  bestCtx: number | null;
  fits: boolean | null;
};

export type LoadedModel = { id: string; servedId: string; port: number; ctx: number; name: string; offloaded?: boolean };

export type ModelProgress = {
  id: string;
  stage: "planning" | "reloading" | "server-starting" | "server-ready" | "loading" | "retry" | "loaded" | "failed";
  ms?: number;
  ctx?: number;
  reason?: "batch" | "context" | "offload";
  reducedFrom?: number | null;
  offloaded?: boolean;
  error?: string;
};

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
/** Tokens the conversation took at the last reply (null when the server did not say), and how many older messages were not sent. */
export type ContextUse = { model: string; tokens: number | null; ctx: number; dropped: number };
export type ChatResult = { text: string; tokPerSec: number | null; use: ContextUse };

export type GenModel = {
  id: string;
  kind: "3d" | "tts" | "video" | "image";
  label: string;
  params: string;
  vram: number;
  note: string;
  cloning: boolean;
  instruct: boolean;
  text: boolean;
  texture: boolean;
  installed: boolean;
  weights: boolean;
  voices: string[] | null;
  defaultVoice: string | null;
  image: boolean;
  imageOnly: boolean;
  license: string | null;
  licenseWarning: string | null;
  gated: string | null; // why the maker wants a sign-in before the download
  hf: string | null;
};

export type Job = {
  id: string;
  kind: "3d" | "tts" | "video" | "image" | "setup" | "download" | "engine" | "game" | "board";
  title: string;
  state: "running" | "done" | "failed" | "cancelled";
  stage: string;
  progress: number | null;
  log: string[];
  result: { file?: string; seconds?: number; faces?: number; ms?: number; [k: string]: unknown } | null;
  error: string | null;
  stderr?: string[] | null;
  started: number;
  /** When it stopped running (done, failed or cancelled); null while it runs. */
  ended?: number | null;
};

export type ImageModels = { sd: string | null; models: { path: string; name: string; sizeGb: number }[] };

export type HubModel = {
  slug: string; name: string; author: string; description: string; category: string; tags: string[];
  license: string; commercial: boolean | null; defaultSize: string; vram: string; run: string;
  runnable: boolean; featured: boolean; url: string;
  fit: "fits" | "tight" | "no" | "unknown";
  plan: { kind: "pull" | "gen" | "arc" | "none"; ref?: string; id?: string };
};

/** A base model an Arc can run on. */
export type ArcBase = { slug: string; ref: string; gb: number; license: string };

/** One of ArcFlare's own models, as the app may show it: never its instructions. */
export type Arc = {
  id: string; name: string; side: "standard" | "abliterated"; group: "general" | "task" | "security";
  focus: string; description: string; needs?: ("web" | "desktop")[]; bases: ArcBase[];
  /** What it would run on here: the base, whether that is downloaded, and whether it fits the free memory. */
  pick: { base: ArcBase; installed: boolean; fits: boolean; modelId: string | null; recommended: ArcBase };
};

/** A skill in the store: instructions the agent loads for one kind of task. */
export type StoreSkill = {
  id: string; name: string; description: string; category: string; uses: string[]; text: string;
  installed: boolean; fromStore: boolean; current: boolean;
};

/** A skill on this computer. Off: still installed, but the agent is not offered it. */
export type LocalSkill = { name: string; description: string; enabled: boolean };

/** An MCP server in the store. `runs` is the command a third-party one would start. */
export type StoreMcp = {
  id: string; name: string; by: string; description: string; ours: boolean; runs: string | null;
  needs: string | null; hasNeeds: boolean; argument: { name: string; about: string; required: boolean } | null;
  homepage: string | null; installed: boolean;
};

export type StoreList = { available: boolean; source: "live" | "cache" | "bundled" | "none"; skills: StoreSkill[]; mcp: StoreMcp[] };

export type ArcList = {
  available: boolean; active: string | null; freeGb: number | null;
  source: "live" | "cache" | "builtin" | "none"; notice: string[]; arcs: Arc[];
};

export type Settings = {
  llamaServer: string; memoryProfile: string; studioVram: "auto" | "keep";
  sdcpp: string; imageModelsDir: string; comfyUrl: string; genPython: string; arcproof: string; arclab: string; stopServerOnQuit: boolean;
  desktopUpdates: boolean;
  /** The agent's tool switches, shared with the `arcflare` command. */
  tools: AgentSwitches;
  /** The Arc in use, if one is chosen. */
  arc: string | null;
};

/** ArcFlare's own tools, each switched on or off for the agent. */
export type AgentSwitches = { machine?: boolean; desktop?: boolean; web?: boolean };

export type Harness = { id: string; label: string; installed: boolean; builtin: boolean; bin: string | null };
export type StudioFile = { path: string; name: string; bytes: number; mtime: number };

// ----------------------------------------------------------------- calls ----

export const api = {
  systemInfo: () => call<SystemInfo>("sys:info"),
  settings: () => call<Settings>("settings:get"),
  saveSettings: (patch: Partial<Settings> & AgentSwitches) => call<boolean>("settings:set", patch),

  models: () => call<LocalModel[]>("models:list"),
  loadModel: (id: string, opts?: { ctx?: number }) => call<LoadedModel>("models:load", id, opts ?? {}),
  unloadModel: () => call<void>("models:unload"),

  // code: false when the answer is never a program (a rewrite, a greeting), so the model is not given ArcProof's guide.
  // think: false when a short answer is wanted, which a thinking model could otherwise use up before it begins.
  chat: (requestId: string, payload: { messages: ChatMessage[]; temperature?: number; maxTokens?: number; code?: boolean; think?: boolean }) =>
    call<ChatResult>("chat:send", requestId, payload),
  stopChat: (requestId: string) => call<void>("chat:stop", requestId),
  planEdit: (req: { instruction: string; selection: unknown; ops: string[] }) => call<unknown[] | null>("edit:plan", req),

  genStatus: () => call<GenModel[]>("gen:status"),
  genSetup: (id: string, opts?: { torch?: string; torchFrom?: string; texture?: boolean }) => call<Job>("gen:setup", id, opts ?? {}),
  gen3d: (opts: { model: string; image?: string; prompt?: string; steps?: number; octree?: number; faces?: number; seed?: number; texture?: boolean }) =>
    call<Job>("gen:3d", opts),
  tts: (opts: { model: string; text: string; voice?: string; ref?: string; refText?: string; lang?: string; instruct?: string; speed?: number }) =>
    call<Job>("gen:tts", opts),

  genVideo: (opts: { model: string; prompt: string; image?: string }) => call<Job>("gen:video", opts),

  imageModels: () => call<ImageModels>("image:models"),
  generateImage: (opts: {
    backend: "sdcpp" | "comfy" | "engine"; model?: string; workflow?: string; prompt: string; negative?: string;
    width?: number; height?: number; steps?: number; cfg?: number; seed?: number; sampler?: string;
    initImage?: string; strength?: number; lowVram?: boolean;
  }) => call<Job>("image:generate", opts),
  comfyStatus: () => call<{ up: boolean; version?: string; devices?: string[]; error?: string }>("comfy:status"),

  checkCircuit: (design: string) => call<Job>("arclab:check", design),

  jobs: () => call<Job[]>("jobs:list"),
  cancelJob: (id: string) => call<void>("jobs:cancel", id),

  hub: (refresh?: boolean) => call<{ source: string; url: string; ageText: string; freeGb: number | null; notice: string[]; models: HubModel[] }>("hub:catalogue", !!refresh),
  hubInstall: (slug: string, accept?: boolean) => call<Job>("hub:install", slug, !!accept),
  store: (refresh?: boolean) => call<StoreList>("store:list", !!refresh),
  storeSkillAdd: (id: string) => call<StoreList>("store:skillAdd", id),
  storeSkillRemove: (id: string) => call<StoreList>("store:skillRemove", id),
  skills: () => call<LocalSkill[]>("skills:list"),
  skillSet: (name: string, on: boolean) => call<LocalSkill[]>("skills:set", name, on),
  storeMcpAdd: (id: string, extra: string[], accept: boolean) => call<StoreList>("store:mcpAdd", id, extra, accept),
  storeMcpRemove: (id: string) => call<StoreList>("store:mcpRemove", id),
  arcs: (refresh?: boolean) => call<ArcList>("arcs:list", !!refresh),
  arcUse: (id: string | null) => call<{ active: string | null; loaded: LoadedModel | null }>("arcs:use", id),
  arcInstall: (id: string, accept?: boolean) => call<Job>("arcs:install", id, !!accept),

  harnesses: () => call<Harness[]>("harness:list"),
  launchHarness: (id: string, modelId?: string) => call<boolean>("harness:launch", id, modelId),

  pickFile: (opts?: { directory?: boolean; filters?: { name: string; extensions: string[] }[]; title?: string }) =>
    call<string | null>("files:pick", opts ?? {}),
  saveAs: (src: string, opts?: { filters?: { name: string; extensions: string[] }[] }) => call<string | null>("files:saveAs", src, opts ?? {}),
  writeBytes: (name: string, bytes: ArrayBuffer) => call<string>("files:writeBytes", name, bytes),
  reveal: (p: string) => call<boolean>("files:reveal", p),
  openStudioFolder: () => call<void>("files:openStudio"),
  studioFiles: (kind: "image" | "mesh" | "audio" | "video") => call<StudioFile[]>("files:list", kind),
  openExternal: (url: string) => call<boolean>("open:external", url),
};

/** A URL the page can load a local file from (images, meshes, audio). */
export function fileUrl(p: string, bust?: number): string {
  // A fixed host and the path as a query parameter: arcfile is a "standard"
  // scheme, and a Windows drive letter in the path part would parse as a host.
  return `arcfile://local/?p=${encodeURIComponent(p)}${bust ? `&v=${bust}` : ""}`;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

// ------------------------------------------------------------ phone (rc) ----

export type RcTurn = { role: "user" | "assistant"; content: string; from?: "phone" | "desktop"; use?: ContextUse };
export type RcStatus = {
  on: boolean; connected: boolean; clients: number; relay: string; link: string; keyHint: string;
  qrSvg: string; note: string; busy: boolean; history: RcTurn[];
};
export type RcTurnEvent =
  | { phase: "start"; requestId: string; text: string; from: "phone" | "desktop" }
  | { phase: "done"; requestId: string; text: string; tokPerSec: number | null }
  | { phase: "error"; requestId: string; error: string };

export const rc = {
  start: () => call<RcStatus>("rc:start"),
  stop: () => call<RcStatus>("rc:stop"),
  status: () => call<RcStatus>("rc:status"),
  say: (text: string) => call<boolean>("rc:say", text),
  clear: () => call<boolean>("rc:clear"),
};

// --------------------------------------------------------------- updates ----

export type UpdateStatus = {
  state: "idle" | "checking" | "available" | "downloading" | "ready" | "error" | "unsupported";
  /** The new version, when there is one. */
  version: string | null;
  percent: number | null;
  notes: string | null;
  /** Release page, for builds that can't install in place (macOS, .deb). */
  url: string | null;
  error: string | null;
  lastChecked: number | null;
  current: string;
  /** install: replaces itself · link: points at the release page · none: development build */
  mode: "install" | "link" | "none";
};

export const updates = {
  status: () => call<UpdateStatus>("update:status"),
  check: () => call<UpdateStatus>("update:check"),
  install: () => call<boolean>("update:install"),
};

// ----------------------------------------------------------------- agent ----

/** What an approval card shows. */
export type AgentPreview =
  | { type: "command"; text: string; more: number; cwd: string | null }
  | { type: "diff"; file: string; isNew: boolean; del: number; add: number; rows: { sign: string; text: string }[] }
  | { type: "call"; name: string; text: string }
  | { type: "text"; text: string };

/** A question the agent is asking (or asked): attached to its tool card. */
export type AgentApproval = {
  id: string; what: string; state: string; preview?: AgentPreview; canEdit?: boolean;
  ran?: string; reason?: string;
};

/** How a card is answered. `session` allows this kind for the rest of the session. */
export type AgentDecision =
  | { action: "allow"; session?: boolean }
  | { action: "deny" }
  | { action: "skip"; reason?: string }
  | { action: "edit"; command: string };

export type AgentItem =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "assistant"; content: string; reasoning: string; done: boolean }
  | { id: string; kind: "tool"; name: string; detail: string; args: string; out: string | null; state: "running" | "done" | "error" | "skipped"; approval?: AgentApproval }
  | { id: string; kind: "approval"; what: string; detail: string; state: string; approval?: AgentApproval }
  | { id: string; kind: "note"; text: string }
  | { id: string; kind: "error"; text: string };

export type AgentStats = { steps: number; toolCalls: number; tokPerSec: number | null; seconds: number };

export type AgentSession = {
  sessionId: string; folder: string; branch: string | null; model: string | null;
  auto: boolean; machine: boolean; desktop: boolean; web: boolean;
  /** The Arc whose instructions this session runs under, by name. */
  arc: string | null;
  /** False on an engine from before desktop control and the web had their own switches. */
  switches: boolean;
  busy: boolean; stopping: boolean;
  notes: string[]; stats: AgentStats | null; items: AgentItem[];
};

export type AgentStatusEvent = { sessionId: string; busy: boolean; stopping: boolean; auto: boolean; stats: AgentStats | null; model: string | null };
export type AgentItemEvent = { sessionId: string; item: AgentItem };
export type AgentDeltaEvent = { sessionId: string; itemId: string; kind: "content" | "reasoning"; text: string };

export type SessionSource = "app" | "cli" | "phone";
export type SessionSummary = { source: SessionSource; id: string; title: string; folder: string; model: string | null; updated: string };
export type SessionTranscript = { source: SessionSource; id: string; folder: string; model: string | null; messages: { role: string; text: string }[] };

export const sessions = {
  list: () => call<SessionSummary[]>("sessions:list"),
  read: (source: SessionSource, id: string) => call<SessionTranscript>("sessions:read", source, id),
};

/** What a person can put on an answer. The model reads the first two with their next message. */
export const MARKS = ["good", "not right", "come back to this"] as const;
export type Mark = (typeof MARKS)[number];

export type ThreadMessage = {
  id: string; role: "user" | "model"; text: string; at: number;
  /** Answers only. */
  marks?: Mark[]; tokPerSec?: number | null; dropped?: number;
  /** Stopped or failed on the way. */
  cut?: boolean;
  /** Why it failed, when the thread has gone on since. */
  note?: string;
  /** What the agent did for this answer, in a project with a folder. */
  items?: AgentItem[];
};

export type Thread = {
  id: string; state: "waiting" | "working" | "answered" | "stopped" | "failed";
  /** When it got in line: the lowest goes first. */
  queued: number;
  /** Why it stopped or failed. */
  note: string | null;
  seen: boolean; done: boolean;
  /** The agent waits for a yes or no. */
  asks: boolean;
  messages: ThreadMessage[];
};

export type Project = { id: string; name: string; about: string; folder: string | null; created: number; threads: Thread[] };
/** `hold`: why no thread gets its turn now, or null. */
export type ProjectList = { hold: string | null; projects: Project[] };
export type ProjectThreadEvent = { projectId: string; hold: string | null; thread: Thread };

export const projects = {
  list: () => call<ProjectList>("projects:list"),
  /** Makes a project (id null) or changes one. Returns its id. */
  save: (id: string | null, p: { name: string; about: string; folder: string | null }) => call<string>("projects:save", id, p),
  remove: (id: string) => call<void>("projects:remove", id),
  post: (id: string, text: string) => call<Thread>("projects:post", id, text),
  reply: (id: string, thread: string, text: string) => call<Thread>("projects:reply", id, thread, text),
  mark: (id: string, thread: string, message: string, mark: Mark) => call<void>("projects:mark", id, thread, message, mark),
  seen: (id: string, thread: string) => call<void>("projects:seen", id, thread),
  done: (id: string, thread: string, on: boolean) => call<void>("projects:done", id, thread, on),
  stop: (id: string, thread: string) => call<void>("projects:stop", id, thread),
  again: (id: string, thread: string) => call<void>("projects:again", id, thread),
  answer: (id: string, thread: string, approvalId: string, d: AgentDecision) => call<boolean>("projects:answer", id, thread, approvalId, d),
};

export type GameFolder = { folder: string; files: Record<string, string> };
export type GameProblem = { file: string | null; line: number; column: number; code: string; text: string; hint: string; example: string };
export type GameCheck = { proven: boolean; problems: GameProblem[] };

export const game = {
  recent: () => call<string[]>("game:recent"),
  open: (folder: string) => call<GameFolder>("game:open", folder),
  make: (folder: string, kind: "lanternfall" | "first") => call<GameFolder>("game:make", folder, kind),
  /** `before` is what the file held when it was read (null: new); leave it out to write over whatever is there. */
  write: (folder: string, name: string, text: string, before?: string | null) => call<void>("game:write", folder, name, text, before),
  /** Both are jobs whose result is a GameCheck. */
  check: (folder: string) => call<Job>("game:check", folder),
  play: (folder: string, level: string) => call<Job>("game:play", folder, level),
};

/** What is known about ArcProof's compiler: the one here, and the newest release (null: none for this system, or not known). */
export type ArcProofState = {
  /** The one the Game tab uses, and the one chosen in Settings, whether it is there or not. */
  compiler: string | null; chosen: string | null;
  /** The one in ArcFlare's folder. `byHand`: ArcFlare did not put it there, so its version is not known. */
  installed: boolean; version: string | null; byHand: boolean;
  release: { version: string; bytes: number } | null;
  update: boolean; canLook: boolean;
  note: string | null; error: string | null; job: string | null; page: string | null;
};

export const arcproof = {
  /** `asked`: look for a release now, even when the app does not do that by itself. */
  state: (asked = false) => call<ArcProofState>("arcproof:state", asked),
  /** Installs or updates. Returns the job to watch. */
  install: () => call<Job>("arcproof:install"),
  /** Whether to say, this once, that ArcProof can be installed: true only for the first request for a new program. */
  offer: (text: string, folder?: string) => call<boolean>("arcproof:offer", text, folder ?? null),
};

export const agent = {
  recent: () => call<string[]>("agent:recent"),
  open: (folder: string, opts?: AgentSwitches) => call<AgentSession>("agent:open", folder, opts ?? {}),
  state: (id: string) => call<AgentSession>("agent:state", id),
  send: (id: string, text: string) => call<{ ok: boolean; stats: AgentStats | null }>("agent:send", id, text),
  stop: (id: string) => call<boolean>("agent:stop", id),
  answer: (id: string, approvalId: string, d: AgentDecision) => call<boolean>("agent:answer", id, approvalId, d),
  auto: (id: string, on: boolean) => call<boolean>("agent:auto", id, on),
  clear: (id: string) => call<AgentSession>("agent:clear", id),
  close: (id: string) => call<void>("agent:close", id),
};
