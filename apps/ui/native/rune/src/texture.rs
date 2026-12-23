//! A theme's texture (`ThemeTexture` in `@bark/protocol`): its colours as pools, silk, curtains of light,
//! a sun, a dither or whatever its own shader makes of them (`shader.rs`), where a plain theme shows a
//! gradient (`backdrop.rs`). `backdrop.wgsl` draws it in an effect slot (`El::effect`) that `metal.rs`
//! hands here.
//!
//! What costs in it, where its shapes lie, is kept in a small picture, a texel every `STEP` points, and
//! worked out again only when that changes. So a window at rest under one draws no frames of its own,
//! and one that draws for something else pays for a sampled picture and the grain. The shapes flow for
//! `FLOW` seconds as a theme comes on or changes, and then hold still: a backdrop that moved for as long
//! as the window was open would keep Bark and WindowServer busy all day, as `metal.rs` says of its ring.
use super::contract::cls;
use super::shader::{self, KNOBS, Program, Shader};
use super::{Item, Tree};
use rune::compose::{DeviceKey, Frame};
use rune::gpu;
use rune::render::{CLIP_WGSL, EffectSite, Instance, KIND_EFFECT, OFFSCREEN_FORMAT_LINEAR};
use rune::{El, col, color::hex};
use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

/// The slot's `El::effect` mark.
pub const TEXTURE: u32 = 0x7465_7874;
/// How long the shapes flow for as a theme comes on, in seconds.
pub const FLOW: f64 = 3.2;
/// How far they flow, on the shader's clock, and where on it they rest.
const SWAY: f32 = 2.4;
const REST: f32 = 3.;
/// Points to a texel of the shapes' picture, and in a part no larger than `SMALL`, a swatch.
const STEP: f32 = 4.;
const SMALL: f32 = 80.;
/// The middle of the window's sidebar, in points: a sun hangs there, not behind the page.
const SIDEBAR: f32 = 125.;
/// `grainOpacity` (`theme.ts`) of full grain, which the `grain` attribute is a share of.
const FULL_GRAIN: f32 = 0.55;
const FIELD: gpu::TextureFormat = gpu::TextureFormat::Rg16Float;

const SHADER: &str = concat!(
    include_str!("shapes.wgsl"),
    include_str!("backdrop.wgsl"),
    r"
struct U {
    rect: vec4f, clip: vec4f, fade: vec4<u32>, frame: vec4f,
    // rgb, then: grain, how solid it is drawn, whether to write sRGB as it is.
    start: vec4f, middle: vec4f, end: vec4f,
    // kind, whether the theme is light, device pixels to a point.
    look: vec4f,
}
@group(0) @binding(0) var<uniform> u: U;
@group(1) @binding(0) var shapes: texture_2d<f32>;
@group(1) @binding(1) var smooth_: sampler;

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
    let c = vec2f(f32(vi & 1u), f32(vi >> 1u));
    let l = (u.rect.xy + c * u.rect.zw - u.frame.xy) / u.frame.zw;
    return vec4f(l.x * 2. - 1., 1. - l.y * 2., 0., 1.);
}

fn decode(x: vec3f) -> vec3f {
    return select(pow((x + .055) / 1.055, vec3f(2.4)), x / 12.92, x <= vec3f(.04045));
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let p = pos.xy + u.frame.xy;
    let pixel = p - u.rect.xy;
    let kind = u32(u.look.x);
    let scale = u.look.z;
    var at = pixel;
    if (kind == DITHER) { at = (floor(pixel / (3. * scale)) + .5) * 3. * scale; }
    let shape = textureSampleLevel(shapes, smooth_, at / u.rect.zw, 0.).xy;
    let ink = Ink(u.start.rgb, u.middle.rgb, u.end.rgb, u.look.y > .5);
    let rgb = paint(ink, kind, shape, pixel, scale, u.start.w);
    let a = clip_alpha(p, u.clip, u.fade) * u.middle.w;
    return vec4f(select(decode(rgb), rgb, u.end.w > .5) * a, a);
}
"
);

