// First-run setup: the few facts the welcome screen needs that the rest of the
// app doesn't — which GPU this is (so we can name the right llama.cpp build),
// a fresh search for llama-server, a folder to unzip one into, and whether
// setup has been done. Everything else the wizard uses (system info, the hub,
// downloads, loading, chat) is the app's existing IPC.
//
// The engine can download llama.cpp itself (`arcflare engine install` picks the
// build for this machine), so the wizard offers that as one button. Naming the
// file and linking the official releases stays as the way to do it by hand.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { shell } = require("electron");

const serve = require("arcflare/lib/serve");
const engine = require("arcflare/lib/engine");

const RELEASES = "https://github.com/ggml-org/llama.cpp/releases/latest";

let gpuCache = null;

// Output of a program, or "" (missing, failed or timed out). Asynchronous: PowerShell
// can take seconds to start, and the window must not freeze meanwhile.
const output = (cmd, args, timeout) => new Promise((resolve) =>
  execFile(cmd, args, { encoding: "utf8", timeout, windowsHide: true }, (_e, stdout) => resolve(stdout || "")));

/** The graphics card's name and vendor, from the OS. Cached; never rejects. */
function gpu() {
  if (!gpuCache) gpuCache = detectGpu();
  return gpuCache;
}

async function detectGpu() {
  let names = [];
  try {
    if (process.platform === "win32") {
      const out = await output("powershell.exe", ["-NoProfile", "-Command",
        "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"], 8000);
      names = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    } else if (process.platform === "linux") {
      const out = await output("sh", ["-c", "lspci 2>/dev/null | grep -Ei 'vga|3d|display'"], 5000);
      names = out.split("\n").map((s) => s.replace(/^.*?: /, "").trim()).filter(Boolean);
      // lspci is a package many systems do not have, and it is not there inside an AppImage's view of
      // some hosts. The kernel always says who made each card.
      if (!names.length) names = linuxCardsFromSys();
    } else if (process.platform === "darwin") {
      names = [os.cpus()[0]?.model?.includes("Apple") ? "Apple silicon" : "Mac GPU"];
    }
  } catch { /* unknown */ }
  // Prefer a discrete card over integrated graphics when there are several.
  const pick = names.find((n) => /nvidia|geforce|rtx|radeon rx|arc a/i.test(n)) || names[0] || null;
  const vendor = !pick ? "unknown"
    : /nvidia|geforce|rtx|quadro|tesla/i.test(pick) ? "nvidia"
    : /amd|radeon/i.test(pick) ? "amd"
    : /intel/i.test(pick) ? "intel"
    : /apple/i.test(pick) || process.platform === "darwin" ? "apple"
    : "unknown";
  return { name: pick, vendor };
}

/** Linux: each graphics card's maker, from /sys/class/drm (PCI vendor ids). */
function linuxCardsFromSys(root = "/sys/class/drm") {
  const VENDORS = { "0x10de": "NVIDIA graphics", "0x1002": "AMD Radeon graphics", "0x8086": "Intel graphics" };
  const out = [];
  try {
    for (const c of fs.readdirSync(root).filter((n) => /^card\d+$/.test(n))) {
      let id = "";
      try { id = fs.readFileSync(path.join(root, c, "device", "vendor"), "utf8").trim().toLowerCase(); } catch { continue; }
      if (VENDORS[id] && !out.includes(VENDORS[id])) out.push(VENDORS[id]);
    }
  } catch { /* no /sys: not Linux, or a sandbox */ }
  return out;
}

/**
 * Which llama.cpp release file fits this machine, in words a person can match
 * against the release page, and the folder ArcFlare looks in by default.
 */
