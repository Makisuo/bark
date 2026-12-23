//! What the shell asks of a theme before anyone wears it (`Desktop.texture`): whether its shader is let in
//! (`shader.rs`), and a picture of the window in it, for an agent to look at. Both are done on a thread
//! and a GPU device of their own, so a slow shader holds up no frame of the window's.
use super::shader;
use super::texture::Studio;
use super::{Item, backdrop, write_line};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{RgbaImage, imageops};
use serde_json::{Value, json};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{OnceLock, mpsc};

/// The window a picture is of, in points, one pixel to each: the sidebar, and the page inset by `EDGE`.
const WINDOW: (u32, u32) = (960, 600);
const SIDEBAR: f32 = 250.;
const EDGE: f32 = 8.;

/// Lays a rounded box of `color` over the picture, `alpha` strong.
fn lay(picture: &mut RgbaImage, [x, y, w, h]: [f32; 4], radius: f32, color: [u8; 3], alpha: f32) {
    for (px, py, pixel) in picture.enumerate_pixels_mut() {
        let (cx, cy) = (px as f32 + 0.5, py as f32 + 0.5);
        let [dx, dy] = [(cx - x - w / 2., w), (cy - y - h / 2., h)].map(|(d, side)| (d.abs() - side / 2. + radius).max(0.));
        let covered = (radius - dx.hypot(dy) + 0.5).clamp(0., 1.) * alpha;
        for (channel, over) in pixel.0.iter_mut().zip(color) {
            *channel = (f32::from(*channel) + (f32::from(over) - f32::from(*channel)) * covered).round() as u8;
        }
    }
}

/// A sidebar's rows and the page, in the scheme's ink and paper: where a theme shows, and what is read on it.
fn furnish(picture: &mut RgbaImage, light: bool) {
    let (ink, paper) = if light { ([0; 3], [255; 3]) } else { ([255; 3], [28, 28, 30]) };
    let (w, h) = (picture.width() as f32, picture.height() as f32);
    lay(picture, [SIDEBAR, EDGE, w - SIDEBAR - EDGE, h - 2. * EDGE], 10., paper, 1.);
    lay(picture, [EDGE, 48., SIDEBAR - 2. * EDGE, 34.], 10., ink, 0.07);
    for row in 0..5 {
        let y = 128. + 38. * row as f32;
        if row == 1 {
            lay(picture, [EDGE, y - 11., SIDEBAR - 2. * EDGE, 36.], 10., [255; 3], if light { 0.8 } else { 0.14 });
        }
        lay(picture, [20., y, 14., 14.], 4., ink, 0.5);
        lay(picture, [44., y + 3., [120., 150., 96., 134., 110.][row], 8.], 4., ink, 0.75);
    }
}

/// `look` is the attributes `backdropPaint` (`Styles.ts`) gives the window.
fn picture(studio: &mut Option<Studio>, look: &Value) -> Option<Vec<u8>> {
    let mut attrs = look.clone();
    attrs.as_object_mut()?.insert("class".into(), "app".into());
    let item: Item =
        serde_json::from_value(json!({"id": 1, "tag": "div", "children": [], "attrs": attrs})).ok()?;
    let (w, h) = WINDOW;
    let mut picture = match item.texture() {
        Some(look) => RgbaImage::from_raw(w, h, studio.get_or_insert_with(Studio::new).picture(look, w, h))?,
        None => {
            let (pw, ph, bytes) = backdrop::plain(&item)?;
            imageops::resize(&RgbaImage::from_raw(pw, ph, bytes)?, w, h, imageops::FilterType::Triangle)
        }
    };
    furnish(&mut picture, item.attrs.get("scheme").is_some_and(|scheme| scheme == "light"));
    let mut png = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(png.into_inner())
}

fn answer(studio: &mut Option<Studio>, cmd: &Value) -> Value {
    let problem = cmd["shader"].as_str().and_then(|source| {
        shader::problem(source).or_else(|| {
            studio.get_or_insert_with(Studio::new).build(source);
            shader::problem(source)
        })
    });
    let png = (problem.is_none() && cmd["look"].is_object()).then(|| picture(studio, &cmd["look"])).flatten();
    json!({"problem": problem, "png": png.map(|png| STANDARD.encode(png))})
}

/// Whether a line is a request for here. Every other goes on to the desktop's own code.
pub fn parse(line: &str) -> Option<Value> {
    // The rest are not read twice for this.
    if !line.contains("\"op\":\"texture\"") {
        return None;
    }
    serde_json::from_str::<Value>(line).ok().filter(|cmd| cmd["op"] == "texture")
}

