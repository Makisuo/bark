//! The open Favorite's ring of polished metal: a squircle band round the tile in its colour, lit as a
//! rounded tube of metal that reflects a conic sweep of that colour. As the Favorite opens the
//! sweep turns, once every six seconds, and after `ROUNDS` it rests where it began. Its two glints
//! bloom, spilling light past the band onto the tile and the sidebar.
//! The band is an effect slot (`pseudo.rs`, the `metal` attribute) this compositor paints with
//! its own shader. The first-run ribbon uses the same effect slots and clipping. Frames without
//! effects or material layers use Rune's default drawing path.
//!
//! The sweep turns once in six seconds, 2° a frame at `PACE`, so the slot asks for frames at that
//! pace (`turn`) rather than the display's. Each is a frame of the whole window, which macOS
//! composites again too, so a ring that turned for as long as its Favorite was open kept Bark and
//! WindowServer busy all day. At rest it asks for none, nor while it is out of sight, the window
//! covered, or motion reduced.
use super::texture::{TEXTURE, Textures};
use rune::compose::{Compositor, DeviceKey, Frame};
use rune::gpu;
use rune::render::{CLIP_WGSL, EffectSite, KIND_EFFECT};
#[cfg(target_os = "macos")]
use std::ffi::c_void;
#[cfg(target_os = "macos")]
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};

/// Called once on the main thread with tightly packed premultiplied pixels (`w * h * 4` bytes, BGRA when
/// `bgra` is true, RGBA otherwise), or a null pointer when capture could not run.
#[cfg(target_os = "macos")]
pub type CaptureCallback = extern "C" fn(*mut c_void, *const u8, usize, u32, u32, bool);

#[cfg(target_os = "macos")]
pub type CaptureFn = extern "C" fn(*mut c_void, CaptureCallback);

#[cfg(target_os = "macos")]
static CAPTURE_PENDING: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
static CAPTURE_WAITERS: Mutex<Vec<(usize, CaptureCallback)>> = Mutex::new(Vec::new());

/// Queues a one-shot readback of the next rendered Rune frame (`Metal::render`) for in-process window
/// compositing (`Handoff.swift`), without requiring Screen Recording permission.
#[cfg(target_os = "macos")]
pub fn request_capture(context: *mut c_void, done: CaptureCallback) {
    if let Ok(mut waiters) = CAPTURE_WAITERS.lock() {
        waiters.push((context as usize, done));
        CAPTURE_PENDING.store(true, Ordering::Release);
    } else {
        done(context, std::ptr::null(), 0, 0, 0, true);
    }
}

/// Fails any queued capture waiters immediately (e.g. if the window handle is unavailable).
#[cfg(target_os = "macos")]
pub fn fail_captures() {
    for (ctx, done) in take_captures() {
        done(ctx as *mut c_void, std::ptr::null(), 0, 0, 0, true);
    }
}

#[cfg(target_os = "macos")]
fn take_captures() -> Vec<(usize, CaptureCallback)> {
    if !CAPTURE_PENDING.swap(false, Ordering::AcqRel) {
        return Vec::new();
    }
    CAPTURE_WAITERS
        .lock()
        .map(|mut waiters| std::mem::take(&mut *waiters))
        .unwrap_or_default()
}

/// The slot's `El::effect` mark.
pub const RIBBON: u32 = 0x7269626e;
pub const RING: u32 = 0x6d65_7461;
/// `animation: favorite-sheen 6s linear infinite`.
const TURN: f64 = 6.;
/// How many times it turns as its Favorite opens: whole rounds, so it rests where it began.
const ROUNDS: f64 = 2.;
/// How long that takes, in seconds.
pub const SHOW: f64 = ROUNDS * TURN;
/// Where the sweep begins and rests, and `--sheen` under `prefers-reduced-motion`: 315deg.
const STILL: f32 = 315. / 360.;
/// Frames a second while a ring turns.
const PACE: f32 = 30.;
/// How far a glint's bloom reaches past the band, in points (`El::effect_bleed` of the slot).
pub const BLOOM: f32 = 6.;
/// One draw's uniforms: seven `vec4`s, at the offsets a dynamic uniform binding may take.
const SIZE: u64 = 112;
const STRIDE: u64 = 256;

