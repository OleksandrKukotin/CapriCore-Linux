// SPDX-License-Identifier: GPL-3.0-only
//! `capri-overlay awareness`: desktop events for Capri's initiative, as metadata
//! only. It never reads pixels and never reports window titles.
//!
//! - foreground app: `org_kde_plasma_window_management` on KDE Plasma, else
//!   `zwlr_foreign_toplevel_manager_v1` (sway, labwc, Hyprland);
//! - idle: `ext_idle_notifier_v1`, input-only from version 2;
//! - lock, suspend and shutdown: logind over the system D-Bus.
//!
//! stdin: one JSON line `{"ignoredProcessIds":[..],"ignoredAppIds":[..],"idleSeconds":300}`,
//! then held open; closing it ends the helper. stdout: a `ready` line naming the
//! sources found, then one event per line in the schema `validateObservation`
//! checks (apps/desktop/main/initiative/initiative-policy.mjs).

use serde::Deserialize;
use serde_json::{Map, Value, json};
use smithay_client_toolkit::reexports::{
    client::{
        Connection, Dispatch, Proxy, QueueHandle, event_created_child,
        globals::{GlobalListContents, registry_queue_init},
        protocol::{wl_registry, wl_seat},
    },
    protocols::ext::idle_notify::v1::client::{ext_idle_notification_v1, ext_idle_notifier_v1},
    protocols_wlr::foreign_toplevel::v1::client::{
        zwlr_foreign_toplevel_handle_v1::{self, ZwlrForeignToplevelHandleV1},
        zwlr_foreign_toplevel_manager_v1::{self, ZwlrForeignToplevelManagerV1},
    },
};
use std::{
    collections::{HashMap, HashSet},
    io::{BufRead, Write},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use wayland_protocols_plasma::plasma_window_management::client::{
    org_kde_plasma_window::{self, OrgKdePlasmaWindow},
    org_kde_plasma_window_management::{self, OrgKdePlasmaWindowManagement},
};

pub const SOURCE: &str = "linux-desktop";
const PLASMA_ACTIVE: u32 = 0x1;
const PLASMA_FULLSCREEN: u32 = 0x8;
const WLR_ACTIVATED: u32 = 2;
const WLR_FULLSCREEN: u32 = 3;
/// Browsers whose title changes stand for a tab change. Flatpak IDs are matched
/// by their last component, so `org.mozilla.firefox` counts as `firefox`.
const BROWSERS: &[&str] = &[
    "firefox",
    "librewolf",
    "chromium",
    "chromium-browser",
    "google-chrome",
    "chrome",
    "brave-browser",
    "brave",
    "microsoft-edge",
    "vivaldi-stable",
    "vivaldi",
    "opera",
];

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub ignored_process_ids: Vec<u32>,
    pub ignored_app_ids: Vec<String>,
    pub idle_seconds: Option<u32>,
}

/// Writes events as JSON lines; ids stay unique across helper restarts.
pub struct Emitter {
    started: u128,
    counter: AtomicU64,
    out: Mutex<std::io::Stdout>,
}

