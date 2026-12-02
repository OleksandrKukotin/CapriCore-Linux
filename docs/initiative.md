# Initiative preview

Settings → Initiative can enable Occasional or Conversational comments. The default is Off. The desktop metadata observer runs only while Capri is visible and initiative is enabled; hiding/quitting stops it. The Initiative page reports awareness and scheduling status; the tray tooltip also identifies active awareness. This is separate from screen/camera access, which this observer does not provide.

The observer is `capri-overlay awareness` ([`apps/overlay/src/awareness.rs`](../apps/overlay/src/awareness.rs)); build it once with `npm run overlay:build`. It reports:

| Event                         | Source                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Foreground app and fullscreen | `org_kde_plasma_window_management` on KDE Plasma; `zwlr_foreign_toplevel_manager_v1` on sway, labwc and Hyprland |
| Browser tab change            | A title change of a browser window; the title itself is dropped                                                  |
| Five-minute idle and return   | `ext_idle_notifier_v1`, counting input only from version 2                                                       |
| Lock/unlock, suspend/resume   | logind's `LockedHint` property and `PrepareForSleep` signal                                                      |
| Shutdown                      | logind's `PrepareForShutdown`; a delay inhibitor gives Capri 1.5 seconds to save                                 |

The foreground app is reported by its Wayland app ID (`firefox`, `org.kde.dolphin`), lowercased. Capri's own windows never count. GNOME offers none of the Wayland protocols, so there only the logind events work. The observer reads no window titles, accessible document content, screenshots, camera or audio. Raw event streams stay in memory.

Scheduling is local and deterministic, before invoking a language model:

- Occasional: at least six minutes between spoken comments, at most ten in a rolling hour.
- Conversational: at least two minutes, at most thirty per rolling hour.
- A custom limit of 1–30 comments per hour overrides the preset. The minimum spacing is one hour divided by that limit. Clearing the number restores the preset; selecting another preset also clears the override. This is a maximum, not a promise to speak that often. The full rolling-hour budget survives restart.
- Failed/declined attempts have a one-minute cooldown. Budgets and recent comment text survive restart.
- Quiet hours default to 23:00–09:00 in local time; the Quiet hours switch explicitly disables them. Older equal start/end configurations migrate as disabled.
- Typing, active user speech, replies/playback, settings/history, lock, sleep, hidden windows and process exclusions suppress comments. Fullscreen comments require the opted-in video and gameplay mode and a matching shared foreground window.
- Discord (and Vesktop), Teams for Linux, Zoom, LibreOffice Impress and OBS are excluded initially. Add app IDs for other calls, windowed games or presentations; browser calls and all windowed games cannot be detected reliably.
- Candidates settle briefly, expire after 15–20 seconds and are dropped after a foreground change. There is no catch-up queue.

Spontaneous comments can be enabled independently of return/media reactions. A cheap 15-second scheduler makes the first attempt after approximately 45–70 seconds when no recent voluntary comment is recorded. Later attempts occur roughly every 2–2.4 minutes in Conversational mode or 6–7.2 minutes in Occasional mode, plus scheduler resolution. Custom limits use the same 0–20% timing variation. The same gates, cooldowns and hourly caps apply; there is no periodic model polling. The page explains the current blocking reason, preparation and next attempt. Try initiative requests a candidate without waiting for that interval, but does not bypass quiet hours, lock or active speech.

Typing and microphone activity temporarily block delivery without moving the scheduled attempt indefinitely into the future. A completed ordinary reply adds a 45-second quiet period. Conversational mode allows at most two earlier retries, 60–90 seconds apart, after the model chooses silence; it then returns to the normal interval. Spontaneous thoughts use shared conversation and avoid return greetings and internal system-event wording. Silence remains a valid choice when there is no useful topic.

Other supported triggers are returning after idle and, if separately selected, bringing VLC, mpv, Spotify, Haruna, Celluloid or GNOME Videos forward. These events establish app focus or user activity only. Session-ending notifications cancel optional work without starting a reply.

## Follow videos and gameplay (BETA)

Enable **Follow videos and gameplay** in **Initiative**, then start **Screen observation** for the video or game window with a local vision model selected. Capri uses the existing frame analysis to react to a recent visible moment. For video, Windows media data can supply the title and playback position when a single session matches the shared foreground window. Unavailable times are left out. Gameplay comments use visible details from the selected window, including supported fullscreen capture.

This setting starts off. Selecting a window starts the existing bounded capture session. The preview adds a bounded Windows metadata read beside a scheduled image analysis and uses the same quiet hours, cancellation and comment limits. The description and playback details stay in memory for the active observation. Screen comments use local voice synthesis when available. A context change can discard a pending comment. [Windows media timeline](https://learn.microsoft.com/en-us/uwp/api/windows.media.control.globalsystemmediatransportcontrolssessiontimelineproperties)

## Conversation and delivery

The selected local model generates a short structured response or chooses silence. This path provides no action tools and has no program/file/music dispatch mechanism. It reads bounded history from the existing OpenClaw session and current persona/shared owner memory. A delivered line is appended as an assistant message to that session with an event label, and appears in the normal desktop journal/subtitles/voice pipeline. It does not create a second conversation or pretend that the owner sent an event prompt.

The source label is private transcript metadata, not spoken text. A narrowly pinned compatibility change makes genuine Capri comments available to subsequent model turns; ordinary Gateway injections remain display-only. A first ordinary conversation turn must already have created the shared session; optional comments are skipped until then.

New user input cancels pending generation; gates are checked again before commit and delivery. A transcript commit already dispatched to the Gateway is not retractable; a cancellation racing its acknowledgement can leave a labelled comment in shared history without playback. It is not retried automatically. This bounded race and cross-channel priority need further release qualification before advertising complete simultaneous-channel support.

“Less of that kind of comment” suppresses the last delivered category, preserving conversation history. “Restore dismissed comment types” restores those categories. Independent return/media switches also remain available. Disabling initiative stops observation and generation without changing chat, voice or microphone settings.

Preview is deliberately opt-in. Direct optional generation shares the local model; cache/resource effects require broader performance measurement. One isolated run produced a 3.96-second comment, with subsequent ordinary first text at 2.65 seconds versus 3.43 seconds before it. These are single-run measurements, not median/p95 or a speed guarantee. The model sometimes correctly chooses silence; a skipped comment is not a broken connection.

Developer checks:

```sh
node --test tests/desktop/initiative/initiative.test.mjs tests/desktop/initiative/awareness-observer.test.mjs
cargo test --manifest-path apps/overlay/Cargo.toml
(echo '{}'; cat) | apps/overlay/target/release/capri-overlay awareness   # live events; Ctrl+D ends it
npm run verify:initiative
```

Electron UI verification leaves native observation disabled. The model test uses an isolated Gateway/session and the real local model; its commit fixture may force delivery of a model-generated line when the model chose silence, explicitly reported as test-only behavior. Production honors silence. Reports remain private under `logs/`.

References: [ext-idle-notify-v1](https://wayland.app/protocols/ext-idle-notify-v1), [wlr-foreign-toplevel-management](https://wayland.app/protocols/wlr-foreign-toplevel-management-unstable-v1), [plasma-window-management](https://wayland.app/protocols/kde-plasma-window-management), [logind D-Bus API](https://www.freedesktop.org/software/systemd/man/latest/org.freedesktop.login1.html).