/// Draws the picture of one of Bark's own shapes; a theme's own shader has a pass like it (`shader.rs`).
fn field_shader() -> String {
    format!(
        "{}{}{}{}",
        include_str!("shapes.wgsl"),
        include_str!("backdrop.wgsl"),
        shader::PASS,
        r"
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let f = bark_field;
    let p = pos.xy / f.size * vec2f(f.aspect, 1.);
    return vec4f(field(u32(f.kind), p, f.time, f.focus), 0., 0.);
}
"
    )
}

/// What a part's attributes say of its theme's texture.
#[derive(Clone, Copy, PartialEq)]
pub struct Look {
    kind: u8,
    stops: [[u8; 3]; 3],
    light: bool,
    /// From 0 to 1.
    grain: f32,
    /// How strongly it covers what is behind it, from 0 to 1.
    pub strength: f32,
    window: bool,
}

/// The number `backdrop.wgsl` knows a texture by, or a theme's own shader's place (`shader::kind`), which
/// is Mesh when there is none that can be drawn.
fn kind(name: &str, source: Option<&String>) -> Option<u8> {
    Some(match name {
        "custom" => source.and_then(|source| shader::kind(source)).unwrap_or(1),
        "mesh" => 1,
        "silk" => 2,
        "aurora" => 3,
        "halo" => 4,
        "dither" => 5,
        _ => return None,
    })
}

impl Item {
    /// The texture this part shows its theme as; none for a plain one.
    pub(crate) fn texture(&self) -> Option<Look> {
        // Most parts are asked and few have one.
        self.attrs.contains_key("texture").then(|| {
            Look::of(&self.attrs, self.class(cls::APP), self.strength().unwrap_or(1.))
        }).flatten()
    }
}

impl Look {
    /// What `backdropPaint` (`Styles.ts`) says of a texture; `window` when it fills the main window.
    pub(crate) fn of<S: std::hash::BuildHasher>(
        attrs: &HashMap<String, String, S>,
        window: bool,
        strength: f32,
    ) -> Option<Self> {
        let kind = kind(attrs.get("texture")?, attrs.get("shader"))?;
        let stop = |key: &str| {
            let [r, g, b, _] = hex(attrs.get(key)?)?.premul_srgb(1.);
            Some([r, g, b].map(|c| (c * 255.).round() as u8))
        };
        let (start, end) = (stop("fill")?, stop("end")?);
        let between = std::array::from_fn(|k| start[k].midpoint(end[k]));
        let number = |key: &str| attrs.get(key).and_then(|v| v.parse::<f32>().ok());
        Some(Self {
            kind,
            stops: [start, stop("middle").unwrap_or(between), end],
            light: attrs.get("scheme").is_some_and(|scheme| scheme == "light"),
            grain: (number("grain").unwrap_or(0.) / FULL_GRAIN).clamp(0., 1.),
            strength: strength.clamp(0., 1.),
            window,
        })
    }

    /// The slot's payload (`El::effect_data`): each a whole number an `f32` holds exactly.
    fn pack(self) -> [f32; 4] {
        let [a, b, c] = self
            .stops
            .map(|[r, g, b]| (u32::from(r) << 16 | u32::from(g) << 8 | u32::from(b)) as f32);
        let byte = |v: f32| (v * 255.).round() as u32;
        let flags = u32::from(self.kind & 63) | u32::from(self.light) << 6 | u32::from(self.window) << 7;
        [a, b, c, (flags | byte(self.grain) << 8 | byte(self.strength) << 16) as f32]
    }

    fn unpack([a, b, c, rest]: [f32; 4]) -> Self {
        let rest = rest as u32;
        let part = |shift: u32| (rest >> shift & 0xff) as f32 / 255.;
        Self {
            kind: (rest & 63) as u8,
            stops: [a, b, c].map(|v| {
                let [_, r, g, b] = (v as u32).to_be_bytes();
                [r, g, b]
            }),
            light: rest & 64 != 0,
            window: rest & 128 != 0,
            grain: part(8),
            strength: part(16),
        }
    }