function suggestBuild(vendor, p = process.platform, cpu = process.arch) {
  const home = os.homedir();
  if (p === "darwin") {
    return {
      backend: "metal",
      file: cpu === "arm64" ? "llama-…-bin-macos-arm64.tar.gz" : "none: llama.cpp publishes no Intel Mac build",
      why: cpu === "arm64" ? "Macs use Metal, built into the macOS build."
        : "llama.cpp publishes a macOS build for Apple silicon only. On an Intel Mac, install llama.cpp another way (see its install guide) and point ArcFlare at llama-server.",
      folder: path.join(home, "llamacpp"),
    };
  }
  const arch = cpu === "arm64" ? "arm64" : "x64";
  if (vendor === "nvidia" && p === "win32") {
    return { backend: "cuda", file: `llama-…-bin-win-cuda-${arch === "arm64" ? "13.5" : "12.4 or 13.5"}-${arch}.zip (and the matching cudart-… zip next to it)`,
      why: "CUDA is fastest on NVIDIA cards. Take 13.5 only if your driver supports it, otherwise 12.4.", folder: path.join(home, "llamacpp", "cuda") };
  }
  // Linux releases are .tar.gz, named "ubuntu" but built to run on other distributions too.
  if (vendor === "nvidia") {
    return { backend: "cuda", file: `llama-…-bin-ubuntu-cuda-${arch === "arm64" ? "13.5" : "12.8 or 13.5"}-${arch}.tar.gz (and the matching cudart-… tar.gz, unpacked into the same folder as llama-server)`,
      why: "CUDA is fastest on NVIDIA cards. Take 13.5 only if your driver supports it, otherwise 12.8.", folder: path.join(home, "llamacpp", "cuda") };
  }
  return {
    backend: "vulkan",
    file: p === "win32" ? `llama-…-bin-win-vulkan-${arch}.zip` : `llama-…-bin-ubuntu-vulkan-${arch}.tar.gz`,
    why: vendor === "amd" ? "Vulkan works on every recent AMD card without extra drivers." : vendor === "intel" ? "Vulkan runs on Intel graphics." : "Vulkan works on most graphics cards.",
    folder: path.join(home, "llamacpp", "vulkan"),
  };
}

module.exports = function registerSetup(handle, eng) {
  // Can this engine download llama.cpp by itself? (`arcflare engine install`, engine 1.1 and later.)
  const canInstall = (() => { try { require.resolve("arcflare/lib/engine-install"); return !!(eng && eng.cliJob); } catch { return false; } })();

  // One button: the engine picks the build for this machine, downloads it, unpacks it and remembers it.
  handle("setup:install", () => {
    if (!canInstall) throw new Error("this version of the ArcFlare engine cannot download llama.cpp: get it from the releases page instead");
    return eng.cliJob("engine", "Download llama.cpp", ["engine", "install"]);
  });

  handle("setup:state", async () => {
    const c = serve.loadConfig();
    const g = await gpu();
    return {
      done: !!c.setupDone && !process.env.ARCFLARE_FORCE_SETUP,
      forced: !!process.env.ARCFLARE_FORCE_SETUP,
      // ARCFLARE_FORCE_SETUP=noengine: preview the "llama.cpp missing" path
      // without hiding a real install (development only).
      pretendNoEngine: process.env.ARCFLARE_FORCE_SETUP === "noengine",
      gpu: g,
      build: suggestBuild(g.vendor),
      canInstall,
      releases: RELEASES,
    };
  });

  // Look again (PATH, ~/llamacpp/*, common build folders) and remember a hit.
  handle("setup:find", () => {
    const found = engine.findServer(null);
    if (found) {
      const c = serve.loadConfig();
      serve.saveConfig({ ...c, llamaServer: found });
    }
    return found || null;
  });

  // Make the suggested folder and open it, so unzipping lands where we look.
  handle("setup:folder", async () => {
    const g = await gpu();
    const dir = suggestBuild(g.vendor).folder;
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
    return dir;
  });

  handle("setup:done", (done) => {
    const c = serve.loadConfig();
    serve.saveConfig({ ...c, setupDone: !!done });
    return true;
  });
};
module.exports.suggestBuild = suggestBuild;
module.exports.linuxCardsFromSys = linuxCardsFromSys;
