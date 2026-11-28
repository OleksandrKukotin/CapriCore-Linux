// SPDX-License-Identifier: GPL-3.0-only
//! `capri-overlay embed`: Capri's desktop app owns the overlay.
//!
//! Electron renders the roaming avatar offscreen and streams the changed
//! regions here; this process shows them on a wlr-layer-shell surface that
//! covers one output. Only the input region (Capri's sprite and reply bubble)
//! catches the pointer, so the rest of the desktop stays clickable, and the
//! compositor reports pointer events over it, which go back to Electron.
//!
//! stdin: frames of `u32 LE header length`, a JSON header, then `bytes` of
//! payload. stdout: one JSON event per line. stdin closing ends the overlay.

use serde::{Deserialize, Serialize};
use smithay_client_toolkit::{
    compositor::{CompositorHandler, CompositorState, FrameCallbackData, Region},
    output::{OutputHandler, OutputState},
    reexports::{
        calloop::{
            EventLoop,
            channel::{self, Channel},
        },
        calloop_wayland_source::WaylandSource,
        client::{
            Connection, QueueHandle,
            globals::registry_queue_init,
            protocol::{wl_output, wl_pointer, wl_seat, wl_shm, wl_surface},
        },
        protocols::wp::cursor_shape::v1::client::wp_cursor_shape_device_v1::{
            Shape, WpCursorShapeDeviceV1,
        },
    },
    registry::{ProvidesRegistryState, RegistryState},
    registry_handlers,
    seat::{
        Capability, SeatHandler, SeatState,
        pointer::{PointerEvent, PointerEventKind, PointerHandler, cursor_shape::CursorShapeManager},
    },
    shell::{
        WaylandSurface,
        wlr_layer::{
            Anchor, KeyboardInteractivity, Layer, LayerShell, LayerShellHandler, LayerSurface,
            LayerSurfaceConfigure,
        },
    },
    shm::{
        Shm, ShmHandler,
        slot::{Buffer, SlotPool},
    },
};
use std::{
    collections::HashMap,
    io::{Read, Write},
};

const MAX_HEADER: usize = 64 * 1024;
const MAX_EDGE: u32 = 16_384;
const BTN_LEFT: u32 = 0x110;
const BTN_RIGHT: u32 = 0x111;
const BTN_MIDDLE: u32 = 0x112;

/// A rectangle in the compositor's logical coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Message {
    /// Show surface `id` on the output at this logical rectangle.
    Open { id: u32, output: Rect },
    /// Replace a region of the canvas with `bytes` of premultiplied BGRA.
    Patch { id: u32, x: u32, y: u32, width: u32, height: u32, bytes: usize },
    /// Rectangles that catch the pointer; everything else passes through.
    Input { id: u32, rects: Vec<Rect> },
    Cursor { shape: String },
    Close { id: u32 },
    Quit,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    Ready { outputs: Vec<OutputRect> },
    Outputs { outputs: Vec<OutputRect> },
    Configured { id: u32, width: u32, height: u32, output: Rect },
    Pointer { id: u32, event: &'static str, x: f64, y: f64, button: Option<&'static str> },
    Closed { id: u32 },
    Error { message: String },
}

#[derive(Debug, Serialize)]
pub struct OutputRect {
    pub name: Option<String>,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub scale: i32,
}

/// One stdin frame: header and payload.
pub struct Input {
    pub message: Message,
    pub payload: Vec<u8>,
}