    /// The texture as a layer of the part it covers, drawn at the display's pace while it is `flowing`.
    pub(crate) fn layer(self, flowing: bool) -> El {
        let mut slot = col()
            .key("texture")
            .pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .effect(TEXTURE)
            .effect_data(self.pack())
            .inert()
            .a11y_hidden();
        if flowing {
            slot = slot.cycle(rune::Cycle {
                period: 1.,
                phase: 0.,
                stops: &[(0., 1.), (1., 1.)],
                still: 1.,
                fps: 60.,
            });
        }
        slot
    }
}

/// The shader's clock `now`, for shapes that began to flow at `began`: fast at first, easing to rest.
fn time(began: Option<f64>, now: f64) -> f32 {
    let left = began.map_or(0., |began| 1. - ((now - began) / FLOW).clamp(0., 1.)) as f32;
    REST - SWAY * left * left * left
}

/// What a picture of the shapes was drawn from. The theme's colours are not in it: a drag on the colour
/// pad, and every swatch of one texture, share a picture.
#[derive(Clone, Copy, PartialEq)]
struct Shape {
    kind: u8,
    /// Of a theme's own shader, which source it is (`Shader::id`); 0 for Bark's.
    source: u32,
    texels: [u32; 2],
    /// Bits of the clock, the sun's place and the width over the height.
    time: u32,
    focus: u32,
    aspect: u32,
}

impl Shape {
    /// `size` is the part's in device pixels, `scale` of them to a point.
    fn of(look: Look, source: u32, size: [f32; 2], scale: f32, time: f32) -> Self {
        let [w, h] = size.map(|side| (side / scale.max(0.01)).max(1.));
        let step = if w.max(h) <= SMALL { 1. } else { STEP };
        let aspect = w / h;
        let focus = if look.window { (SIDEBAR / h).min(aspect / 2.) } else { aspect / 2. };
        Self {
            kind: look.kind,
            source,
            texels: [w, h].map(|side| ((side / step).ceil() as u32).clamp(2, 2048)),
            time: time.to_bits(),
            focus: focus.to_bits(),
            aspect: aspect.to_bits(),
        }
    }
}

struct Field {
    shape: Shape,
    view: gpu::TextureView,
    group: gpu::BindGroup,
    seen: bool,
}

const SIZE: u64 = 128;
const STRIDE: u64 = 256;
/// Themes' own shaders kept built, past those of the frame: what the editor goes back and forth between.
const OWN: usize = 8;

struct Gpu {
    module: gpu::ShaderModule,
    layout: gpu::PipelineLayout,
    pipelines: Vec<(gpu::TextureFormat, gpu::RenderPipeline)>,
    uniforms: gpu::BindGroupLayout,
    /// Of `shader::PASS`, which every picture of shapes is drawn with. Spelled out: Rune's Metal binds
    /// nothing to a pipeline left to work out its own.
    shape: gpu::BindGroupLayout,
    shape_layout: gpu::PipelineLayout,
    pictures: gpu::BindGroupLayout,
    sampler: gpu::Sampler,
    field: gpu::RenderPipeline,
    /// The passes of themes' own shaders, the one drawn last at the end.
    own: Vec<(Arc<Program>, gpu::RenderPipeline)>,
    fields: Vec<Field>,
    /// Room for so many slots, a `STRIDE` each, and what each was last told.
    buffer: Option<(u64, gpu::Buffer, gpu::BindGroup)>,
    told: Vec<[[f32; 4]; 8]>,
}

fn module(device: &gpu::Device, source: String) -> gpu::ShaderModule {
    device.create_shader_module(gpu::ShaderModuleDescriptor {
        label: Some("theme texture"),
        source: gpu::ShaderSource::Wgsl(source.into()),
    })
}

fn pipeline(
    device: &gpu::Device,
    layout: &gpu::PipelineLayout,
    module: &gpu::ShaderModule,
    target: gpu::ColorTargetState,
) -> gpu::RenderPipeline {
    device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
        label: Some("theme texture"),
        layout: Some(layout),
        vertex: gpu::VertexState {
            module,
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
            module,
            entry_point: Some("fs"),
            compilation_options: Default::default(),
            targets: &[Some(target)],
        }),
        multiview_mask: None,
        cache: None,
    })
}