impl Emitter {
    fn new() -> Self {
        Self { started: now_ms(), counter: AtomicU64::new(0), out: Mutex::new(std::io::stdout()) }
    }
    fn line(&self, value: &Value) {
        let mut out = self.out.lock().unwrap_or_else(|e| e.into_inner());
        // A closed stdout means Capri is gone; stdin closing ends the process.
        let _ = writeln!(out, "{value}").and_then(|()| out.flush());
    }
    pub fn event(&self, kind: &str, fields: Map<String, Value>) {
        let n = self.counter.fetch_add(1, Ordering::Relaxed);
        let mut value = json!({
            "schemaVersion": 1,
            "source": SOURCE,
            "kind": kind,
            "id": format!("{}-{}-{n}", std::process::id(), self.started),
            "timestamp": now_ms() as u64,
            "confidence": 1,
        });
        value.as_object_mut().unwrap().extend(fields);
        self.line(&value);
    }
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// What a toplevel source reported about one window; no Wayland types, so the
/// foreground logic is testable.
#[derive(Debug, Default, Clone)]
struct Window {
    id: u64,
    app_id: String,
    pid: u32,
    active: bool,
    fullscreen: bool,
    titled: bool,
    ready: bool,
}

#[derive(Debug, PartialEq)]
pub enum Change {
    Foreground { window_id: u64, app_id: String, pid: u32, fullscreen: bool },
    TabChanged { window_id: u64, app_id: String },
}

/// Tracks windows by protocol object id and reports foreground and tab changes.
#[derive(Default)]
pub struct Tracker {
    ignored_pids: HashSet<u32>,
    ignored_apps: HashSet<String>,
    windows: HashMap<u32, Window>,
    next_id: u64,
    foreground: Option<(u64, bool)>,
}

impl Tracker {
    pub fn new(config: &Config) -> Self {
        Self {
            ignored_pids: config.ignored_process_ids.iter().copied().collect(),
            ignored_apps: config.ignored_app_ids.iter().map(|a| a.to_lowercase()).collect(),
            ..Self::default()
        }
    }
    fn window(&mut self, key: u32) -> &mut Window {
        let next = &mut self.next_id;
        self.windows.entry(key).or_insert_with(|| {
            *next += 1;
            Window { id: *next, ..Window::default() }
        })
    }
    pub fn app_id(&mut self, key: u32, app_id: &str) {
        self.window(key).app_id = app_id.chars().filter(|c| !c.is_control()).take(80).collect();
    }
    pub fn pid(&mut self, key: u32, pid: u32) {
        self.window(key).pid = pid;
    }
    pub fn state(&mut self, key: u32, active: bool, fullscreen: bool) {
        let window = self.window(key);
        window.active = active;
        window.fullscreen = fullscreen;
    }
    /// A title changed. Only the fact is kept: a browser's title change is a tab change.
    pub fn title(&mut self, key: u32) -> Option<Change> {
        let window = self.window(key);
        let first = !window.titled;
        window.titled = true;
        if first || !window.ready {
            return None;
        }
        let window = window.clone();
        (is_browser(&window.app_id) && !self.ignored(&window))
            .then_some(Change::TabChanged { window_id: window.id, app_id: window.app_id })
    }
    pub fn remove(&mut self, key: u32) -> Option<Change> {
        self.windows.remove(&key);
        self.commit(key)
    }
    fn ignored(&self, window: &Window) -> bool {
        (window.pid != 0 && self.ignored_pids.contains(&window.pid))
            || self.ignored_apps.contains(&window.app_id.to_lowercase())
    }
    /// The source finished a batch for `key`: report the active window if it
    /// changed. Capri's own windows are skipped, so the last app stays current.
    pub fn commit(&mut self, key: u32) -> Option<Change> {
        if let Some(window) = self.windows.get_mut(&key) {
            window.ready = true;
        }
        let window = self.windows.values().find(|w| w.active && w.ready && !w.app_id.is_empty())?;
        if self.ignored(window) || self.foreground == Some((window.id, window.fullscreen)) {
            return None;
        }
        self.foreground = Some((window.id, window.fullscreen));
        Some(Change::Foreground {
            window_id: window.id,
            app_id: window.app_id.clone(),
            pid: window.pid,
            fullscreen: window.fullscreen,
        })
    }
}

pub fn is_browser(app_id: &str) -> bool {
    let id = app_id.to_lowercase();
    let last = id.rsplit('.').next().unwrap_or(&id);
    BROWSERS.contains(&id.as_str()) || BROWSERS.contains(&last)
}

pub fn change_event(change: Change) -> (&'static str, Map<String, Value>) {
    let mut fields = Map::new();
    match change {
        Change::Foreground { window_id, app_id, pid, fullscreen } => {
            fields.insert("processName".into(), app_id.into());
            fields.insert("processId".into(), pid.into());
            fields.insert("fullscreen".into(), fullscreen.into());
            fields.insert("windowId".into(), window_id.to_string().into());
            ("app.foreground", fields)
        }
        Change::TabChanged { window_id, app_id } => {
            fields.insert("processName".into(), app_id.into());
            fields.insert("windowId".into(), window_id.to_string().into());
            ("browser.tab-changed", fields)
        }
    }
}

struct State {
    tracker: Tracker,
    emitter: &'static Emitter,
    /// Off until `ready` is written: Capri rejects events that come before it.
    listening: bool,
}

impl State {
    fn report(&self, change: Option<Change>) {
        if !self.listening {
            return;
        }
        if let Some(change) = change {
            let (kind, fields) = change_event(change);
            self.emitter.event(kind, fields);
        }
    }
}

pub fn run() -> i32 {
    let mut first = String::new();
    let stdin = std::io::stdin();
    if stdin.lock().read_line(&mut first).is_err() {
        return 2;
    }
    let config: Config = match serde_json::from_str(first.trim()) {
        Ok(config) => config,
        Err(e) => {
            eprintln!("capri-overlay awareness: invalid configuration: {e}");
            return 2;
        }
    };
    // Capri holds stdin open; when it closes, Capri is gone.
    std::thread::spawn(move || {
        for _ in stdin.lock().lines().map_while(Result::ok) {}
        std::process::exit(0);
    });
    let emitter: &'static Emitter = Box::leak(Box::new(Emitter::new()));

    let session = logind::connect();
    if let Err(e) = &session {
        eprintln!("capri-overlay awareness: logind unavailable: {e}");
    }
    let wayland = Connection::connect_to_env()
        .map_err(|e| e.to_string())
        .and_then(|connection| Desktop::connect(connection, &config, emitter));
    if let Err(e) = &wayland {
        eprintln!("capri-overlay awareness: Wayland unavailable: {e}");
    }
    let (foreground, idle) = wayland.as_ref().map_or((None, false), |d| (d.foreground, d.idle));
    emitter.line(&json!({
        "type": "ready",
        "source": SOURCE,
        "capturesImages": false,
        "capturesTitles": false,
        "foreground": foreground,
        "idle": idle,
        "session": session.is_ok(),
    }));
    if let Ok(session) = session {
        session.watch(emitter);
    }
    match wayland {
        Ok(desktop) => desktop.run(),
        // Session events alone still help: keep running until stdin closes.
        Err(_) => loop {
            std::thread::park();
        },
    }
}

struct Desktop {
    connection: Connection,
    queue: smithay_client_toolkit::reexports::client::EventQueue<State>,
    state: State,
    foreground: Option<&'static str>,
    idle: bool,
}

impl Desktop {
    fn connect(
        connection: Connection,
        config: &Config,
        emitter: &'static Emitter,
    ) -> Result<Self, String> {
        let (globals, mut queue) =
            registry_queue_init::<State>(&connection).map_err(|e| e.to_string())?;
        let qh = queue.handle();
        let mut state = State { tracker: Tracker::new(config), emitter, listening: false };
        let foreground = if globals
            .bind::<OrgKdePlasmaWindowManagement, _, _>(&qh, 13..=18, ())
            .is_ok()
        {
            Some("plasma")
        } else if globals.bind::<ZwlrForeignToplevelManagerV1, _, _>(&qh, 1..=3, ()).is_ok() {
            Some("wlr")
        } else {
            None
        };
        let idle = match (
            globals.bind::<ext_idle_notifier_v1::ExtIdleNotifierV1, _, _>(&qh, 1..=2, ()),
            globals.bind::<wl_seat::WlSeat, _, _>(&qh, 1..=1, ()),
        ) {
            (Ok(notifier), Ok(seat)) => {
                let timeout = config.idle_seconds.unwrap_or(300).clamp(10, 3600) * 1000;
                // Version 2 counts input only, like the Windows helper's GetLastInputInfo;
                // version 1 also honours idle inhibitors such as a playing video.
                if notifier.version() >= 2 {
                    notifier.get_input_idle_notification(timeout, &seat, &qh, ());
                } else {
                    notifier.get_idle_notification(timeout, &seat, &qh, ());
                }
                true
            }
            _ => false,
        };
        if foreground.is_none() && !idle {
            return Err("the compositor offers neither window nor idle events".into());
        }
        // Learn the windows that already exist before reporting ready.
        queue.roundtrip(&mut state).map_err(|e| e.to_string())?;
        queue.roundtrip(&mut state).map_err(|e| e.to_string())?;
        Ok(Self { connection, queue, state, foreground, idle })
    }