const SHADER: &str = concat!(
    include_str!("welcome.wgsl"),
    "\n",
    r"
struct U { rect: vec4f, clip: vec4f, fade: vec4<u32>, frame: vec4f, color: vec4f, shape: vec4f, light: vec4f }
@group(0) @binding(0) var<uniform> u: U;
struct V { @builtin(position) pos: vec4f }

// The quad covers the band and the reach of its bloom round it.
@vertex fn vs(@builtin(vertex_index) vi: u32) -> V {
    let c = vec2f(f32(vi & 1u), f32(vi >> 1u));
    let reach = u.light.x;
    let l = (u.rect.xy - vec2f(reach) + c * (u.rect.zw + vec2f(2.0 * reach)) - u.frame.xy) / u.frame.zw;
    return V(vec4f(l.x * 2.0 - 1.0, 1.0 - l.y * 2.0, 0.0, 1.0));
}

fn decode(x: vec3f) -> vec3f {
    return select(pow((x + 0.055) / 1.055, vec3f(2.4)), x / 12.92, x <= vec3f(0.04045));
}

// The distance from `q` to a box `half` across each way whose corners are the web's squircle,
// `border-radius: r` under `corner-shape: squircle`: the superellipse x⁴ + y⁴ = r⁴. Its L4 norm
// over its gradient's length is the distance near the edge, where the band and its bloom are.
fn sd_squircle(q: vec2f, half: vec2f, radius: f32) -> f32 {
    let r = max(min(radius, min(half.x, half.y)), 0.0);
    let a = abs(q) - half + vec2f(r);
    let m = max(a, vec2f(0.0));
    let m2 = m * m;
    let n = sqrt(sqrt(m2.x * m2.x + m2.y * m2.y));
    let g = select(1.0, sqrt(m2.x * m2.x * m2.x + m2.y * m2.y * m2.y) / (n * n * n), n > 1e-4);
    return (n - r) / max(g, 1e-4) + min(max(a.x, a.y), 0.0);
}

// `color-mix(in srgb, ring p%, other)`, in the sRGB-encoded values CSS mixes.
fn mixed(ring: vec3f, p: f32, other: f32) -> vec3f {
    return ring * p + vec3f(other * (1.0 - p));
}

// What the metal reflects: the web ring's conic stops, `t` from 0 to 1 clockwise from its start.
fn sweep(ring: vec3f, t: f32) -> vec3f {
    var at = array<f32, 13>(0.0, 0.12, 0.22, 0.25, 0.28, 0.38, 0.5, 0.62, 0.72, 0.75, 0.78, 0.88, 1.0);
    var stop = array<vec3f, 13>(
        mixed(ring, 0.7, 0.0),
        ring,
        mixed(ring, 0.25, 1.0),
        vec3f(1.0),
        mixed(ring, 0.25, 1.0),
        ring,
        mixed(ring, 0.55, 0.0),
        ring,
        mixed(ring, 0.4, 1.0),
        mixed(ring, 0.85, 1.0),
        mixed(ring, 0.4, 1.0),
        ring,
        mixed(ring, 0.7, 0.0),
    );
    for (var i = 1u; i < 13u; i++) {
        if (t <= at[i]) {
            return mix(stop[i - 1u], stop[i], (t - at[i - 1u]) / (at[i] - at[i - 1u]));
        }
    }
    return stop[12];
}

// How bright the glints are at `t`: the white one at a quarter turn, the softer one at three.
fn glint(t: f32) -> f32 {
    let a = abs(fract(t - 0.25 + 0.5) - 0.5);
    let b = abs(fract(t - 0.75 + 0.5) - 0.5);
    return exp(-a * a / 0.0018) + 0.55 * exp(-b * b / 0.0018);
}

@fragment fn fs(v: V) -> @location(0) vec4f {
    let p = v.pos.xy + u.frame.xy;
    if (u.light.y > 0.5) { return welcome(p); }
    let half = u.rect.zw * 0.5;
    let q = p - u.rect.xy - half;
    let radius = u.shape.x;
    let width = u.shape.y;
    let outer = sd_squircle(q, half, radius);
    let inner = sd_squircle(q, half - vec2f(width), max(radius - width, 0.0));
    // The band between the box's rounded edge and its padding box's, one device pixel soft.
    let band = clamp(0.5 - outer, 0.0, 1.0) * clamp(0.5 + inner, 0.0, 1.0);
    // CSS turns a conic gradient clockwise from straight up, `from` the sheen's angle.
    let angle = atan2(q.x, -q.y) / 6.28318531;
    let t = fract(angle - u.shape.z);

    // The band's cross-section is half a tube: `s` runs from its inner edge (-1) to its outer
    // (1), and the surface faces out of the screen at its crest and sideways at its edges.
    let s = clamp((-outer / width) * -2.0 + 1.0, -1.0, 1.0);
    let lift = sqrt(max(1.0 - s * s, 0.0));
    let e = vec2f(1.0, 0.0);
    let grad = normalize(vec2f(
        sd_squircle(q + e.xy, half, radius) - sd_squircle(q - e.xy, half, radius),
        sd_squircle(q + e.yx, half, radius) - sd_squircle(q - e.yx, half, radius),
    ) + vec2f(1e-5));
    let n = normalize(vec3f(grad * s, lift));
    // The tube's curve bends what it reflects: a turn of the sweep either side of the crest.
    let bent = fract(t + s * 0.015);
    var rgb = sweep(u.color.rgb, bent);
    // A key light from the top left, as the window's light falls: a soft diffuse term, a
    // sharp highlight along the crest, and the edges dimming as the tube turns away.
    let light = normalize(vec3f(-0.45, -0.6, 0.66));
    let diffuse = 0.88 + 0.16 * max(dot(n, light), 0.0);
    let h = normalize(light + vec3f(0.0, 0.0, 1.0));
    let spec = pow(max(dot(n, h), 0.0), 90.0);
    let occlusion = 0.84 + 0.16 * lift;
    let g = glint(t);
    rgb = rgb * diffuse * occlusion + vec3f(spec * 0.22) + vec3f(g * lift * lift * 0.1);
    rgb = min(rgb, vec3f(1.0));

    // The bloom: light from the glints spilling either side of the band, falling off with
    // the distance from it. Drawn under the band and added to what lies beneath.
    let reach = max(u.light.x, 1.0);
    // Mostly outward: the card under the ring takes only a little of it.
    let inward = select(1.0, 0.3, inner < 0.0);
    let d = max(max(outer, -inner), 0.0) / reach;
    let bloom = g * exp(-d * d * 6.0) * (1.0 - band) * 0.16 * inward;
    let glow = mix(u.color.rgb, vec3f(1.0), 0.35);

    var lit = rgb;
    var halo = glow;
    if (u.shape.w < 0.5) {
        lit = decode(rgb);
        halo = decode(glow);
    }
    let clip = clip_alpha(p, u.clip, u.fade) * u.color.a;
    let a = band * clip;
    let b = bloom * clip;
    // Premultiplied: the band over the bloom, and the bloom only half as opaque as it is
    // bright, so it lightens what is under it more than it covers it.
    return vec4f(lit * a + halo * b * (1.0 - a), a + b * 0.5 * (1.0 - a));
}
"
);