impl Gpu {
    fn new(device: &gpu::Device) -> Self {
        // Rune's own shaders come compiled: it asks to be told of an app that writes its own.
        gpu::register_wgsl_compiler();
        let entries = |entries: &[gpu::BindGroupLayoutEntry]| {
            device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
                label: Some("theme texture"),
                entries,
            })
        };
        let entry = |binding, visibility, ty| gpu::BindGroupLayoutEntry {
            binding,
            visibility,
            ty,
            count: None,
        };
        let uniforms = entries(&[entry(
            0,
            gpu::ShaderStages::VERTEX_FRAGMENT,
            gpu::BindingType::Buffer {
                ty: gpu::BufferBindingType::Uniform,
                has_dynamic_offset: true,
                min_binding_size: gpu::BufferSize::new(SIZE),
            },
        )]);
        let pictures = entries(&[
            entry(
                0,
                gpu::ShaderStages::FRAGMENT,
                gpu::BindingType::Texture {
                    sample_type: gpu::TextureSampleType::Float { filterable: true },
                    view_dimension: gpu::TextureViewDimension::D2,
                    multisampled: false,
                },
            ),
            entry(
                1,
                gpu::ShaderStages::FRAGMENT,
                gpu::BindingType::Sampler(gpu::SamplerBindingType::Filtering),
            ),
        ]);
        let layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some("theme texture"),
            bind_group_layouts: &[Some(&uniforms), Some(&pictures)],
            immediate_size: 0,
        });
        let shape = entries(&[entry(
            0,
            gpu::ShaderStages::FRAGMENT,
            gpu::BindingType::Buffer {
                ty: gpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
        )]);
        let shape_layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some("theme texture shapes"),
            bind_group_layouts: &[Some(&shape)],
            immediate_size: 0,
        });
        Self {
            module: module(device, format!("{CLIP_WGSL}\n{SHADER}")),
            layout,
            pipelines: Vec::new(),
            uniforms,
            pictures,
            sampler: device.create_sampler(&gpu::SamplerDescriptor {
                label: Some("theme texture"),
                mag_filter: gpu::FilterMode::Linear,
                min_filter: gpu::FilterMode::Linear,
                ..Default::default()
            }),
            field: pipeline(device, &shape_layout, &module(device, field_shader()), FIELD.into()),
            shape,
            shape_layout,
            own: Vec::new(),
            fields: Vec::new(),
            buffer: None,
            told: Vec::new(),
        }
    }

    fn reserve(&mut self, device: &gpu::Device, slots: u64) {
        if self.buffer.as_ref().is_some_and(|(room, ..)| *room >= slots) {
            return;
        }
        let room = slots.next_power_of_two().max(4);
        let buffer = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("theme texture"),
            size: room * STRIDE,
            usage: gpu::BufferUsages::UNIFORM | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("theme texture"),
            layout: &self.uniforms,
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
        self.told.clear();
    }

    /// The pass that draws `program`'s shapes, built the first time; none when the graphics card's compiler
    /// turns it down, as it may a valid one with more brackets than it can follow. Rune's device ends the
    /// window over that, and nobody's theme is worth one.
    fn own(&mut self, device: &gpu::Device, program: &Arc<Program>) -> Option<gpu::RenderPipeline> {
        if program.failed() {
            return None;
        }
        let entry = match self.own.iter().position(|(each, _)| Arc::ptr_eq(each, program)) {
            Some(at) => self.own.remove(at),
            None => {
                if self.own.len() == OWN {
                    self.own.remove(0);
                }
                let build = || {
                    let module = module(device, program.wgsl.clone());
                    pipeline(device, &self.shape_layout, &module, FIELD.into())
                };
                let Ok(built) = catch_unwind(AssertUnwindSafe(build)) else {
                    program.fails();
                    return None;
                };
                (program.clone(), built)
            }
        };
        let built = entry.1.clone();
        self.own.push(entry);
        Some(built)
    }

    /// The picture of `shape`, drawn into `encoder` if none is kept; by a theme's `own` shader if it has one.
    fn shapes(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        encoder: &mut gpu::CommandEncoder,
        shape: Shape,
        own: Option<(&Shader, gpu::RenderPipeline)>,
    ) -> usize {
        if let Some(at) = self.fields.iter().position(|field| field.shape == shape) {
            self.fields[at].seen = true;
            return at;
        }
        // While the shapes flow each frame's picture goes over the last one's.
        let spare = |field: &Field| {
            !field.seen && field.shape.kind == shape.kind && field.shape.texels == shape.texels
        };
        let at = self.fields.iter().position(spare).unwrap_or_else(|| {
            let [width, height] = shape.texels;
            let view = device
                .create_texture(&gpu::TextureDescriptor {
                    label: Some("theme texture"),
                    size: gpu::Extent3d { width, height, depth_or_array_layers: 1 },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: gpu::TextureDimension::D2,
                    format: FIELD,
                    usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
                .create_view(&gpu::TextureViewDescriptor::default());
            let group = device.create_bind_group(&gpu::BindGroupDescriptor {
                label: Some("theme texture"),
                layout: &self.pictures,
                entries: &[
                    gpu::BindGroupEntry {
                        binding: 0,
                        resource: gpu::BindingResource::TextureView(&view),
                    },
                    gpu::BindGroupEntry {
                        binding: 1,
                        resource: gpu::BindingResource::Sampler(&self.sampler),
                    },
                ],
            });
            self.fields.push(Field { shape, view, group, seen: true });
            self.fields.len() - 1
        });
        (self.fields[at].shape, self.fields[at].seen) = (shape, true);
        let mut words = vec![
            f32::from(shape.kind),
            f32::from_bits(shape.time),
            f32::from_bits(shape.focus),
            f32::from_bits(shape.aspect),
            shape.texels[0] as f32,
            shape.texels[1] as f32,
            0.,
            0.,
        ];
        let (knobs, pipe) =
            own.map_or_else(|| ([0.; KNOBS], self.field.clone()), |(shader, pipe)| (shader.knobs, pipe));
        words.extend(knobs);
        let buffer = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("theme texture shapes"),
            size: words.len() as u64 * 4,
            usage: gpu::BufferUsages::UNIFORM | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        queue.write_buffer(&buffer, 0, &words.iter().flat_map(|v: &f32| v.to_le_bytes()).collect::<Vec<u8>>());
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("theme texture shapes"),
            layout: &self.shape,
            entries: &[gpu::BindGroupEntry { binding: 0, resource: buffer.as_entire_binding() }],
        });
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some("theme texture shapes"),
            color_attachments: &[Some(gpu::RenderPassColorAttachment {
                view: &self.fields[at].view,
                depth_slice: None,
                resolve_target: None,
                ops: gpu::Operations {
                    load: gpu::LoadOp::Clear(gpu::Color::TRANSPARENT),
                    store: gpu::StoreOp::Store,
                },
            })],
            ..Default::default()
        });
        pass.set_pipeline(&pipe);
        pass.set_bind_group(0, &group, &[]);
        pass.draw(0..4, 0..1);
        at
    }

    /// The picture of a part's shapes, by its place in `fields`.
    fn look(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        encoder: &mut gpu::CommandEncoder,
        Part { look, size, scale, time }: Part,
    ) -> usize {
        let shader = shader::of(look.kind);
        let own = shader.as_ref().and_then(|shader| Some((shader, self.own(device, &shader.program)?)));
        // It cannot be drawn, or its place on the shelf was given to another since the part was laid out.
        let look = if look.kind >= shader::FIRST && own.is_none() { Look { kind: 1, ..look } } else { look };
        let shape = Shape::of(look, own.as_ref().map_or(0, |(shader, _)| shader.id), size, scale, time);
        self.shapes(device, queue, encoder, shape, own)
    }

    /// Draws `site`'s look there, over the shapes of `fields[field]`, told what it needs in `slot`.
    fn draw(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        pass: &mut gpu::RenderPass<'_>,
        site: &Site,
        slot: usize,
        field: usize,
    ) {
        let look = site.look;
        let pipe = self.pipelines.iter().position(|(format, _)| *format == site.format).unwrap_or_else(|| {
            let target = gpu::ColorTargetState {
                format: site.format,
                blend: Some(gpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                write_mask: gpu::ColorWrites::ALL,
            };
            let made = pipeline(device, &self.layout, &self.module, target);
            self.pipelines.push((site.format, made));
            self.pipelines.len() - 1
        });
        let Some((_, buffer, group)) = &self.buffer else { return };
        let stop = |i: usize, w: f32| {
            let [r, g, b] = look.stops[i].map(|c| f32::from(c) / 255.);
            [r, g, b, w]
        };
        let flag = |on: bool| if on { 1. } else { 0. };
        let words: [[f32; 4]; 8] = [
            site.rect,
            site.clip,
            site.fade,
            [site.origin[0], site.origin[1], site.size[0], site.size[1]],
            stop(0, look.grain),
            stop(1, look.strength),
            stop(2, flag(site.srgb_blend)),
            [f32::from(look.kind), flag(look.light), site.scale, 0.],
        ];
        // A write through the queue costs the frame a command buffer: a window that draws for something
        // else, under a texture at rest, makes none.
        let bits = |words: &[[f32; 4]; 8]| words.map(|word| word.map(f32::to_bits));
        let offset = slot as u64 * STRIDE;
        if self.told.get(slot).is_none_or(|told| bits(told) != bits(&words)) {
            let bytes: Vec<u8> = words.as_flattened().iter().flat_map(|v| v.to_le_bytes()).collect();
            queue.write_buffer(buffer, offset, &bytes);
            if self.told.len() <= slot {
                self.told.resize(slot + 1, [[f32::NAN; 4]; 8]);
            }
            self.told[slot] = words;
        }
        pass.set_pipeline(&self.pipelines[pipe].1);
        // The offset is under the buffer's room, a multiple of 256: it fits in a u32.
        pass.set_bind_group(0, group, &[offset as u32]);
        pass.set_bind_group(1, &self.fields[field].group, &[]);
        pass.draw(0..4, 0..1);
    }
}

