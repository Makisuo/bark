//! Browser entry point for the desktop Rune tree. The Effect host supplies the
//! same patches, and receives the same input lines, without a subprocess.
#![cfg(target_arch = "wasm32")]
mod a11y;
mod backdrop;
mod cards;
mod contract;
mod drag;
mod dress;
mod fields;
mod foot;
mod images;
mod input;
mod intro;
mod layout;
mod metal;
mod motion;
mod orb;
mod paint;
mod pseudo;
mod rate;
mod reveal;
mod rows;
mod select;
mod settings_player;
mod shader;
mod shell;
mod texture;
mod tree;
mod widget;
mod wire;

use backdrop::{Gradients, TILE};
use input::{sideways, utf16_end, utf16_start};
use layout::{DrawEnv, Glyph};
use rune::{App, AppSpec, ImageCache, Live};
use rustc_hash::FxHashMap as HashMap;
use std::cell::RefCell;
use tree::Tree;
use wasm_bindgen::prelude::*;
use wire::{Item, Patch, parse_words};

type Rect = Live<[f32; 4]>;
type Id = u64;
static EPOCH: std::sync::OnceLock<rune::time::Instant> = std::sync::OnceLock::new();
include!(concat!(env!("OUT_DIR"), "/glyphs.rs"));

thread_local! {
    static OUTPUT: RefCell<Option<js_sys::Function>> = const { RefCell::new(None) };
}

fn write_line(line: &str) {
    OUTPUT.with_borrow(|out| {
        if let Some(send) = out {
            let _ = send.call1(&JsValue::NULL, &JsValue::from_str(line));
        }
    })
}

#[wasm_bindgen]
pub struct Browser {
    handle: rune::AppHandle<Tree>,
    gradients: Gradients,
}

#[wasm_bindgen]
impl Browser {
    /// `orbs`: the page plays the agents' orbs, from the `orb` lines (`orb.rs`).
    #[wasm_bindgen(constructor)]
    pub fn new(canvas: &str, height: f32, orbs: bool, output: js_sys::Function) -> Result<Browser, JsValue> {
        rune::text::set_pretty_wrap(true);
        let mut spec = AppSpec::new("Bark", (1120., height), Tree::default, layout::view);
        spec.families = layout::FAMILIES;
        spec.on_key = Some(input::unhandled_key);
        spec.setup = Some(|tree, wake| {
            tree.images = Some(ImageCache::new(wake));
            tree.grain = Some(backdrop::grain());
        });
        spec.poll = Some(motion::poll);
        let app = App::new(spec)
            .canvas_id(canvas)
            .font_smoothing(layout::SMOOTHING)
            .compositor(metal::Metal::default())
            .on_ready(|_| write_line("ready"));
        let handle = app.handle();
        OUTPUT.set(Some(output));
        app.try_run()?;
        handle.update(move |tree, _| tree.plays_orbs = orbs);
        Ok(Self {
            handle,
            gradients: Gradients::default(),
        })
    }

    pub fn patch(&mut self, json: &str) -> Result<(), JsValue> {
        let patch = self
            .gradients
            .decode(json)
            .map_err(|error| error.to_string())?;
        self.handle.update(move |tree, tx| {
            tree.receive(patch);
            tree.follow_focus(tx);
        });
        Ok(())
    }

    // The browser's display clock drives the same two positions as the desktop host.
    pub fn sidebar(&self, docked: Option<f32>, floating: Option<f32>) {
        self.handle.update(move |tree, tx| {
            tx.instant();
            tree.sidebar_left = docked;
            tree.floating_left = floating;
        });
    }

    pub fn control(&self, action: String, data: String) {
        self.handle
            .update(move |tree, tx| tree.control(tx, &action, &data));
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        OUTPUT.set(None);
        self.handle.quit();
    }
}