    fn run(mut self) -> i32 {
        let _keep = &self.connection;
        // Report the window that was already active once Capri is listening.
        self.state.listening = true;
        self.state.tracker.foreground = None;
        let active = self.state.tracker.windows.iter().find(|(_, w)| w.active).map(|(k, _)| *k);
        if let Some(key) = active {
            let change = self.state.tracker.commit(key);
            self.state.report(change);
        }
        loop {
            if let Err(e) = self.queue.blocking_dispatch(&mut self.state) {
                eprintln!("capri-overlay awareness: Wayland connection lost: {e}");
                return 1;
            }
        }
    }
}

impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for State {
    fn event(
        _: &mut Self,
        _: &wl_registry::WlRegistry,
        _: wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}

impl Dispatch<wl_seat::WlSeat, ()> for State {
    fn event(
        _: &mut Self,
        _: &wl_seat::WlSeat,
        _: wl_seat::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}

impl Dispatch<ext_idle_notifier_v1::ExtIdleNotifierV1, ()> for State {
    fn event(
        _: &mut Self,
        _: &ext_idle_notifier_v1::ExtIdleNotifierV1,
        _: ext_idle_notifier_v1::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}

impl Dispatch<ext_idle_notification_v1::ExtIdleNotificationV1, ()> for State {
    fn event(
        state: &mut Self,
        _: &ext_idle_notification_v1::ExtIdleNotificationV1,
        event: ext_idle_notification_v1::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            ext_idle_notification_v1::Event::Idled => state.emitter.event("user.idle", Map::new()),
            ext_idle_notification_v1::Event::Resumed => {
                state.emitter.event("user.return", Map::new())
            }
            _ => {}
        }
    }
}

impl Dispatch<OrgKdePlasmaWindowManagement, ()> for State {
    fn event(
        _: &mut Self,
        manager: &OrgKdePlasmaWindowManagement,
        event: org_kde_plasma_window_management::Event,
        _: &(),
        _: &Connection,
        qh: &QueueHandle<Self>,
    ) {
        if let org_kde_plasma_window_management::Event::WindowWithUuid { uuid, .. } = event {
            manager.get_window_by_uuid(uuid, qh, ());
        }
    }
}

impl Dispatch<OrgKdePlasmaWindow, ()> for State {
    fn event(
        state: &mut Self,
        window: &OrgKdePlasmaWindow,
        event: org_kde_plasma_window::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let key = window.id().protocol_id();
        let tracker = &mut state.tracker;
        // Plasma has no batch event: each change after initial_state stands alone.
        let change = match event {
            org_kde_plasma_window::Event::AppIdChanged { app_id } => {
                tracker.app_id(key, &app_id);
                tracker.windows[&key].ready.then(|| tracker.commit(key)).flatten()
            }
            org_kde_plasma_window::Event::PidChanged { pid } => {
                tracker.pid(key, pid);
                None
            }
            org_kde_plasma_window::Event::StateChanged { flags } => {
                tracker.state(key, flags & PLASMA_ACTIVE != 0, flags & PLASMA_FULLSCREEN != 0);
                tracker.windows[&key].ready.then(|| tracker.commit(key)).flatten()
            }
            org_kde_plasma_window::Event::TitleChanged { .. } => tracker.title(key),
            org_kde_plasma_window::Event::InitialState => tracker.commit(key),
            org_kde_plasma_window::Event::Unmapped => {
                window.destroy();
                tracker.remove(key)
            }
            _ => None,
        };
        state.report(change);
    }
}

impl Dispatch<ZwlrForeignToplevelManagerV1, ()> for State {
    fn event(
        _: &mut Self,
        _: &ZwlrForeignToplevelManagerV1,
        _: zwlr_foreign_toplevel_manager_v1::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }

    event_created_child!(State, ZwlrForeignToplevelManagerV1, [
        zwlr_foreign_toplevel_manager_v1::EVT_TOPLEVEL_OPCODE => (ZwlrForeignToplevelHandleV1, ()),
    ]);
}

impl Dispatch<ZwlrForeignToplevelHandleV1, ()> for State {
    fn event(
        state: &mut Self,
        handle: &ZwlrForeignToplevelHandleV1,
        event: zwlr_foreign_toplevel_handle_v1::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let key = handle.id().protocol_id();
        let tracker = &mut state.tracker;
        let change = match event {
            zwlr_foreign_toplevel_handle_v1::Event::AppId { app_id } => {
                tracker.app_id(key, &app_id);
                None
            }
            zwlr_foreign_toplevel_handle_v1::Event::State { state: flags } => {
                let flags: Vec<u32> =
                    flags.as_chunks::<4>().0.iter().map(|b| u32::from_ne_bytes(*b)).collect();
                tracker.state(key, flags.contains(&WLR_ACTIVATED), flags.contains(&WLR_FULLSCREEN));
                None
            }
            zwlr_foreign_toplevel_handle_v1::Event::Title { .. } => tracker.title(key),
            zwlr_foreign_toplevel_handle_v1::Event::Done => tracker.commit(key),
            zwlr_foreign_toplevel_handle_v1::Event::Closed => {
                handle.destroy();
                tracker.remove(key)
            }
            _ => None,
        };
        state.report(change);
    }
}

mod logind {
    use super::Emitter;
    use serde_json::Map;
    use zbus::{
        blocking::{Connection, Proxy},
        zvariant::{OwnedFd, OwnedObjectPath},
    };

    const DEST: &str = "org.freedesktop.login1";
    const MANAGER: &str = "org.freedesktop.login1.Manager";

    pub struct Session {
        manager: Proxy<'static>,
        session: Proxy<'static>,
    }

    pub fn connect() -> zbus::Result<Session> {
        let connection = Connection::system()?;
        let manager = Proxy::new(&connection, DEST, "/org/freedesktop/login1", MANAGER)?;
        // "auto" is the caller's session, or the user's graphical session when
        // Capri was started from a terminal outside any session scope.
        let path: OwnedObjectPath = manager.call("GetSession", &("auto",))?;
        let session = Proxy::new(&connection, DEST, path, "org.freedesktop.login1.Session")?;
        Ok(Session { manager, session })
    }

    fn shutdown_delay(manager: &Proxy<'static>) -> Option<OwnedFd> {
        manager
            .call("Inhibit", &("shutdown", "Capri", "Saving the companion's state", "delay"))
            .map_err(|e| eprintln!("capri-overlay awareness: no shutdown delay: {e}"))
            .ok()
    }

    impl Session {
        pub fn watch(self, emitter: &'static Emitter) {
            let Session { manager, session } = self;
            let sleep = manager.clone();
            std::thread::spawn(move || {
                let Ok(signals) = sleep.receive_signal("PrepareForSleep") else { return };
                for message in signals {
                    match message.body().deserialize::<bool>() {
                        Ok(true) => emitter.event("power.suspend", Map::new()),
                        Ok(false) => emitter.event("power.resume", Map::new()),
                        Err(_) => {}
                    }
                }
            });
            std::thread::spawn(move || {
                // A delay lock gives Capri a moment to save before shutdown proceeds.
                let mut delay = shutdown_delay(&manager);
                let Ok(signals) = manager.receive_signal("PrepareForShutdown") else { return };
                for message in signals {
                    match message.body().deserialize::<bool>() {
                        Ok(true) => {
                            emitter.event("session.ending", Map::new());
                            std::thread::sleep(super::Duration::from_millis(1500));
                            delay = None;
                        }
                        // A cancelled shutdown: hold a new delay for the next one.
                        Ok(false) if delay.is_none() => delay = shutdown_delay(&manager),
                        _ => {}
                    }
                }
                drop(delay);
            });
            std::thread::spawn(move || {
                // Lock/Unlock signals are requests to the locker; LockedHint is the state.
                let changes = session.receive_property_changed::<bool>("LockedHint");
                let mut last = session.get_property::<bool>("LockedHint").ok();
                for change in changes {
                    let Ok(locked) = change.get() else { continue };
                    if last == Some(locked) {
                        continue;
                    }
                    last = Some(locked);
                    emitter.event(if locked { "session.lock" } else { "session.unlock" }, Map::new());
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tracker() -> Tracker {
        Tracker::new(&Config {
            ignored_process_ids: vec![42],
            ignored_app_ids: vec!["Capri".into()],
            idle_seconds: None,
        })
    }

    fn open(t: &mut Tracker, key: u32, app: &str, pid: u32, active: bool) -> Option<Change> {
        t.app_id(key, app);
        t.pid(key, pid);
        t.state(key, active, false);
        t.title(key);
        t.commit(key)
    }

    #[test]
    fn reports_the_active_window_once_per_change() {
        let mut t = tracker();
        assert_eq!(open(&mut t, 7, "kitty", 0, false), None);
        let Some(Change::Foreground { window_id, app_id, .. }) = open(&mut t, 8, "firefox", 9, true)
        else {
            panic!("no foreground change");
        };
        assert_eq!((window_id, app_id.as_str()), (2, "firefox"));
        assert_eq!(t.commit(8), None, "no change, no event");
        t.state(8, true, true);
        assert!(matches!(t.commit(8), Some(Change::Foreground { fullscreen: true, .. })));
        t.state(8, false, false);
        t.state(7, true, false);
        assert!(matches!(t.commit(7), Some(Change::Foreground { window_id: 1, .. })));
    }

    #[test]
    fn capri_windows_never_become_the_foreground() {
        let mut t = tracker();
        open(&mut t, 1, "kitty", 0, true);
        t.state(1, false, false);
        assert_eq!(open(&mut t, 2, "capri", 0, true), None, "ignored by app id");
        t.state(2, false, false);
        assert_eq!(open(&mut t, 3, "electron", 42, true), None, "ignored by process id");
    }

    #[test]
    fn only_later_browser_title_changes_count_as_tab_changes() {
        let mut t = tracker();
        open(&mut t, 1, "org.mozilla.firefox", 0, true);
        assert!(matches!(t.title(1), Some(Change::TabChanged { window_id: 1, .. })));
        open(&mut t, 2, "kitty", 0, false);
        assert_eq!(t.title(2), None, "terminals are not browsers");
        t.app_id(3, "chromium");
        assert_eq!(t.title(3), None, "the first title is not a change");
    }

    #[test]
    fn closing_the_active_window_waits_for_the_next_activation() {
        let mut t = tracker();
        open(&mut t, 1, "kitty", 0, true);
        assert_eq!(t.remove(1), None);
        assert!(matches!(open(&mut t, 2, "kitty", 0, true), Some(Change::Foreground { .. })));
    }

    #[test]
    fn events_match_the_initiative_schema() {
        let (kind, fields) = change_event(Change::Foreground {
            window_id: 3,
            app_id: "mpv".into(),
            pid: 0,
            fullscreen: true,
        });
        assert_eq!(kind, "app.foreground");
        assert_eq!(
            Value::Object(fields),
            json!({"processName":"mpv","processId":0,"fullscreen":true,"windowId":"3"})
        );
        assert!(is_browser("brave-browser") && is_browser("com.google.Chrome") && !is_browser("mpv"));
    }
}
