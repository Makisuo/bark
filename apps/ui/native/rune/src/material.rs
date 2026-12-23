//! Put earlier paint *behind* an AppKit material. A transparent panel in a single
//! canvas otherwise shows earlier Rune content above the native view. Split only at
//! complete painter scopes, so a fading subtree keeps its clip and group opacity.
//! The last range (including the topmost controls) stays on Rune's own drawable.
use crate::Tree;
use rune::compose::Frame;
use rune::gpu;
use rune::render::{EffectHook, EffectPhase, KIND_LAYER, KIND_LAYER_END};
use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::Arc;

unsafe extern "C" {
    fn bark_underlay(
        surface: i32,
        key: u64,
        device: *const c_void,
        width: u32,
        height: u32,
        srgb: bool,
    ) -> *mut c_void;
    fn bark_underlay_fence(surface: i32, device: *const c_void, value: *mut u64) -> *const c_void;
}

// Each panel's mark covers its descendants. Layer records may themselves be
// unmarked. Always include the enclosing layer's opening record in its range.
pub(crate) fn boundaries(rt: &rune::Runtime<Tree>) -> Vec<(u32, u64)> {
    let panels = rt.state.glass.borrow();
    let mut result = Vec::new();
    if panels.is_empty() || !rt.state.glass_enabled {
        return result;
    }
    let mut depth = 0usize;
    let mut start = 0;
    for (index, (instance, &mark)) in rt.instances.iter().zip(&rt.marks).enumerate() {
        if depth == 0 {
            start = index as u32;
        }
        if instance.params[1] == KIND_LAYER {
            depth += 1;
        } else if instance.params[1] == KIND_LAYER_END {
            depth = depth.saturating_sub(1);
        }
        if mark == 0 || result.iter().any(|&(_, key)| key == u64::from(mark)) {
            continue;
        }
        let Some(panel) = panels.iter().find(|p| p.id == u64::from(mark)) else {
            continue;
        };
        if panel.pose(rt).is_some() {
            result.push((start, panel.id));
        }
    }
    result
}

// The AppKit owner retains the drawable until Rune submits this frame. Import
// its color attachment directly onto Rune's Metal device, with no pixel copy.
fn underlay(f: &Frame<'_, Tree>, key: u64) -> Option<gpu::TextureView> {
    let (width, height) = f.size;
    if !matches!(
        f.format,
        gpu::TextureFormat::Bgra8Unorm | gpu::TextureFormat::Bgra8UnormSrgb
    ) {
        return None;
    }
    let size = gpu::Extent3d {
        width,
        height,
        depth_or_array_layers: 1,
    };
    let device = std::ptr::from_ref(gpu::metal::raw_device(f.device)?).cast();
    // SAFETY: AppKit only borrows the live device for this call and returns a +1
    // MTLTexture from that device, with exactly the requested BGRA format and size.
    let raw = unsafe {
        let ptr = bark_underlay(f.rt.state.surface, key, device, width, height, f.format.is_srgb());
        gpu::metal::Obj::from_retained(ptr.cast())?
    };
    let desc = gpu::TextureDescriptor {
        label: Some("Rune material underlay"),
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: f.format,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
    };
    // The texture holds itself: a render attachment for this frame alone, cleared by
    // draw_target_range_with below. AppKit keeps its drawable until it presents it.
    let texture = gpu::metal::texture_from_raw(raw, &desc, Arc::new(()));
    Some(texture.create_view(&Default::default()))
}