/// Read one frame; `None` at end of input. Errors end the overlay.
pub fn read_frame(reader: &mut impl Read) -> Result<Option<Input>, String> {
    let mut length = [0u8; 4];
    match reader.read_exact(&mut length) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e.to_string()),
    }
    let length = u32::from_le_bytes(length) as usize;
    if length == 0 || length > MAX_HEADER {
        return Err(format!("invalid header length {length}"));
    }
    let mut header = vec![0; length];
    reader.read_exact(&mut header).map_err(|e| e.to_string())?;
    let message: Message = serde_json::from_slice(&header).map_err(|e| e.to_string())?;
    let bytes = match &message {
        Message::Patch { width, height, bytes, .. } => {
            if *width == 0 || *height == 0 || *width > MAX_EDGE || *height > MAX_EDGE {
                return Err("invalid patch size".into());
            }
            if *bytes != (*width as usize) * (*height as usize) * 4 {
                return Err("patch bytes do not match its size".into());
            }
            *bytes
        }
        _ => 0,
    };
    let mut payload = vec![0; bytes];
    reader.read_exact(&mut payload).map_err(|e| e.to_string())?;
    Ok(Some(Input { message, payload }))
}

pub fn emit(event: &Event) {
    let mut out = std::io::stdout().lock();
    if serde_json::to_writer(&mut out, event).is_ok() {
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }
}

/// Copy a patch into a canvas of `canvas_width` pixels per row, clipped to it.
/// Returns the clipped rectangle that changed, if any.
pub fn apply_patch(
    canvas: &mut [u8],
    (canvas_width, canvas_height): (u32, u32),
    (x, y, width, height): (u32, u32, u32, u32),
    pixels: &[u8],
) -> Option<(u32, u32, u32, u32)> {
    if x >= canvas_width || y >= canvas_height {
        return None;
    }
    let w = width.min(canvas_width - x);
    let h = height.min(canvas_height - y);
    for row in 0..h {
        let from = (row * width * 4) as usize;
        let to = (((y + row) * canvas_width + x) * 4) as usize;
        canvas[to..to + (w * 4) as usize].copy_from_slice(&pixels[from..from + (w * 4) as usize]);
    }
    Some((x, y, w, h))
}

pub fn run() -> i32 {
    match serve() {
        Ok(()) => 0,
        Err(message) => {
            emit(&Event::Error { message: message.clone() });
            eprintln!("capri-overlay: {message}");
            1
        }
    }
}

fn serve() -> Result<(), String> {
    let conn = Connection::connect_to_env().map_err(|e| format!("Wayland: {e}"))?;
    let (globals, mut queue) = registry_queue_init::<App>(&conn).map_err(|e| e.to_string())?;
    let qh = queue.handle();
    let compositor = CompositorState::bind(&globals, &qh).map_err(|e| e.to_string())?;
    let layer_shell = LayerShell::bind(&globals, &qh)
        .map_err(|_| "This compositor has no wlr-layer-shell (GNOME).".to_string())?;
    let shm = Shm::bind(&globals, &qh).map_err(|e| e.to_string())?;
    let pool = SlotPool::new(4 * 1024 * 1024, &shm).map_err(|e| e.to_string())?;
    let mut app = App {
        registry: RegistryState::new(&globals),
        seats: SeatState::new(&globals, &qh),
        outputs: OutputState::new(&globals, &qh),
        cursor_shapes: CursorShapeManager::bind(&globals, &qh).ok(),
        compositor,
        layer_shell,
        shm,
        pool,
        qh: qh.clone(),
        views: HashMap::new(),
        pointer: None,
        cursor: None,
        shape: Shape::Default,
        serial: None,
        ready: false,
        exit: false,
    };
    // Learn the outputs before Electron chooses one.
    queue.roundtrip(&mut app).map_err(|e| e.to_string())?;
    queue.roundtrip(&mut app).map_err(|e| e.to_string())?;
    app.ready = true;
    emit(&Event::Ready { outputs: app.output_rects() });

    let mut event_loop: EventLoop<App> = EventLoop::try_new().map_err(|e| e.to_string())?;
    let handle = event_loop.handle();
    WaylandSource::new(conn, queue).insert(handle.clone()).map_err(|e| e.to_string())?;
    let (sender, messages): (_, Channel<Input>) = channel::channel();
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        loop {
            match read_frame(&mut stdin) {
                Ok(Some(input)) => {
                    if sender.send(input).is_err() {
                        return;
                    }
                }
                // Capri closed the pipe or sent garbage: leave.
                Ok(None) | Err(_) => {
                    let _ = sender.send(Input { message: Message::Quit, payload: Vec::new() });
                    return;
                }
            }
        }
    });
    handle
        .insert_source(messages, |event, _, app: &mut App| {
            if let channel::Event::Msg(input) = event {
                app.message(input);
            }
        })
        .map_err(|e| e.to_string())?;
    while !app.exit {
        event_loop.dispatch(None, &mut app).map_err(|e| e.to_string())?;
    }
    Ok(())
}