/// Pictures of textures with no window (`theme_pictures.rs`), on a device of its own.
pub struct Studio {
    on: rune::render::Gpu,
    gpu: Gpu,
}

impl Studio {
    pub fn new() -> Self {
        let on = rune::render::Gpu::headless();
        let gpu = Gpu::new(&on.device);
        Self { on, gpu }
    }

    /// Has the graphics card build `source`, which says whether it can (`shader::problem`).
    pub fn build(&mut self, source: &str) {
        if let Some(shader) = shader::kind(source).and_then(shader::of) {
            self.gpu.own(&self.on.device, &shader.program);
        }
    }

    /// A look at rest, `w` by `h` points and as many pixels, as RGBA.
    pub fn picture(&mut self, look: Look, w: u32, h: u32) -> Vec<u8> {
        let rune::render::Gpu { device, queue, .. } = &self.on;
        let target = rune::render::Offscreen::with_format(device, w, h, OFFSCREEN_FORMAT_LINEAR);
        let mut encoder = device.create_command_encoder(&gpu::CommandEncoderDescriptor::default());
        let size = [w as f32, h as f32];
        for field in &mut self.gpu.fields {
            field.seen = false;
        }
        let field = self.gpu.look(device, queue, &mut encoder, Part { look, size, scale: 1., time: REST });
        self.gpu.reserve(device, 1);
        {
            let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
                label: Some("theme picture"),
                color_attachments: &[Some(gpu::RenderPassColorAttachment {
                    view: &target.view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: gpu::Operations {
                        load: gpu::LoadOp::Clear(gpu::Color::BLACK),
                        store: gpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            let whole = [0., 0., size[0], size[1]];
            let site = Site {
                look,
                rect: whole,
                clip: [-16., -16., size[0] + 16., size[1] + 16.],
                fade: [0.; 4],
                origin: [0.; 2],
                size,
                scale: 1.,
                format: OFFSCREEN_FORMAT_LINEAR,
                srgb_blend: false,
            };
            self.gpu.draw(device, queue, &mut pass, &site, 0, field);
        }
        target.copy(&mut encoder);
        queue.submit(Some(encoder.finish()));
        target.read(device)
    }
}

/// The textures one window draws.
#[derive(Default)]
pub struct Textures {
    gpu: Option<(DeviceKey, Gpu)>,
    /// Each slot of this frame: its place in the painter stream and its shapes' picture.
    slots: Vec<(u32, usize)>,
    flowing: bool,
}

pub fn marked(instance: &Instance) -> bool {
    instance.params[1] == KIND_EFFECT
        && instance.border[0] == (TEXTURE & 0xffff) as f32
        && instance.border[1] == (TEXTURE >> 16) as f32
}

impl Textures {
    /// Readies this frame's slots, before anything of it is drawn. False when it has none.
    pub fn prepare(&mut self, f: &mut Frame<'_, Tree>) -> bool {
        self.slots.clear();
        self.flowing = false;
        if !f.rt.instances.iter().any(marked) {
            // Another theme, or a closed overlay: its pictures go back.
            self.gpu = None;
            return false;
        }
        let key = f.device_key();
        if self.gpu.as_ref().is_none_or(|(on, _)| *on != key) {
            self.gpu = Some((key, Gpu::new(f.device)));
        }
        let Some((_, gpu)) = self.gpu.as_mut() else { return false };
        let began = f.rt.state.flow.flatten().filter(|_| !f.rt.reduced_motion);
        self.flowing = f.rt.state.flow.is_some() && !f.rt.reduced_motion;
        for field in &mut gpu.fields {
            field.seen = false;
        }
        for (index, instance) in f.rt.instances.iter().enumerate().filter(|(_, i)| marked(i)) {
            let look = Look::unpack(instance.uv);
            // Swatches hold still, so a row of them shares a picture and stays easy to compare.
            let small = instance.rect[2].max(instance.rect[3]) <= SMALL * instance.params[3];
            let time = time(began.filter(|_| !small), f.rt.clock);
            let at = gpu.look(
                f.device,
                f.queue,
                f.encoder,
                Part { look, size: [instance.rect[2], instance.rect[3]], scale: instance.params[3], time },
            );
            self.slots.push((index as u32, at));
        }
        // Kept pictures only move down past ones that go, and every slot's is kept.
        let mut place = Vec::with_capacity(gpu.fields.len());
        let mut kept = 0;
        for field in &gpu.fields {
            place.push(kept);
            kept += usize::from(field.seen);
        }
        gpu.fields.retain(|field| field.seen);
        for (_, at) in &mut self.slots {
            *at = place[*at];
        }
        gpu.reserve(f.device, self.slots.len() as u64);
        true
    }

    /// Whether the next frame would differ with nothing else changed.
    pub fn flowing(&self) -> bool {
        self.flowing
    }

    /// Draws the texture of `site`, if it is a slot of one.
    pub fn draw(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        pass: &mut gpu::RenderPass<'_>,
        site: &EffectSite<'_>,
    ) {
        let Some(slot) = self.slots.iter().position(|(index, _)| *index == site.index) else {
            return;
        };
        let Some((_, gpu)) = self.gpu.as_mut() else { return };
        let place = Site {
            look: Look::unpack(site.data),
            rect: site.instance.rect,
            clip: site.instance.clip,
            fade: site.instance.fade.map(f32::from_bits),
            origin: site.origin,
            size: site.size.map(|side| side as f32),
            scale: site.scale,
            format: site.format,
            srgb_blend: site.srgb_blend,
        };
        gpu.draw(device, queue, pass, &place, slot, self.slots[slot].1);
    }
}

/// What a part's shapes are drawn for: its look, its size in device pixels, `scale` of them to a point, and
/// the shader's clock.
struct Part {
    look: Look,
    size: [f32; 2],
    scale: f32,
    time: f32,
}

/// What a texture's slot is drawn on and where, as Rune says of one (`EffectSite`) and `picture` does.
struct Site {
    look: Look,
    rect: [f32; 4],
    clip: [f32; 4],
    fade: [f32; 4],
    origin: [f32; 2],
    size: [f32; 2],
    scale: f32,
    format: gpu::TextureFormat,
    srgb_blend: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Patch, view};
    use rune::{Env, Runtime};

    fn part(texture: Option<&str>, fill: &str) -> Item {
        let mut attrs = serde_json::json!({
            "class": "app", "fill": fill, "end": "#120a24", "scheme": "dark", "grain": "0.275",
        });
        if let Some(texture) = texture {
            attrs["texture"] = texture.into();
        }
        serde_json::from_value(serde_json::json!({"id":1,"tag":"div","children":[],"attrs":attrs})).unwrap()
    }

    fn window(app: Item) -> Runtime<Tree> {
        let root = serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]});
        let mut tree = Tree::default();
        tree.apply(Patch { put: vec![serde_json::from_value(root).unwrap(), app], drop: vec![] });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.poll = Some(crate::motion::poll);
        rt
    }