/// What the compositor made on one device.
struct Gpu {
    key: DeviceKey,
    layout: gpu::BindGroupLayout,
    pipelines: Vec<(gpu::TextureFormat, gpu::RenderPipeline)>,
    module: gpu::ShaderModule,
    pipeline_layout: gpu::PipelineLayout,
    /// One `STRIDE` per ring a frame draws, and its binding.
    buffer: Option<(u64, gpu::Buffer, gpu::BindGroup)>,
}

impl Gpu {
    fn new(device: &gpu::Device, key: DeviceKey) -> Gpu {
        // As a theme's textures do (`texture.rs`): Rune compiles no other shader than its own unasked.
        gpu::register_wgsl_compiler();
        let layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some("metal ring"),
            entries: &[gpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: gpu::ShaderStages::VERTEX_FRAGMENT,
                ty: gpu::BindingType::Buffer {
                    ty: gpu::BufferBindingType::Uniform,
                    has_dynamic_offset: true,
                    min_binding_size: gpu::BufferSize::new(SIZE),
                },
                count: None,
            }],
        });
        let pipeline_layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some("metal ring"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        let module = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label: Some("metal ring"),
            source: gpu::ShaderSource::Wgsl(format!("{CLIP_WGSL}\n{SHADER}").into()),
        });
        Gpu {
            key,
            layout,
            pipelines: Vec::new(),
            module,
            pipeline_layout,
            buffer: None,
        }
    }

    /// Room for `rings` draws this frame.
    fn reserve(&mut self, device: &gpu::Device, rings: u64) {
        if self
            .buffer
            .as_ref()
            .is_some_and(|(room, ..)| *room >= rings)
        {
            return;
        }
        let room = rings.next_power_of_two().max(4);
        let buffer = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("metal ring"),
            size: room * STRIDE,
            usage: gpu::BufferUsages::UNIFORM | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("metal ring"),
            layout: &self.layout,
            entries: &[gpu::BindGroupEntry {
                binding: 0,
                resource: gpu::BindingResource::Buffer(gpu::BufferBinding {
                    buffer: &buffer,
                    offset: 0,
                    size: gpu::BufferSize::new(SIZE),
                }),
            }],
        });
        self.buffer = Some((room, buffer, group));
    }

    fn pipeline(&mut self, device: &gpu::Device, format: gpu::TextureFormat) -> usize {
        if let Some(at) = self.pipelines.iter().position(|(f, _)| *f == format) {
            return at;
        }
        let pipeline = device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label: Some("metal ring"),
            layout: Some(&self.pipeline_layout),
            vertex: gpu::VertexState {
                module: &self.module,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            primitive: gpu::PrimitiveState {
                topology: gpu::PrimitiveTopology::TriangleStrip,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: Default::default(),
            fragment: Some(gpu::FragmentState {
                module: &self.module,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(gpu::ColorTargetState {
                    format,
                    blend: Some(gpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                    write_mask: gpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });
        self.pipelines.push((format, pipeline));
        self.pipelines.len() - 1
    }
}

/// Rune frames need a custom pass only for rings or native material layers.
#[derive(Default)]
pub struct Metal {
    gpu: Option<Gpu>,
    textures: Textures,
    drew: bool,
    /// Only the main window's compositor drains `CAPTURE_WAITERS`, so embedded surfaces never steal a capture.
    #[cfg(target_os = "macos")]
    captures: bool,
}

impl Metal {
    /// Compositor for the main window, which services update-handoff frame captures.
    #[cfg(target_os = "macos")]
    pub fn main_window() -> Self {
        Self {
            captures: true,
            ..Self::default()
        }
    }
}

/// The slot's clock: a stepped loop that changes nothing but wakes the window `PACE` times a
/// second, each frame drawing the sweep where the window's clock has turned it.
pub fn turn() -> rune::Cycle {
    rune::Cycle {
        period: TURN as f32,
        phase: 0.,
        stops: &[(0., 1.), (1., 1.)],
        still: 1.,
        fps: PACE,
    }
}

/// The slot's payload (`El::effect_data`): its colour as sRGB bytes, its radius, its width, and where
/// in a round the clock was as it began to turn, or `RESTING`.
pub fn data(color: rune::Color, radius: f32, width: f32, began: Option<f64>) -> [f32; 4] {
    let byte = |v: f32| (v.clamp(0., 1.) * 255.).round() as u32;
    let [r, g, b] = [color.r, color.g, color.b].map(|v| byte(rune::color::srgb_encode(v)));
    let rgba = r << 24 | g << 16 | b << 8 | byte(color.a);
    let from = began.map_or(RESTING, |began| (began / TURN).rem_euclid(1.) as f32);
    [f32::from_bits(rgba), radius, width, from]
}

/// `data`'s last word for a ring that does not turn.
const RESTING: f32 = -1.;

/// How far round the sweep of a ring that began at `from` (`data`) is at `clock`.
fn phase(from: f32, clock: f64) -> f32 {
    if from < 0. {
        return STILL;
    }
    (f64::from(STILL) + clock / TURN - f64::from(from)).rem_euclid(1.) as f32
}

impl Compositor<crate::Tree> for Metal {
    /// Rune lost the device, or let it go: what was made on it is no use on the next one.
    fn release_gpu(&mut self) {
        self.gpu = None;
        self.textures = Textures::default();
    }

    fn render(&mut self, f: &mut Frame<'_, crate::Tree>) {
        let rings =
            f.rt.instances
                .iter()
                .filter(|i| i.params[1] == KIND_EFFECT)
                .count() as u64;
        // Before anything is drawn: the shapes' pictures are passes of their own.
        let textured = self.textures.prepare(f);
        let moving = !textured
            || self.textures.flowing()
            || f.rt.instances.iter().any(|i| i.params[1] == KIND_EFFECT && !super::texture::marked(i));
        let materials = f.rt.state.glass_enabled;
        #[cfg(target_os = "macos")]
        let materials = materials && !f.rt.state.glass.borrow().is_empty();
        let own = rings > 0 || materials;
        // Textures at rest draw the same frame again: a due timer that changes nothing needs none.
        self.drew = materials || (rings > 0 && moving);
        let clear = f.rt.clear_color();
        if own {
            f.ui.set_fade_stops(f.rt.fade_stops());
            f.ui.prepare(
                f.device,
                f.queue,
                &mut f.rt.text.atlas,
                &f.rt.instances,
                f.size,
            );
        }
        if !own {
            f.draw_ui();
        } else if rings == 0 {
            #[cfg(target_os = "macos")]
            crate::material::draw(f, clear, &mut |_, _| {});
        } else {
            let (device, queue) = (f.device, f.queue);
            let key = f.device_key();
            if self.gpu.as_ref().is_none_or(|gpu| gpu.key != key) {
                self.gpu = Some(Gpu::new(device, key));
            }
            let Some(gpu) = self.gpu.as_mut() else { return };
            gpu.reserve(device, rings);
            let (reduced, clock) = (f.rt.reduced_motion, f.rt.clock);
            let mut next = 0u64;
            let textures = &mut self.textures;
            let mut draw_ring = |pass: &mut gpu::RenderPass<'_>, site: &EffectSite<'_>| {
                if site.mark == TEXTURE {
                    return textures.draw(device, queue, pass, site);
                }
                if !matches!(site.mark, RING | RIBBON) || next >= rings {
                    return;
                }
                let at = gpu.pipeline(device, site.format);
                let Some((_, buffer, group)) = &gpu.buffer else {
                    return;
                };
                let i = site.instance;
                let rgba = site.data[0].to_bits();
                let channel = |shift: u32| ((rgba >> shift) & 0xff) as f32 / 255.;
                let fade = i.fade.map(f32::from_bits);
                let words: [[f32; 4]; 7] = [
                    i.rect,
                    i.clip,
                    fade,
                    [
                        site.origin[0],
                        site.origin[1],
                        site.size[0] as f32,
                        site.size[1] as f32,
                    ],
                    [channel(24), channel(16), channel(8), channel(0)],
                    if site.mark == RIBBON {
                        [
                            site.data[2],
                            site.data[3],
                            0.,
                            if site.srgb_blend { 1. } else { 0. },
                        ]
                    } else {
                        [
                            site.data[1] * site.scale,
                            site.data[2] * site.scale,
                            phase(if reduced { RESTING } else { site.data[3] }, clock),
                            if site.srgb_blend { 1. } else { 0. },
                        ]
                    },
                    if site.mark == RIBBON {
                        [0., 1., site.data[0], site.data[1]]
                    } else {
                        [BLOOM * site.scale, 0., 0., 0.]
                    },
                ];
                let bytes: Vec<u8> = words
                    .iter()
                    .flatten()
                    .flat_map(|v| v.to_le_bytes())
                    .collect();
                let offset = next * STRIDE;
                next += 1;
                queue.write_buffer(buffer, offset, &bytes);
                pass.set_pipeline(&gpu.pipelines[at].1);
                // The offset is under the buffer's room, a multiple of 256: it fits in a u32.
                pass.set_bind_group(0, group, &[offset as u32]);
                pass.draw(0..4, 0..1);
            };
            if materials {
                #[cfg(target_os = "macos")]
                crate::material::draw(f, clear, &mut draw_ring);
            } else {
                f.ui.draw_with(f.encoder, f.target, clear, &mut draw_ring);
            }
        }
        // Only desktop windows run Rune's own hook after a frame.
        #[cfg(target_arch = "wasm32")]
        crate::orb::present(f.rt);
        #[cfg(target_os = "macos")]
        if self.captures {
            let waiters = take_captures();
            if !waiters.is_empty() {
                let captured = self.capture_frame(f, rings, clear);
                let bgra = matches!(
                    f.format,
                    gpu::TextureFormat::Bgra8Unorm | gpu::TextureFormat::Bgra8UnormSrgb
                );
                for (ctx, done) in waiters {
                    match &captured {
                        Some((pixels, w, h)) => done(
                            ctx as *mut c_void,
                            pixels.as_ptr(),
                            pixels.len(),
                            *w,
                            *h,
                            bgra,
                        ),
                        None => done(ctx as *mut c_void, std::ptr::null(), 0, 0, 0, bgra),
                    }
                }
            }
        }
    }

    fn draws_own(&self) -> bool {
        self.drew
    }
}

#[cfg(target_os = "macos")]
impl Metal {
    /// Renders the already-prepared frame into a temporary `COPY_SRC` texture and reads back tightly
    /// packed pixels (`w * h * 4`). Runs only when `Handoff` asks for a snapshot right before an update.
    fn capture_frame<S: 'static>(
        &mut self,
        f: &Frame<'_, S>,
        rings: u64,
        clear: [f32; 4],
    ) -> Option<(Vec<u8>, u32, u32)> {
        let (w, h) = f.size;
        if w == 0 || h == 0 {
            return None;
        }
        let texture = f.device.create_texture(&gpu::TextureDescriptor {
            label: Some("handoff capture"),
            size: gpu::Extent3d {
                width: w,
                height: h,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format: f.format,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = texture.create_view(&gpu::TextureViewDescriptor::default());
        let mut encoder = f
            .device
            .create_command_encoder(&gpu::CommandEncoderDescriptor {
                label: Some("handoff capture"),
            });
        if rings == 0 {
            f.ui.draw(&mut encoder, &view, clear);
        } else if let Some(gpu) = self.gpu.as_mut() {
            let mut next = 0u64;
            let textures = &mut self.textures;
            f.ui.draw_with(
                &mut encoder,
                &view,
                clear,
                &mut |pass, site: &EffectSite<'_>| {
                    if site.mark == TEXTURE {
                        return textures.draw(f.device, f.queue, pass, site);
                    }
                    if !matches!(site.mark, RING | RIBBON) || next >= rings {
                        return;
                    }
                    let at = gpu.pipeline(f.device, site.format);
                    let Some((_, _, group)) = &gpu.buffer else {
                        return;
                    };
                    let offset = next * STRIDE;
                    next += 1;
                    pass.set_pipeline(&gpu.pipelines[at].1);
                    pass.set_bind_group(0, group, &[offset as u32]);
                    pass.draw(0..4, 0..1);
                },
            );
        }
        let row_bytes = w.checked_mul(4)?;
        let align = gpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        let padded = row_bytes.div_ceil(align) * align;
        let total = u64::from(padded).checked_mul(u64::from(h))?;
        let staging = f.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("handoff staging"),
            size: total,
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        encoder.copy_texture_to_buffer(
            gpu::TexelCopyTextureInfo {
                texture: &texture,
                mip_level: 0,
                origin: gpu::Origin3d::ZERO,
                aspect: gpu::TextureAspect::All,
            },
            gpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: gpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(padded),
                    rows_per_image: Some(h),
                },
            },
            gpu::Extent3d {
                width: w,
                height: h,
                depth_or_array_layers: 1,
            },
        );
        f.queue.submit(Some(encoder.finish()));
        let slice = staging.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(gpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        let _ = f.device.poll(gpu::PollType::wait_indefinitely());
        rx.recv().ok()?.ok()?;
        let mapped = slice.get_mapped_range().ok()?;
        let mut pixels = Vec::with_capacity((row_bytes as usize) * (h as usize));
        for y in 0..h as usize {
            let start = y * (padded as usize);
            pixels.extend_from_slice(&mapped[start..start + (row_bytes as usize)]);
        }
        drop(mapped);
        staging.unmap();
        Some((pixels, w, h))
    }
}

#[cfg(test)]
mod tests {
    use rune::{Env, Runtime};

    fn ringed() -> Runtime<super::super::Tree> {
        let node = |value: serde_json::Value| serde_json::from_value::<super::super::Item>(value);
        let mut tree = super::super::Tree::default();
        tree.apply(super::super::Patch {
            put: vec![
                node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})).unwrap(),
                node(serde_json::json!({"id":1,"tag":"div","children":[],
                    "attrs":{"metal":"2 14 2 #3478f6","width":"40","height":"40"}}))
                .unwrap(),
            ],
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, super::super::view, (320., 240.), Env::new(false, 2.));
        rt.poll = Some(super::super::motion::poll);
        rt
    }

    #[test]
    fn the_ring_and_welcome_shader_is_valid_wgsl() {
        let source = format!("{}\n{}", super::CLIP_WGSL, super::SHADER);
        let module = naga::front::wgsl::parse_str(&source).expect("the ring's WGSL parses");
        naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::empty(),
        )
        .validate(&module)
        .expect("the ring's WGSL validates");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_graphics_card_builds_the_ring_and_welcome_shader() {
        // Rune's own compiler takes it from here, and panics on a built-in it does not know.
        let on = rune::render::Gpu::headless();
        let mut gpu = super::Gpu::new(&on.device, super::DeviceKey::next());
        assert_eq!(gpu.pipeline(&on.device, rune::render::OFFSCREEN_FORMAT_LINEAR), 0);
    }

    #[test]
    fn a_turning_ring_wakes_its_window_at_its_pace_and_lets_it_rest_between() {
        let mut rt = ringed();
        for _ in 0..8 {
            rt.frame(1. / 120.);
        }
        assert!(
            !rt.frame(1. / 120.),
            "the ring keeps no display link running"
        );
        let wake = rt.wake_deadline().expect("the ring's next frame") - rt.clock;
        assert!(
            wake > 1. / 60. && wake <= 1. / super::PACE as f64 + 1e-6,
            "next frame in {wake}s"
        );
    }

    /// Steps the clock as the window does, sleeping until each wake, and counts the frames.
    fn frames_until(rt: &mut Runtime<super::super::Tree>, until: f64) -> u32 {
        let mut frames = 0;
        while rt.clock < until {
            let Some(wake) = rt.wake_deadline().filter(|wake| *wake < until) else {
                break;
            };
            rt.frame((wake - rt.clock).max(1. / 120.));
            frames += 1;
        }
        frames
    }

    #[test]
    fn a_ring_turns_as_its_favorite_opens_and_then_lets_the_window_sleep() {
        let mut rt = ringed();
        rt.frame(1. / 120.);
        let opened = frames_until(&mut rt, 5.);
        assert!(opened > 100, "it turns at first: {opened} frames");
        frames_until(&mut rt, 20.);
        assert_eq!(
            rt.wake_deadline(),
            None,
            "a Favorite left open redraws the window for ever"
        );
        // Another tab opens, then the Favorite again: its ring turns anew.
        let tile = |metal: bool| {
            let mut attrs = serde_json::json!({"width":"40","height":"40"});
            if metal {
                attrs["metal"] = "2 14 2 #3478f6".into();
            }
            super::super::Patch {
                put: vec![
                    serde_json::from_value(
                        serde_json::json!({"id":1,"tag":"div","children":[],"attrs":attrs}),
                    )
                    .unwrap(),
                ],
                drop: vec![],
            }
        };
        for metal in [false, true] {
            rt.update(|tree, _| tree.receive(tile(metal)));
            for _ in 0..8 {
                rt.frame(1. / 120.);
            }
            assert_eq!(rt.wake_deadline().is_some(), metal);
        }
    }

    #[test]
    fn a_ring_begins_and_rests_at_the_same_place() {
        let began = 1234.5;
        let from = super::data(rune::Color::BLACK, 14., 2., Some(began))[3];
        let near = |a: f32, b: f32| assert!((a - b).abs() < 1e-3, "{a} is not {b}");
        near(super::phase(from, began), super::STILL);
        near(super::phase(from, began + super::TURN / 4.), super::STILL + 0.25 - 1.);
        near(super::phase(from, began + super::SHOW), super::STILL);
        let resting = super::data(rune::Color::BLACK, 14., 2., None)[3];
        assert_eq!(super::phase(resting, began), super::STILL);
    }

    #[test]
    fn a_ring_held_still_for_reduced_motion_asks_for_no_frames() {
        let mut rt = ringed();
        rt.set_system_reduced_motion(true);
        for _ in 0..8 {
            rt.frame(1. / 120.);
        }
        assert!(!rt.frame(1. / 120.));
        assert_eq!(rt.wake_deadline(), None);
    }
}