struct App {
    registry: RegistryState,
    seats: SeatState,
    outputs: OutputState,
    cursor_shapes: Option<CursorShapeManager>,
    compositor: CompositorState,
    layer_shell: LayerShell,
    shm: Shm,
    pool: SlotPool,
    qh: QueueHandle<App>,
    views: HashMap<u32, View>,
    pointer: Option<wl_pointer::WlPointer>,
    cursor: Option<WpCursorShapeDeviceV1>,
    shape: Shape,
    serial: Option<u32>,
    ready: bool,
    exit: bool,
}

impl App {
    fn output_rects(&self) -> Vec<OutputRect> {
        self.outputs
            .outputs()
            .filter_map(|output| {
                let info = self.outputs.info(&output)?;
                let (x, y) = info.logical_position?;
                let (width, height) = info.logical_size?;
                Some(OutputRect { name: info.name.clone(), x, y, width, height, scale: info.scale_factor })
            })
            .collect()
    }

    /// The output at exactly this logical position, else the one overlapping it most.
    fn find_output(&self, rect: Rect) -> Option<(wl_output::WlOutput, Rect)> {
        let mut best: Option<(i64, wl_output::WlOutput, Rect)> = None;
        for output in self.outputs.outputs() {
            let Some(info) = self.outputs.info(&output) else { continue };
            let (Some((x, y)), Some((width, height))) = (info.logical_position, info.logical_size) else {
                continue;
            };
            let candidate = Rect { x, y, width, height };
            let overlap = |a: i32, aw: i32, b: i32, bw: i32| ((a + aw).min(b + bw) - a.max(b)).max(0) as i64;
            let score = if x == rect.x && y == rect.y {
                i64::MAX
            } else {
                overlap(x, width, rect.x, rect.width) * overlap(y, height, rect.y, rect.height)
            };
            if best.as_ref().is_none_or(|(s, ..)| score > *s) {
                best = Some((score, output, candidate));
            }
        }
        best.map(|(_, output, rect)| (output, rect))
    }

    fn message(&mut self, Input { message, payload }: Input) {
        match message {
            Message::Open { id, output } => self.open(id, output),
            Message::Patch { id, x, y, width, height, .. } => {
                let Some(view) = self.views.get_mut(&id) else { return };
                if view.size.0 == 0 {
                    return;
                }
                if let Some(rect) = apply_patch(&mut view.canvas, view.size, (x, y, width, height), &payload) {
                    view.dirty = Some(match view.dirty {
                        None => rect,
                        Some((dx, dy, dw, dh)) => {
                            let (x0, y0) = (dx.min(rect.0), dy.min(rect.1));
                            let x1 = (dx + dw).max(rect.0 + rect.2);
                            let y1 = (dy + dh).max(rect.1 + rect.3);
                            (x0, y0, x1 - x0, y1 - y0)
                        }
                    });
                    self.present(id);
                }
            }
            Message::Input { id, rects } => {
                let Some(view) = self.views.get_mut(&id) else { return };
                view.input = rects;
                view.apply_input(&self.compositor);
                view.layer.commit();
            }
            Message::Cursor { shape } => {
                self.shape = match shape.as_str() {
                    "pointer" => Shape::Pointer,
                    "grab" => Shape::Grab,
                    "grabbing" => Shape::Grabbing,
                    _ => Shape::Default,
                };
                if let (Some(cursor), Some(serial)) = (&self.cursor, self.serial) {
                    cursor.set_shape(serial, self.shape);
                }
            }
            Message::Close { id } => {
                self.views.remove(&id);
            }
            Message::Quit => {
                self.views.clear();
                self.exit = true;
            }
        }
    }