    /// Steps the clock as the window does, sleeping until each wake, and counts the frames.
    fn frames_until(rt: &mut Runtime<Tree>, until: f64) -> u32 {
        let mut frames = 0;
        while rt.clock < until {
            let Some(wake) = rt.wake_deadline().filter(|wake| *wake < until) else { break };
            rt.frame((wake - rt.clock).max(1. / 120.));
            frames += 1;
        }
        frames
    }

    #[test]
    fn the_shaders_are_valid_wgsl() {
        for source in [format!("{CLIP_WGSL}\n{SHADER}"), field_shader()] {
            let module = naga::front::wgsl::parse_str(&source).expect("the texture's WGSL parses");
            naga::valid::Validator::new(
                naga::valid::ValidationFlags::all(),
                naga::valid::Capabilities::empty(),
            )
            .validate(&module)
            .expect("the texture's WGSL validates");
        }
    }

    #[test]
    fn a_look_survives_its_slot() {
        let look = part(Some("aurora"), "#8e1f4e").texture().unwrap();
        let back = Look::unpack(look.pack());
        assert!((back.grain - 0.5).abs() < 0.01 && back.strength == 1.);
        assert!(back == Look { grain: back.grain, ..look });
        assert!(part(None, "#8e1f4e").texture().is_none());
        assert!(part(Some("a texture of a later Bark"), "#8e1f4e").texture().is_none());
    }