pub fn handle(cmd: Value) {
    static QUEUE: OnceLock<mpsc::Sender<Value>> = OnceLock::new();
    let queue = QUEUE.get_or_init(|| {
        let (send, asked) = mpsc::channel::<Value>();
        std::thread::spawn(move || {
            let mut studio = None;
            for cmd in asked {
                // A device that failed is not used again.
                let value = catch_unwind(AssertUnwindSafe(|| answer(&mut studio, &cmd))).unwrap_or_else(|_| {
                    studio = None;
                    json!({"problem": {"line": null, "message": "the graphics card could not draw it"}, "png": null})
                });
                write_line(&json!({"_tag": "Result", "id": cmd["serial"], "value": value}).to_string());
            }
        });
        send
    });
    // The thread lasts as long as the process.
    let _ = queue.send(cmd);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn look(extra: Value) -> Value {
        let mut look = json!({"fill": "#ff8a5c", "middle": "#c04b8f", "end": "#3b2a8c", "scheme": "dark", "grain": "0"});
        look.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        look
    }

    fn drawn(value: &Value) -> RgbaImage {
        let png = STANDARD.decode(value["png"].as_str().expect("a picture")).unwrap();
        image::load_from_memory(&png).unwrap().into_rgba8()
    }

    #[test]
    fn pictures_a_theme_in_its_own_shader() {
        let ramp = "fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f { return vec2f(step(.5, p.y), 0.); }";
        let answer = answer(&mut None, &json!({"shader": ramp, "look": look(json!({"texture": "custom", "shader": ramp}))}));
        assert_eq!(answer["problem"], Value::Null);
        let picture = drawn(&answer);
        assert_eq!(picture.dimensions(), WINDOW);
        // Its first colour over its last, between the sidebar's rows, and a page beside them.
        assert_eq!(picture.get_pixel(240, 20).0, [0xff, 0x8a, 0x5c, 255]);
        assert_eq!(picture.get_pixel(240, 580).0, [0x3b, 0x2a, 0x8c, 255]);
        assert_eq!(picture.get_pixel(600, 300).0, [28, 28, 30, 255]);
    }

    #[test]
    fn a_plain_theme_and_every_texture_have_a_picture() {
        let mut studio = None;
        let mut seen = std::collections::HashSet::new();
        for texture in [json!({}), json!({"texture": "mesh"}), json!({"texture": "silk"}), json!({"texture": "aurora"}),
            json!({"texture": "halo"}), json!({"texture": "dither"})] {
            seen.insert(drawn(&answer(&mut studio, &json!({"look": look(texture)}))).into_raw());
        }
        assert_eq!(seen.len(), 6);
    }

    #[test]
    fn a_shader_with_a_mistake_has_its_line_and_no_picture() {
        let shader = "fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {\n return oops;\n}";
        let answer = answer(&mut None, &json!({"shader": shader, "look": look(json!({"texture": "custom", "shader": shader}))}));
        assert_eq!((&answer["problem"]["line"], &answer["png"]), (&json!(2), &Value::Null));
    }

    #[test]
    fn numbers_that_are_none_draw_no_colour_but_the_themes() {
        let wild = "fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f { let z = p.x - p.x; return vec2f(z / z, 1e30 * p.y); }";
        let picture = drawn(&answer(&mut None, &json!({"look": look(json!({"texture": "custom", "shader": wild}))})));
        // At its lightest, `paint` lifts a dark theme's colour by a twentieth.
        let [r, g, b, _] = picture.get_pixel(240, 580).0;
        assert!((0x3b..=0xff).contains(&r) && (0x2a..=0x8a + 10).contains(&g) && (0x5c..=0x8c + 10).contains(&b), "{r} {g} {b}");
    }

    #[test]
    fn an_index_past_the_end_reads_the_last_value() {
        let past = "fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
            var a = array<f32, 4>(1., 1., 1., 0.);
            let i = i32(p.x * 90.) - 9;
            a[i + 900] = 0.;
            return vec2f(a[i + 90], a[i - 900]);
        }";
        let picture = drawn(&answer(&mut None, &json!({"shader": past, "look": look(json!({"texture": "custom", "shader": past}))})));
        for x in [2, 60, 120, 240] {
            assert_eq!(picture.get_pixel(x, 580).0, [0xff, 0x8a, 0x5c, 255], "{x}");
        }
    }

    #[test]
    fn an_array_is_as_long_on_the_graphics_card_as_it_was_when_checked() {
        let mut wrong = Vec::new();
        for past in [
            // Four long, or one where the sum is rounded as the graphics card rounds it.
            "struct S { a: array<f32, (i32(16777217.) - 16777216) * 3 + 1>, b: f32 }
            fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f { var s: S; s.a[1] = 1.; return vec2f(s.b, 0.); }",
            // The `a` a new one is made of is the one before it.
            "fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
                var a = vec4f(3., 4., 5., 6.);
                { var a: vec2f = vec2f(a.w, a.z); return vec2f(abs(a.x - 6.), 0.); }
            }",
        ] {
            let picture = drawn(&answer(&mut None, &json!({"look": look(json!({"texture": "custom", "shader": past}))})));
            wrong.extend((picture.get_pixel(240, 580).0 != [0xff, 0x8a, 0x5c, 255]).then_some(past));
        }
        assert_eq!(wrong, [""; 0]);
    }

    #[test]
    fn every_starter_is_drawn_and_no_two_alike() {
        let protocol = include_str!("../../../../../packages/protocol/src/shader.ts");
        let starters: Vec<_> = protocol.split("shader: `").skip(1).map(|rest| rest.split('`').next().unwrap()).collect();
        let mut studio = None;
        let mut seen = std::collections::HashSet::new();
        for starter in &starters {
            let answer = answer(&mut studio, &json!({"shader": starter, "look": look(json!({"texture": "custom", "shader": starter}))}));
            assert_eq!(answer["problem"], Value::Null, "{starter}");
            seen.insert(drawn(&answer).into_raw());
        }
        assert_eq!(seen.len(), starters.len());
    }

    /// What `docs/themes.md` and `SHADER_GUIDE` say of how deep a shader may nest.
    #[test]
    fn a_shader_may_nest_as_deep_as_it_is_told() {
        let chain = |links: usize| {
            let links: String = (0..links).map(|n| format!("else if p.x > {n}. {{ a = {n}.; }}\n")).collect();
            format!("fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {{ var a = 0.;\nif t > 1. {{ a = 1.; }}\n{links} return vec2f(a, p.y); }}")
        };
        let sum = |terms: usize| format!("fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {{ return vec2f(t{}, p.y); }}", "+t".repeat(terms - 1));
        let mut studio = None;
        for (shader, fine) in [(chain(30), true), (chain(45), false), (sum(100), true), (sum(130), false)] {
            let look = look(json!({"texture": "custom", "shader": shader}));
            let answer = answer(&mut studio, &json!({"shader": shader, "look": look}));
            assert_eq!(answer["problem"] == Value::Null, fine, "{shader}: {}", answer["problem"]);
        }
    }

    #[test]
    fn a_shader_the_graphics_card_cannot_build_is_a_problem_and_draws_as_mesh() {
        // Valid, and with more brackets in one another than Metal's compiler follows.
        let shade = |lines: String| format!("fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {{\n{lines}\n}}");
        let mut studio = None;
        let mesh = answer(&mut studio, &json!({"look": look(json!({"texture": "mesh"}))}));
        for deep in [
            // As deep as naga follows, and deeper.
            format!("return vec2f(t{}, p.y);", "+t".repeat(140)),
            format!("return vec2f(t{}, p.y);", "+t".repeat(390)),
            format!("return vec2f(f32({}i32(t)), p.y);", "~".repeat(390)),
            format!("let a = t > 1.; if a {{}} {} return p;", "else if a{}".repeat(530)),
        ] {
            let source = shade(deep);
            let custom = look(json!({"texture": "custom", "shader": source}));
            let first = answer(&mut studio, &json!({"shader": source, "look": custom}));
            assert!(first["problem"]["message"].as_str().is_some_and(|why| why.contains("cannot build")), "{first}");
            assert_eq!(first["png"], Value::Null);
            // One a theme was saved with, on a card that could.
            assert_eq!(answer(&mut studio, &json!({"look": custom}))["png"], mesh["png"]);
        }
    }

    #[test]
    fn only_its_own_requests_are_taken() {
        assert!(parse(r#"{"op":"texture","id":0,"serial":4}"#).is_some());
        assert!(parse(r#"{"op":"clipboard","value":"\"op\":\"texture\""}"#).is_none());
        assert!(parse(r#"{"op":"show"}"#).is_none());
    }
}