    fn open(&mut self, id: u32, rect: Rect) {
        self.views.remove(&id);
        let Some((output, actual)) = self.find_output(rect) else {
            emit(&Event::Error { message: "no output to show Capri on".into() });
            return;
        };
        let surface = self.compositor.create_surface(&self.qh);
        let layer =
            self.layer_shell.create_layer_surface(&self.qh, surface, Layer::Top, Some("capri"), Some(&output));
        layer.set_anchor(Anchor::TOP | Anchor::BOTTOM | Anchor::LEFT | Anchor::RIGHT);
        // Cover the whole output, panels included, like Electron's display bounds.
        layer.set_exclusive_zone(-1);
        layer.set_keyboard_interactivity(KeyboardInteractivity::None);
        layer.set_size(0, 0);
        let view = View {
            layer,
            output: actual,
            size: (0, 0),
            canvas: Vec::new(),
            dirty: None,
            waiting: false,
            buffer: None,
            input: Vec::new(),
        };
        // Nothing catches the pointer until Electron says where Capri is.
        view.apply_input(&self.compositor);
        view.layer.commit();
        self.views.insert(id, view);
    }

    fn view_of(&self, surface: &wl_surface::WlSurface) -> Option<u32> {
        self.views.iter().find(|(_, view)| view.layer.wl_surface() == surface).map(|(id, _)| *id)
    }

    fn present(&mut self, id: u32) {
        let Some(view) = self.views.get_mut(&id) else { return };
        if view.waiting || view.size.0 == 0 {
            return;
        }
        let Some((dx, dy, dw, dh)) = view.dirty.take() else { return };
        let (w, h) = (view.size.0 as i32, view.size.1 as i32);
        let Ok((buffer, canvas)) = self.pool.create_buffer(w, h, w * 4, wl_shm::Format::Argb8888) else {
            emit(&Event::Error { message: "could not allocate a frame buffer".into() });
            return;
        };
        canvas[..view.canvas.len()].copy_from_slice(&view.canvas);
        let surface = view.layer.wl_surface();
        // A new buffer holds the whole canvas; only the changed part needs repainting.
        surface.damage_buffer(dx as i32, dy as i32, dw as i32, dh as i32);
        if buffer.attach_to(surface).is_ok() {
            surface.frame(&self.qh, FrameCallbackData(surface.clone()));
            view.waiting = true;
            view.layer.commit();
            view.buffer = Some(buffer);
        }
    }
}

/// One layer surface on one output.
struct View {
    layer: LayerSurface,
    output: Rect,
    /// Configured surface size; zero until the compositor configures it.
    size: (u32, u32),
    canvas: Vec<u8>,
    /// Changed area not yet committed.
    dirty: Option<(u32, u32, u32, u32)>,
    /// A frame callback is pending; commits wait for it.
    waiting: bool,
    /// The last attached buffer stays alive until the next one replaces it.
    buffer: Option<Buffer>,
    input: Vec<Rect>,
}

impl View {
    fn apply_input(&self, compositor: &CompositorState) {
        if let Ok(region) = Region::new(compositor) {
            for rect in &self.input {
                region.add(rect.x, rect.y, rect.width, rect.height);
            }
            self.layer.set_input_region(Some(region.wl_region()));
        }
    }
}

fn button_name(button: u32) -> Option<&'static str> {
    match button {
        BTN_LEFT => Some("left"),
        BTN_RIGHT => Some("right"),
        BTN_MIDDLE => Some("middle"),
        _ => None,
    }
}