    #[test]
    fn a_texture_flows_as_it_comes_on_and_then_lets_the_window_sleep() {
        let mut rt = window(part(Some("mesh"), "#8e1f4e"));
        rt.frame(1. / 120.);
        assert!(frames_until(&mut rt, 1.) > 30, "it flows at first");
        frames_until(&mut rt, FLOW + 2.);
        assert_eq!(rt.wake_deadline(), None, "a window left open redraws for ever");
        // Grain is not another theme; other colours are.
        let mut grained = part(Some("mesh"), "#8e1f4e");
        grained.attrs.insert("grain".into(), "0.1".into());
        for (item, flows) in [(grained, false), (part(Some("mesh"), "#0a5140"), true)] {
            rt.update(|tree, _| tree.receive(Patch { put: vec![item], drop: vec![] }));
            assert_eq!(rt.state.flow.is_some(), flows);
        }
    }

    #[test]
    fn a_texture_holds_still_for_reduced_motion() {
        let mut rt = window(part(Some("silk"), "#8e1f4e"));
        rt.set_system_reduced_motion(true);
        for _ in 0..8 {
            rt.frame(1. / 120.);
        }
        assert!(!rt.frame(1. / 120.));
        assert_eq!(rt.wake_deadline(), None);
    }

    #[test]
    fn the_shapes_ease_to_where_they_rest() {
        assert_eq!(time(None, 9.), REST);
        assert_eq!(time(Some(1.), 1. + FLOW), REST);
        let [early, late] = [0.2, 2.].map(|at| time(Some(0.), at));
        assert!(early < late && late < REST);
    }
}
