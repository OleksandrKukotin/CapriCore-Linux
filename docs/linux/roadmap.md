# CapriCore-Linux roadmap

What comes next for the Linux fork, in rough order. Updated 2026-11-29, after
the 2.0.0-alpha.2 release.

The [product roadmap](../../ROADMAP.md) has the longer-term epics and their Linux
status. The [Windows heritage](windows-heritage.md) page has the design rules and the
planned Linux mechanism for each feature. This page tracks the order of work.

## Where things stand

- Capri runs on Arch Linux under Wayland: developed on wlroots compositors
  (sway, labwc) and also tested on KDE Plasma 6. She chats through local models
  on `llama-server` or the
  [Claude Code bridge](../../README.md#chat-through-claude-code-no-model-download),
  roams on the layer-shell overlay, and sees the screen through `grim` on
  wlroots or Spectacle on KDE.
- She speaks through the eSpeak NG and Kokoro 82M CPU voices, which need no
  Python ([voice guide](../desktop-voice.md)).
- CI runs on Ubuntu and passes in about 2 minutes: 2109 JS tests, the Python
  unit tests, the recognition lock install and the ASR tests.
- Speech setup is ported to Node (`node tools/setup/setup.mjs`), but most Python
  locks are still the Windows ones.

## Next

### 1. Faster Claude Code chat

A reply through the bridge takes about 20 s, mostly because Capri's agent prompt
is large: persona plus about 30 tool descriptions the bridge cannot use.

- [ ] Measure where the time goes: CLI startup, prompt size, first token.
- [ ] Drop tool definitions and tool instructions from requests the bridge
      receives, since it cannot call tools.
- [ ] Only if startup still matters afterwards: a long-lived `claude` process
      per conversation (`--input-format stream-json`). Weigh its memory cost and
      history drift against the gain.

### 2. Companion window on Wayland

Tested on labwc with Electron 45 and `WAYLAND_DEBUG=1`. A Wayland client cannot
place its own window: `setPosition` is ignored while `getBounds()` echoes it,
and `getCursorScreenPoint()` reads 0,0. `setShape` never changes the input
region (`setIgnoreMouseEvents` does, but cannot be undone without a cursor).

- [x] Dragging the window: on Wayland the header is a `-webkit-app-region: drag`
      region, so the compositor moves it (`xdg_toplevel.move`).
- [x] Features that place the window (roaming, teleports, detach hops) run on
      the layer-shell overlay when it is built; without it, or on GNOME, they
      are off and Settings shows roaming as unavailable.
- [ ] Resizing. The edges poll the cursor, so they are hidden on Wayland.
      `resizable: true` would let the compositor resize (`xdg_toplevel.resize`),
      but Electron's Linux `resize` event cannot tell a user resize from Capri's
      own `setBounds` calls, and the size clamp would undo it. Mark Capri's own
      resizes first, then save the rest.
- [x] Out of her frame, only Capri's sprite and reply catch clicks: the
      overlay's input region (`main/layer-overlay.mjs`, `capri-overlay embed`).
- [x] Show the avatar through the layer-shell overlay: each overlay page
      renders offscreen, its changed regions stream to `capri-overlay`, and
      pointer events come back as page input. Roaming and teleports work.
- [x] Dropping Capri on the window returns her. Wayland hides the window's
      position, so Capri learns it from where the page sees the pointer after a
      drop (`main/window-origin.mjs`); the window glows while she is dragged.
- [ ] Perching on other windows needs their positions (window enumeration).
- [ ] HiDPI: overlay frames render at scale 1 and the compositor scales them.
- [ ] Inside the window, its transparent area still catches clicks.
      GNOME has no layer-shell and keeps the avatar in the window.

### 3. Speech

- [x] CPU voices without Python: the eSpeak NG system voice and Kokoro 82M
      (English, ONNX Runtime in Node). Both need `espeak-ng`.
- [ ] Recognition: the existing `asr-requirements.lock.txt` installs on Linux
      (CI proved it). Try `node tools/setup/setup.mjs recognition` on a real
      machine.
- [ ] Recompile the hashed and GPU locks for `x86_64-manylinux_2_28`: router,
      Qwen, and the legacy and Blackwell voice locks, all with
      `--generate-hashes` (the voice locks have none today; see the
      [security audit](security-audit-2026-11-27.md)). Port or drop the AMD
      profile: its lock lists only Windows ROCm wheels. This needs a good
      connection.
- [ ] Accelerated Qwen voice: replace the `win_amd64` wheel pins in
      `integrations/voice_runtime/qwen_gpu_setup.py`.
- [ ] Re-measure `config/speech-storage.json`; its sizes are Windows numbers.
- [ ] Setup must die with a crashed Capri (heritage rule 3). `--pdeathsig`
      alone is not enough: it signals only the one process it is set on, and
      `uv`/`pip` children would keep running. Run a small watchdog under
      `setpriv --pdeathsig TERM` that kills the whole setup process group
      (`kill -TERM -<pgid>`) when it receives that signal.

### 4. Memory recall

- [x] With `llama-cpp` and `ggml-vulkan` from Arch plus `npm run models:pull`,
      memory search turns itself back on (checked on KDE Plasma with an AMD GPU).
- [x] Memory recall uses EmbeddingGemma 300M (Google) instead of bge-m3. Its
      alias has a new name, `capri-memory:latest`, so OpenClaw rebuilds the
      index (768 dimensions instead of 1024); existing configs are switched over.
- [ ] With `llama-server` installed but the embedding model missing, Capri stays
      offline with `CAPRI_MEMORY_MODEL_MISSING`. The message now names
      `npm run models:pull -- --embedding-only`; still fall back to running
      without memory recall, as without `llama-server`.

### 5. Cleanup

- [ ] Remove the 16 Windows-only tests that are always skipped on Linux.
- [ ] Remove the dead locale keys that mention `setup-*.cmd`.
- [ ] Replace the locale key "Windows did not confirm removal. Check the file and
      Recycle Bin." with Linux wording. The locale check requires every
      translation to keep the word "Windows", so this needs a new key in every
      shipped language. The other trash strings already read "trash" in English.
- [x] Update checks use this fork's GitHub releases. A git checkout is offered
      any newer tagged release and updates with `git pull`; pre-releases are the
      experimental channel. The GitLab mirror and private preview repository are
      gone.
- [ ] The updater's download, staging and GitHub-token code is unused on Linux.
      Remove it or reuse it when packaging exists (CAP-16).
- [ ] The FAQ still describes the Windows installer and upstream. Rewrite it
      for Linux.
- [ ] `CALL_CAMERA_FILES` still names the Windows camera host (`.exe`, `.dll`).
- [ ] Tray balloons are off on Linux (`platformFeatures.trayBalloons`), so the
      update notice in `showUpdateTrayNotice` never shows. Send it as a desktop
      notification instead (Electron's `Notification`, which uses
      `org.freedesktop.Notifications`).

## Later: features not ported yet

Each of these reports "not available on Linux yet". The mechanism planned for
each is in the heritage doc.

| Feature                                  | Planned Linux mechanism                                      | Heritage section                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Spotify, YouTube Music, music awareness  | MPRIS over D-Bus                                             | [Media and music](windows-heritage.md#media-and-music--p1)                                            |
| Call audio, system-audio music detection | PipeWire null sink and monitor source                        | [Audio capture](windows-heritage.md#audio-capture-and-call-routing--p1)                               |
| CPU/GPU load control                     | cgroup v2 `CPUQuota` via a `systemd-run --user` scope        | [Load reservation](windows-heritage.md#cpugpu-load-reservation--p1)                                   |
| User tool sandbox                        | bubblewrap                                                   | [Tool sandbox](windows-heritage.md#tool-sandbox--p1)                                                  |
| App awareness events (blocks Initiative) | `ext-idle-notify-v1`, foreign-toplevel; KDE needs its own    | [Awareness](windows-heritage.md#awareness-events--p1)                                                 |
| Install, update, uninstall               | `.desktop` entry, XDG autostart, packaging                   | [Installer](windows-heritage.md#installer-updater-uninstaller--p1)                                    |
| Click/type agent (removed; roadmap TODO) | RemoteDesktop portal + libei for input, AT-SPI2 for controls | [Computer control](windows-heritage.md#computer-control-and-task-recording--p2-wayland-makes-it-hard) |
| Virtual camera                           | v4l2loopback                                                 | [Virtual camera](windows-heritage.md#virtual-camera--p2)                                              |
| NPU                                      | OpenVINO venv (setup not ported)                             | [NPU](windows-heritage.md#npu--p2)                                                                    |