impl PointerHandler for App {
    fn pointer_frame(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_pointer::WlPointer,
        events: &[PointerEvent],
    ) {
        for event in events {
            let Some(id) = self.view_of(&event.surface) else { continue };
            let (x, y) = event.position;
            let (name, button) = match event.kind {
                PointerEventKind::Enter { serial } => {
                    self.serial = Some(serial);
                    if let Some(cursor) = &self.cursor {
                        cursor.set_shape(serial, self.shape);
                    }
                    ("enter", None)
                }
                PointerEventKind::Leave { .. } => {
                    self.serial = None;
                    ("leave", None)
                }
                PointerEventKind::Motion { .. } => ("motion", None),
                PointerEventKind::Press { button, .. } => ("down", button_name(button)),
                PointerEventKind::Release { button, .. } => ("up", button_name(button)),
                _ => continue,
            };
            emit(&Event::Pointer { id, event: name, x, y, button });
        }
    }
}

impl LayerShellHandler for App {
    fn closed(&mut self, _: &Connection, _: &QueueHandle<Self>, layer: &LayerSurface) {
        if let Some(id) = self.view_of(layer.wl_surface()) {
            self.views.remove(&id);
            emit(&Event::Closed { id });
        }
    }

    fn configure(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        layer: &LayerSurface,
        configure: LayerSurfaceConfigure,
        _: u32,
    ) {
        let Some(id) = self.view_of(layer.wl_surface()) else { return };
        let (width, height) = configure.new_size;
        if width == 0 || height == 0 || width > MAX_EDGE || height > MAX_EDGE {
            return;
        }
        let Some(view) = self.views.get_mut(&id) else { return };
        if (width, height) != view.size {
            view.size = (width, height);
            view.canvas = vec![0; (width * height * 4) as usize];
            view.waiting = false;
            view.buffer = None;
            emit(&Event::Configured { id, width, height, output: view.output });
        }
        // A configured surface needs a buffer to be mapped, even a transparent one.
        view.dirty = Some((0, 0, width, height));
        self.present(id);
    }
}

impl CompositorHandler for App {
    fn scale_factor_changed(&mut self, _: &Connection, _: &QueueHandle<Self>, _: &wl_surface::WlSurface, _: i32) {}

    fn transform_changed(
        &mut self,
        _: &Connection,
        _: &QueueHandle<Self>,
        _: &wl_surface::WlSurface,
        _: wl_output::Transform,
    ) {
    }

    fn frame(&mut self, _: &Connection, _: &QueueHandle<Self>, surface: &wl_surface::WlSurface, _: u32) {
        let Some(id) = self.view_of(surface) else { return };
        if let Some(view) = self.views.get_mut(&id) {
            view.waiting = false;
        }
        self.present(id);
    }

    fn surface_enter(&mut self, _: &Connection, _: &QueueHandle<Self>, _: &wl_surface::WlSurface, _: &wl_output::WlOutput) {}

    fn surface_leave(&mut self, _: &Connection, _: &QueueHandle<Self>, _: &wl_surface::WlSurface, _: &wl_output::WlOutput) {}
}

impl SeatHandler for App {
    fn seat_state(&mut self) -> &mut SeatState {
        &mut self.seats
    }

    fn new_seat(&mut self, _: &Connection, _: &QueueHandle<Self>, _: wl_seat::WlSeat) {}

    fn new_capability(&mut self, _: &Connection, qh: &QueueHandle<Self>, seat: wl_seat::WlSeat, capability: Capability) {
        if capability == Capability::Pointer && self.pointer.is_none() {
            if let Ok(pointer) = self.seats.get_pointer(qh, &seat) {
                self.cursor = self.cursor_shapes.as_ref().map(|m| m.get_shape_device(&pointer, qh));
                self.pointer = Some(pointer);
            }
        }
    }

    fn remove_capability(&mut self, _: &Connection, _: &QueueHandle<Self>, _: wl_seat::WlSeat, capability: Capability) {
        if capability == Capability::Pointer {
            if let Some(cursor) = self.cursor.take() {
                cursor.destroy();
            }
            if let Some(pointer) = self.pointer.take() {
                pointer.release();
            }
        }
    }

    fn remove_seat(&mut self, _: &Connection, _: &QueueHandle<Self>, _: wl_seat::WlSeat) {}
}

