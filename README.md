# ArcFlare Desktop

ArcFlare without the command line. Chat with models on your own GPU, make images,
3D models and speech in the studio, and open your coding tools pointed at your
local model. Windows, macOS and Linux.

It is a face on the [ArcFlare engine](https://github.com/Hakeperty/ArcFlare-Code):
the app runs the engine's own code for finding models, sizing the context to your
free VRAM, supervising llama.cpp, and generating 3D and speech. So the app and
the `arcflare` command never disagree, and they share one settings file
(`~/.arcflare/config.json`).

## What's in it

| | |
| --- | --- |
| **Chat** | Conversations kept locally. Streaming replies, collapsible reasoning, stop, retry, per-chat system prompt, tok/s. Pick a model and it loads at the largest context that fits. Attach text and code files, copy an answer, edit a question and ask again, search your chats, save one as Markdown. |
| **Projects** | Post everything that has to be done in one main chat. Each message becomes its own thread, and the threads take turns on the model, the one that waited longest first. You see which are working, waiting, answered or asking you something, reply in a thread, and mark an answer good, not right, or to come back to. The model reads the first two with your next message in that thread. Give a project a folder and its threads are the coding agent, which asks before it changes or runs something; while it asks, the other threads wait. |
| **Phone** | Press **phone** in the title bar and scan the QR code: your phone gets a chat with the model on this computer, from any network. It's the same relay and key as `/rc` in the CLI. The app only makes outbound HTTPS requests, so nothing listens on a port. The conversation shows in Chat as **phone**, and you can type into it from either side. |
| **Agent** | The ArcFlare coding agent on a folder you pick, in a window: the same tools, skills and MCP servers as `arcflare agent`. Every file it reads and writes shows as a card; each shell command and MCP call asks first, with **allow**, **allow for this session** and **deny**. **Auto mode** skips the questions (with a warning). **Stop** ends the turn at once. Three switches choose which of ArcFlare's own tools it gets: **machine tools** (run, build, test, Blender, generators), **desktop** (see the screen, mouse and keyboard) and **web** (search and read pages). They are remembered in the shared settings file, and the model is told which are on. Uses the model loaded in the app; a 20–35B coding model works best. A folder's own `.mcp.json` stays behind the same trust gate as in the CLI. |
| **Studio · Image** | stable-diffusion.cpp on this machine (SD 1.5, SDXL, FLUX checkpoints), your own ComfyUI workflow when ComfyUI is running, or FLUX.1 schnell, which the app sets up for you (a 34 GB download, for a GPU with 24 GB). One click sends an image to 3D. |
| **Studio · 3D** | Hunyuan3D and TripoSR, from an image or a description. Then **point and ask**: paint a soft selection on the model, type "make this bigger", "smooth it", "paint it red" or "pull it up a bit", and it changes just that part. Undo/redo, export `.glb`. |
| **Studio · Speech** | Qwen3-TTS, Kokoro, Chatterbox, VoxCPM2, OuteTTS. Preset voices, tone, voice cloning. |
| **Studio · Game** | Make a small game in ArcProof: paint levels, draw tiles and sprites or import a PNG, or let a chat model draw them in steps from simple shapes, edit the program, check it and play it. Checking and playing need the ArcProof compiler, which only exists for Linux (x86-64) so far: the tab offers to install it. |
| **Studio · Flow** | A node graph that chains the tools: prompt → rewrite with the chat model → image → 3D, or text → speech. On Linux, with the folder of ArcLab chosen in Settings, also text → circuit board: the chat model designs a board from your idea in tscircuit, ArcLab checks its circuit, and the model fixes what ArcLab found, until it passes or the tries are used up. You see every design, and can look and say what to change after each check. ArcLab is not part of the app: [its page](https://github.com/Hakeperty/ArcLab) has the steps to install it. |
| **Models** | What's on this machine, and the arcflare.net hub marked fits / tight / too big against your free VRAM, with one-click download. The hub has the same shelves as the site: all models, cybersecurity, arcs and abliterated, with cybersecurity and arcs again inside abliterated. Downloading an abliterated build shows its notice first. |
| **Arcs** | Models → Arcs: ArcFlare's own models. Each is an open base (Apache-2.0 or MIT) picked for your free VRAM, running under ArcFlare's instructions. **Use** loads the base and sets the Arc for Chat and the Agent; its instructions are added in the main process and never shown. The choice is the same `arc` setting `arcflare arcs use` writes. |
| **Harnesses** | Open OpenCode, Hermes, Codex or the ArcFlare agent in a terminal, already pointed at your model. |

## ArcProof first

When the compiler of ArcProof, ArcFlare's own proven language, is on your computer, Chat and the agent write new programs in it, unless you name
another language or your project is written in one. The Arcs are told so most strongly and always have the guide to the language with them. It is
the same as in the CLI, whose README has the details. The skill `arcproof` switches it on and off.

The Game tab and **Settings → ArcProof** install the compiler when you press the button, less than 2 MB from the
[releases of ArcProof](https://github.com/Hakeperty/ArcProof/releases) on GitHub: the compiler, its guide, its library and
[its licence](https://github.com/Hakeperty/ArcProof/blob/main/LICENSE). You see the progress and can cancel. The download is checked, and the new
compiler is tried before it takes the place of an old one. A newer version is shown there too, and is installed when you press **update**. The
command `arcflare arcproof` does the same, in the same folder. On a system without a compiler the tab says so, and offers it when a release has one.
The app looks for a new version at most every 6 hours, and not by itself when update checks are off.

## How editing a 3D model works

Generated meshes are welded on load, so neighbouring faces share vertices. A
selection is a weight per vertex: the brush sets full weight at its centre, fading
to nothing at its edge, and every operation is scaled by that weight. Edits blend
into the surrounding surface instead of tearing a step into it.

The instruction is turned into operations (scale, stretch, move, inflate, smooth,
flatten, rotate, paint, delete) by the chat model you have loaded. It gets the
instruction plus a summary of the selection (size, centre, which way it faces) and
replies with JSON that is validated and clamped before anything is applied. With
no chat model loaded, a keyword parser handles the common requests.

## Performance

- **One GPU, shared fairly.** With "auto" (the default), a studio job that won't fit
  next to the chat model unloads it first. Chat reloads it when you send the next
  message.
- **Warm generators.** 3D and speech run through resident workers that keep the
  last model loaded between jobs. They unload after 10 idle minutes and exit after
  30.
- **The 3D view renders on demand.** It draws when something changes, not 60 times
  a second, so it isn't competing with generation for the GPU.
- **No styling framework at runtime.** One plain stylesheet.

## Develop

Needs Node 18+ and a clone of the engine next to this one:

```
C:\Users\you\ArcFlare-Code      the engine (github.com/Hakeperty/ArcFlare-Code)
C:\Users\you\ArcFlare-Desktop   this app
```

```bash
npm install
npm start          # build the UI and open the app
npm run dev        # live-reloading UI
npm run typecheck
```

`package.json` takes the engine from `file:../ArcFlare-Code`. For a release
build from a clean machine, switch it to `github:Hakeperty/ArcFlare-Code`.

## Package

```bash
npm run dist:win     # NSIS installer
npm run dist:mac     # .dmg (build on a Mac)
npm run dist:linux   # AppImage, .deb and Arch .pacman, for x64 and arm64 (pacman needs bsdtar)
```

The engine is unpacked from the app archive, because Python workers can't read
files inside it.

Releases are built by `.github/workflows/release.yml`: push a `v*` tag and it
builds on Windows, macOS and Linux and attaches the installers, `latest*.yml`
and blockmaps to a GitHub release.

## Updates

The app checks the GitHub releases 10 seconds after it starts and every 6 hours
(electron-updater, `electron/updater.js`). On Windows and the Linux AppImage it
downloads the new version in the background, then shows **ready · restart** in
the title bar. It installs when you click that, or the next time you quit,
never in the middle of a session. The macOS builds aren't signed, so
Squirrel.Mac can't replace them, and `.deb` installs belong to apt. There the
title bar says **update available** and opens the release page instead.

Settings → updates has **check now**, the current version, and a switch to turn
checking off (`desktopUpdates` in `~/.arcflare/config.json`). Development runs
(`npm run dev`) never check.

## Help and contact

Questions and help: [arcflare.owner@gmail.com](mailto:arcflare.owner@gmail.com). News: [Bluesky](https://bsky.app/profile/arc-flare.bsky.social). Bugs: [arcflare.net/report](https://arcflare.net/report).

## Licence

MIT

The games and the ArcProof library in `electron/game-template` are not under the MIT licence: see `LICENSE.txt` there.