pub(crate) fn draw(f: &mut Frame<'_, Tree>, clear: [f32; 4], hook: &mut EffectHook<'_>) {
    let mut start = 0;
    let [r, g, b, a] = clear.map(f64::from);
    let mut color = gpu::Color { r, g, b, a };
    f.ui.encode_layers_with(f.encoder, hook);
    let mut effect = |phase: EffectPhase<'_, '_>, site: &rune::render::EffectSite<'_>| {
        if let EffectPhase::Draw(pass) = phase {
            hook(pass, site);
        }
    };
    for (end, key) in boundaries(f.rt) {
        if end <= start {
            continue;
        }
        let Some(view) = underlay(f, key) else {
            continue;
        };
        f.ui.draw_target_range_with(
            f.encoder,
            &view,
            f.format,
            gpu::LoadOp::Clear(color),
            start..end,
            &mut effect,
        );
        start = end;
        color = gpu::Color::TRANSPARENT;
    }
    f.ui.draw_target_range_with(
        f.encoder,
        f.target,
        f.format,
        gpu::LoadOp::Clear(color),
        start..f.rt.instances.len() as u32,
        &mut effect,
    );
    if start != 0 {
        fence(f);
    }
}

// AppKit presents the underlays itself, which it may do only once Metal knows of the passes drawn
// into them. Rune waits for that when its own layer presents in a transaction. For any other frame, as
// each of the main window's, AppKit hands an event for this frame's work to signal, and gives up on it if
// the GPU has gone.
fn fence(f: &mut Frame<'_, Tree>) {
    let Some(device) = gpu::metal::raw_device(f.device) else {
        return;
    };
    let mut value = 0;
    // SAFETY: AppKit borrows the live device and returns null or an MTLSharedEvent it keeps for as
    // long as the surface, which outlives this call. The encoder retains it until its work is done.
    unsafe {
        let event = bark_underlay_fence(f.rt.state.surface, std::ptr::from_ref(device).cast(), &raw mut value);
        if let Some(event) = NonNull::new(event.cast_mut()) {
            gpu::metal::signal_event_on_finish(f.encoder, event.cast().as_ref(), value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surface::{Adopted, Op};
    use rune::{Env, Runtime};
    use serde_json::json;
    use std::sync::{Mutex, PoisonError};

    unsafe extern "C" {
        /// The number of the latest frame with panels, once the GPU is done with it, or 0.
        fn bark_fence_check() -> u64;
    }

    /// The window has one glass, which AppKit's thread alone draws with: the tests that do take turns.
    static GLASS: Mutex<()> = Mutex::new(());

    /// The main window's tree, which has the glass that is not shown in a transaction, with a panel over paint.
    fn panelled() -> Tree {
        let mut tree = Tree { glass_enabled: true, ..Tree::default() };
        let paint = |id: u64, left: u64| {
            json!({"id": id, "tag": "div", "attrs": {"absolute": "1", "left": left.to_string(), "width": "80",
                "height": "40", "fill": "#00ff00"}, "children": []})
        };
        let patch = json!({"put": [
            {"id": 0, "tag": "root", "attrs": {}, "children": [1, 2]},
            paint(1, 0), {"id": 2, "tag": "div", "attrs": {"material": "glass", "materialVariant": "regular",
                "width": "100", "height": "60", "radius": "12", "absolute": "1", "left": "15", "top": "25"}, "children": [3]},
            paint(3, 10)
        ], "drop": []});
        tree.apply(serde_json::from_value(patch).unwrap());
        tree
    }

    #[test]
    fn glass_splits_at_whole_fading_scopes_and_clips_their_contents() {
        let mut rt = Runtime::new(
            Tree {
                surface: 1,
                glass_enabled: true,
                ..Tree::default()
            },
            crate::view,
            (360., 300.),
            Env::new(false, 1.),
        );
        rt.track_marks = true;
        let patch = |variant: &str| {
            let panel = |id: u64| {
                json!({"id":id,"tag":"div","attrs":{
                "material":"glass","materialVariant":variant,"materialFallback":"#ff0000",
                "width":"100","height":"60","radius":"12","opacity":"0.5",
                "absolute":"1","left":(id*15).to_string(),"top":"25"
            },"children":[id+1]})
            };
            let paint = |id| {
                json!({"id":id,"tag":"div","attrs":{
                "absolute":"1","width":"300","height":"200","fill":"#00ff00"
            },"children":[]})
            };
            serde_json::from_value(json!({"put":[
                {"id":0,"tag":"root","attrs":{},"children":[1,2,4]},
                paint(1),panel(2),paint(3),panel(4),paint(5)
            ],"drop":[]}))
            .unwrap()
        };
        rt.update(|tree, _| tree.apply(patch("regular")));
        rt.frame(0.);
        let cuts = boundaries(&rt);
        assert_eq!(cuts.iter().map(|&(_, key)| key).collect::<Vec<_>>(), [2, 4]);
        assert!(cuts[0].0 > 0 && cuts[0].0 < cuts[1].0);
        for (start, key) in cuts {
            let before = &rt.instances[..start as usize];
            let count = |kind| before.iter().filter(|i| i.params[1] == kind).count();
            assert_eq!(count(KIND_LAYER), count(KIND_LAYER_END));
            // The group clip is on the layer composite. Its child deliberately
            // extends beyond the panel and must still be inside the scope.
            let layer = &rt.instances[start as usize];
            let ([x, y, w, h], alpha) = rt.presented(&key.to_string()).unwrap();
            assert_eq!(layer.params[1], KIND_LAYER);
            assert_eq!(layer.clip, [x, y, x + w, y + h]);
            assert_ne!(layer.fade[3], 0, "missing rounded clip");
            assert_eq!((layer.fill[3], alpha), (0.5, 0.5));
            let child = &rt.instances[start as usize + 1];
            assert_eq!((child.fill[1] * 255.).round(), 255.);
            assert!(child.rect[2] > w && child.rect[3] > h);
            assert_eq!(rt.instances[start as usize + 2].params[1], KIND_LAYER_END);
        }
        // Unsupported variants use the declared fallback even on a glass-capable Mac.
        rt.update(|tree, tx| {
            tree.apply(patch("unsupported"));
            tx.instant();
        });
        rt.frame(0.01);
        assert!(boundaries(&rt).is_empty());
        assert_eq!(
            rt.instances
                .iter()
                .filter(|i| i.fill[0] > 0. && i.fill[1] == 0.)
                .count(),
            2
        );
    }

    /// AppKit shows the panels' underlays once the GPU is done with their frame, which the frame itself signals.
    #[test]
    fn a_frame_with_panels_says_when_it_is_drawn() {
        let _turn = GLASS.lock().unwrap_or_else(PoisonError::into_inner);
        let mut host = crate::lost_gpu::host(panelled(), false);
        host.runtime_mut().track_marks = true;
        for _ in 0..3 {
            host.runtime_mut().invalidate();
            assert!(host.frame().drew);
            // SAFETY: reads what the frame above left, and waits for the GPU until it is done.
            assert_ne!(unsafe { bark_fence_check() }, 0, "nobody is told that the panels are drawn");
        }
    }

    /// A late frame's panels show what was there before it. The frame asked for once it is done has nothing new
    /// to draw, and is drawn all the same, panels and all.
    #[test]
    fn a_frame_asked_for_again_draws_the_panels_of_a_surface_at_rest() {
        let _turn = GLASS.lock().unwrap_or_else(PoisonError::into_inner);
        let mut host = crate::lost_gpu::host(panelled(), false);
        host.runtime_mut().track_marks = true;
        // AppKit counts the frames of the main window's glass, which is what the tree says it is of.
        let surface = Adopted::new(9001, host);
        let rested = (0..500).any(|_| surface.drive(Op::Frame) == -1.);
        assert!(rested, "the surface never rests");
        // SAFETY: reads what the latest frame left, and waits for the GPU until it is done.
        let drawn = || unsafe { bark_fence_check() };
        let last = drawn();
        assert_ne!(last, 0, "nothing was drawn");
        surface.drive(Op::Frame);
        assert_eq!(drawn(), last + 1, "the panels stay as they were before the late frame");
    }
}