impl OutputHandler for App {
    fn output_state(&mut self) -> &mut OutputState {
        &mut self.outputs
    }

    fn new_output(&mut self, _: &Connection, _: &QueueHandle<Self>, _: wl_output::WlOutput) {
        self.outputs_changed();
    }

    fn update_output(&mut self, _: &Connection, _: &QueueHandle<Self>, _: wl_output::WlOutput) {
        self.outputs_changed();
    }

    fn output_destroyed(&mut self, _: &Connection, _: &QueueHandle<Self>, _: wl_output::WlOutput) {
        self.outputs_changed();
    }
}

impl App {
    fn outputs_changed(&self) {
        if self.ready {
            emit(&Event::Outputs { outputs: self.output_rects() });
        }
    }
}

impl ShmHandler for App {
    fn shm_state(&mut self) -> &mut Shm {
        &mut self.shm
    }
}

impl ProvidesRegistryState for App {
    fn registry(&mut self) -> &mut RegistryState {
        &mut self.registry
    }
    registry_handlers![OutputState, SeatState];
}

smithay_client_toolkit::delegate_registry!(App);
smithay_client_toolkit::delegate_dispatch2!(App);

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(header: &str, payload: &[u8]) -> Vec<u8> {
        let mut bytes = (header.len() as u32).to_le_bytes().to_vec();
        bytes.extend_from_slice(header.as_bytes());
        bytes.extend_from_slice(payload);
        bytes
    }

    #[test]
    fn frames_carry_a_json_header_and_exact_payload() {
        let pixels = [7u8; 2 * 1 * 4];
        let bytes = frame(r#"{"type":"patch","id":3,"x":1,"y":2,"width":2,"height":1,"bytes":8}"#, &pixels);
        let input = read_frame(&mut bytes.as_slice()).unwrap().unwrap();
        assert_eq!(input.message, Message::Patch { id: 3, x: 1, y: 2, width: 2, height: 1, bytes: 8 });
        assert_eq!(input.payload, pixels);
        let open = frame(r#"{"type":"open","id":1,"output":{"x":0,"y":0,"width":10,"height":5}}"#, &[]);
        assert!(matches!(read_frame(&mut open.as_slice()).unwrap().unwrap().message, Message::Open { .. }));
        assert!(read_frame(&mut [].as_slice()).unwrap().is_none());
    }

    #[test]
    fn malformed_frames_are_rejected() {
        let wrong = frame(r#"{"type":"patch","id":1,"x":0,"y":0,"width":2,"height":2,"bytes":4}"#, &[0; 4]);
        assert!(read_frame(&mut wrong.as_slice()).is_err());
        let huge = frame(r#"{"type":"patch","id":1,"x":0,"y":0,"width":20000,"height":1,"bytes":80000}"#, &[]);
        assert!(read_frame(&mut huge.as_slice()).is_err());
        assert!(read_frame(&mut [0u8, 0, 0, 0].as_slice()).is_err());
        assert!(read_frame(&mut frame("not json", &[]).as_slice()).is_err());
    }

    #[test]
    fn patches_are_clipped_to_the_canvas() {
        let mut canvas = vec![0u8; 4 * 3 * 4];
        let pixels: Vec<u8> = (0..(3 * 2 * 4)).map(|i| i as u8 + 1).collect();
        // A 3x2 patch at (2,1) on a 4x3 canvas keeps only its first column.
        assert_eq!(apply_patch(&mut canvas, (4, 3), (2, 1, 3, 2), &pixels), Some((2, 1, 2, 2)));
        assert_eq!(&canvas[((1 * 4 + 2) * 4)..((1 * 4 + 4) * 4)], &pixels[0..8]);
        assert_eq!(&canvas[((2 * 4 + 2) * 4)..((2 * 4 + 4) * 4)], &pixels[12..20]);
        assert_eq!(canvas[0], 0);
        assert_eq!(apply_patch(&mut canvas, (4, 3), (4, 0, 1, 1), &pixels[..4]), None);
    }
}
