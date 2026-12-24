//! The pictures an `img` shows: a site's icon, a file's thumbnail, a page's last look, artwork.
//!
//! A picture reaches the renderer as a `data:` URL, in `imageData` when the host fetched it
//! for the part or in `src` itself. Nothing else is ever read: no file and no address named by
//! what a document shows. `prepare` reads it on the pipe reader's thread, so the window's own
//! thread only hands the result to Rune's image cache, which decodes on its workers, shares
//! one decoding among every part that shows the same picture, and lets it go with the last.
//!
//! An icon is small where it is shown and can be anything where it comes from. One larger
//! than its part is resampled to the part's size here, so it is sharp there and costs a
//! tile's memory, not a poster's. One that moves is stilled on its first frame, as in a
//! browser's tab strip: a row of spinning icons would redraw the sidebar for ever.
use super::contract::cls;
use super::paint::Corner;
use super::{HashMap, Id, Item};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{ImageFormat, RgbaImage};
use rune::{El, Image, ImageCache, SurfaceFit, col};
use std::collections::VecDeque;
use std::io::Cursor;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

include!(concat!(env!("OUT_DIR"), "/pictures.rs"));

/// The longest `data:` URL read, and the longest drawing: a vector costs its rasteriser far
/// more than its length.
const LIMIT: usize = 16 << 20;
const VECTOR_LIMIT: usize = 1 << 20;
/// The largest picture decoded here, each way, and the most memory its decoder may take.
const MAX_SIDE: u32 = 8192;
const MAX_DECODE: u64 = 192 << 20;
/// A picture with no size of its own to fit is still no larger than this each way.
const MAX_SHOWN: f32 = 4096.;
/// The densest screen a Mac has: device pixels for each point.
const DENSITY: f32 = 2.;

/// A picture as `prepare` leaves it for the window.
#[derive(Clone)]
pub(super) enum Source {
    /// A still picture in its own encoding, which Rune decodes on its workers.
    Encoded(Arc<[u8]>),
    /// A drawing, rasterised at the size it is shown.
    Vector(Arc<[u8]>),
    /// Pixels: straight RGBA, rows top first.
    Raw(u32, u32, Arc<[u8]>),
}

impl Source {
    fn len(&self) -> usize {
        match self {
            Source::Encoded(bytes) | Source::Vector(bytes) | Source::Raw(_, _, bytes) => {
                bytes.len()
            }
        }
    }
}

/// The small pictures on screen, as they were read. The host sends a picture once, so a part
/// that later asks for it inverted (an icon whose colour was read after it was drawn) redraws
/// from here.
pub(super) type Sources = HashMap<Id, Source>;
const KEPT: usize = 64 << 10;

/// What the reader has read and no window has taken yet, by the number left in the part's
/// `picture`. A patch for a document that closed first is never applied, so the oldest go.
static READ: Mutex<VecDeque<(u64, Source)>> = Mutex::new(VecDeque::new());
static NEXT: AtomicU64 = AtomicU64::new(1);
const WAITING: usize = 256;

fn waiting() -> std::sync::MutexGuard<'static, VecDeque<(u64, Source)>> {
    READ.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn take(item: &mut Item) -> Option<Source> {
    let token = item.attrs.remove("picture")?.parse::<u64>().ok()?;
    let mut read = waiting();
    let at = read.iter().position(|(key, _)| *key == token)?;
    read.remove(at).map(|(_, source)| source)
}

/// The bytes and type of a `data:` picture, in base64 or percent-encoded text.
fn data_url(src: &str) -> Option<(String, Vec<u8>)> {
    let (meta, data) = src.strip_prefix("data:")?.split_once(',')?;
    if data.len() > LIMIT {
        return None;
    }
    let mut parts = meta.split(';').map(str::trim);
    let mime = parts.next()?.to_ascii_lowercase();
    if !mime.starts_with("image/") {
        return None;
    }
    let bytes = if parts.any(|part| part.eq_ignore_ascii_case("base64")) {
        STANDARD.decode(data.trim()).ok()?
    } else {
        unescaped(data)
    };
    Some((mime, bytes))
}

/// `%3Csvg…` as the bytes it stands for. An escape that is none stays as it is written.
fn unescaped(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let hex = |i: usize| bytes.get(i).and_then(|b| (*b as char).to_digit(16));
        if bytes[at] == b'%'
            && let (Some(high), Some(low)) = (hex(at + 1), hex(at + 2))
        {
            out.push((high * 16 + low) as u8);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    out
}

/// The device pixels the part is wide and high, where its recipe sizes it.
fn slot(item: &Item) -> Option<[f32; 2]> {
    let side = |key: &str| {
        item.attrs
            .get(key)
            .and_then(|v| v.parse::<f32>().ok())
            .filter(|v| *v > 0.)
    };
    Some([side("width")? * DENSITY, side("height")? * DENSITY])
}

fn covers(item: &Item) -> bool {
    item.attrs.get("fit").is_some_and(|fit| fit == "cover") || item.class(cls::PAGE_WAKING_SNAPSHOT)
}

/// The size to resample a picture `width` by `height` to: what it fills of its part where it
/// is larger than that, and `None` where it is drawn from as it is.
fn shown(width: u32, height: u32, slot: Option<[f32; 2]>, cover: bool) -> Option<(u32, u32)> {
    let (w, h) = (width as f32, height as f32);
    let by = match slot {
        Some([sw, sh]) if cover => (sw / w).max(sh / h),
        Some([sw, sh]) => (sw / w).min(sh / h),
        None => MAX_SHOWN / w.max(h),
    };
    let size = |side: f32| ((side * by).round() as u32).max(1);
    (by < 1.).then(|| (size(w), size(h)))
}

/// Whether the picture has more than one frame to show. A GIF does not say without being
/// read through, so each is taken for one that may.
fn moves(bytes: &[u8], format: ImageFormat) -> bool {
    use image::codecs::{png::PngDecoder, webp::WebPDecoder};
    match format {
        ImageFormat::Gif => true,
        ImageFormat::Png => PngDecoder::new(Cursor::new(bytes))
            .and_then(|decoder| decoder.is_apng())
            .unwrap_or(false),
        ImageFormat::WebP => {
            WebPDecoder::new(Cursor::new(bytes)).is_ok_and(|decoder| decoder.has_animation())
        }
        _ => false,
    }
}

fn limits() -> image::Limits {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_DECODE);
    limits
}

fn reader(bytes: &[u8], format: ImageFormat) -> image::ImageReader<Cursor<&[u8]>> {
    let mut reader = image::ImageReader::with_format(Cursor::new(bytes), format);
    reader.limits(limits());
    reader
}

/// The picture's pixels, or its first frame's. A codec that panics on a malformed file
/// fails that picture and not the reader.
fn decoded(bytes: &[u8], format: ImageFormat) -> Option<RgbaImage> {
    std::panic::catch_unwind(|| reader(bytes, format).decode().ok())
        .ok()
        .flatten()
        .map(image::DynamicImage::into_rgba8)
}

/// Resampled to `width` by `height`. The colour is weighted by how solid it is: resampled
/// as it stands, the colour of clear pixels would bleed into the picture's edge.
fn resampled(mut picture: RgbaImage, width: u32, height: u32) -> RgbaImage {
    for pixel in picture.pixels_mut() {
        let alpha = u32::from(pixel.0[3]);
        for channel in &mut pixel.0[..3] {
            *channel = ((u32::from(*channel) * alpha + 127) / 255) as u8;
        }
    }
    let filter = image::imageops::FilterType::CatmullRom;
    let mut small = image::imageops::resize(&picture, width, height, filter);
    for pixel in small.pixels_mut() {
        let alpha = u32::from(pixel.0[3]);
        for channel in &mut pixel.0[..3] {
            if let Some(value) = (u32::from(*channel) * 255 + alpha / 2).checked_div(alpha) {
                *channel = value.min(255) as u8;
            }
        }
    }
    small
}

/// What to draw of a picture `mime` says it is, for a part `slot` device pixels in size.
fn read(mime: &str, bytes: Vec<u8>, slot: Option<[f32; 2]>, cover: bool) -> Option<Source> {
    if mime == "image/svg+xml" {
        // Only what says it is a drawing is rasterised as one, and it is read in Rune's
        // sandbox: nothing it names outside itself is opened. A compressed drawing (`svgz`,
        // which starts with gzip's `1f 8b`) is not one: its limit holds only of what it
        // unpacks to, which nothing here bounds.
        let text = bytes.iter().find(|b| !b.is_ascii_whitespace());
        let vector = bytes.len() <= VECTOR_LIMIT && text == Some(&b'<');
        return vector.then(|| Source::Vector(bytes.into()));
    }
    // By its bytes, whatever its type says: Rune would also take a drawing here.
    let format = image::guess_format(&bytes).ok()?;
    let (width, height) = match reader(&bytes, format).into_dimensions() {
        Ok(size) => size,
        // A kind this build has no decoder for is Rune's to try.
        Err(image::ImageError::Unsupported(_)) => return Some(Source::Encoded(bytes.into())),
        Err(_) => return None,
    };
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE {
        return None;
    }
    let smaller = shown(width, height, slot, cover);
    let (w, h) = smaller.unwrap_or((width, height));
    // A small picture is decoded here too: it is then drawn in the frame it arrives in, and
    // can be inverted later without being decoded again.
    let small = w as usize * h as usize * 4 <= KEPT;
    if !(small || smaller.is_some() || moves(&bytes, format)) {
        return Some(Source::Encoded(bytes.into()));
    }
    let picture = decoded(&bytes, format)?;
    let picture = match smaller {
        Some((w, h)) => resampled(picture, w, h),
        None => picture,
    };
    Some(Source::Raw(
        picture.width(),
        picture.height(),
        picture.into_raw().into(),
    ))
}

fn source(item: &Item) -> Option<Source> {
    let url = item.attrs.get("imageData").or(item.attrs.get("src"))?;
    let (mime, bytes) = data_url(url)?;
    read(&mime, bytes, slot(item), covers(item))
}

/// Reads the part's picture on the caller's thread, the pipe reader's, and leaves the window
/// a number for it in `picture`.
pub(super) fn prepare(item: &mut Item) {
    if item.tag != "img" {
        return;
    }
    let Some(source) = source(item) else { return };
    leave(item, source)
}

/// What `prepare` left for the window with the part, left there still.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) fn waits(item: &Item) -> Option<Source> {
    let token: u64 = item.attrs.get("picture")?.parse().ok()?;
    let read = waiting();
    let (_, source) = read.iter().find(|(at, _)| *at == token)?;
    Some(source.clone())
}

/// Leaves `source` for the window with the part, as `prepare` does what it reads.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) fn leave(item: &mut Item, source: Source) {
    let token = NEXT.fetch_add(1, Ordering::Relaxed);
    let mut read = waiting();
    if read.len() == WAITING {
        read.pop_front();
    }
    read.push_back((token, source));
    item.attrs.insert("picture".into(), token.to_string());
}

/// What `prepare` left with the part goes once the window has seen it, taken or not.
pub(super) fn forget(item: &mut Item) {
    take(item);
    item.attrs.remove("imageData");
}

/// CSS `filter: invert(amount)`: each colour moved that share of the way to its opposite,
/// its alpha kept.
fn inverted(rgba: &[u8], amount: f32) -> Vec<u8> {
    let mut out = rgba.to_vec();
    for pixel in out.as_chunks_mut::<4>().0 {
        for channel in &mut pixel[..3] {
            let value = f32::from(*channel);
            *channel = (value + (255. - 2. * value) * amount)
                .round()
                .clamp(0., 255.) as u8;
        }
    }
    out
}

/// CSS `filter: saturate(amount)`: each colour moved away from its grey, or towards it.
fn saturated(rgba: &mut [u8], amount: f32) {
    const GREY: [f32; 3] = [0.213, 0.715, 0.072];
    for pixel in rgba.as_chunks_mut::<4>().0 {
        let grey: f32 = (0..3).map(|i| f32::from(pixel[i]) * GREY[i]).sum();
        for channel in &mut pixel[..3] {
            let value = grey + (f32::from(*channel) - grey) * amount;
            *channel = value.round().clamp(0., 255.) as u8;
        }
    }
}

/// The picture's pixels as the part's `invert` and `saturate` tone them.
fn toned(item: &Item, rgba: &Arc<[u8]>) -> Arc<[u8]> {
    let amount = |key: &str| item.attrs.get(key).and_then(|v| v.parse::<f32>().ok());
    let (invert, saturate) = (amount("invert"), amount("saturate"));
    if invert.is_none() && saturate.is_none() {
        return rgba.clone();
    }
    let mut out = invert.map_or_else(|| rgba.to_vec(), |by| inverted(rgba, by));
    if let Some(by) = saturate {
        saturated(&mut out, by);
    }
    out.into()
}

/// `same` says the item still names the picture it last drew.
pub(super) fn update(
    item: &mut Item,
    cache: Option<&ImageCache>,
    pictures: &mut HashMap<Id, Image>,
    sources: &mut Sources,
    same: bool,
) {
    if !same {
        sources.remove(&item.id);
    }
    // A patch that came past the reader (a test's) is read here.
    let fresh = take(item).or_else(|| source(item));
    let image = cache.and_then(|cache| {
        let src = item.attrs.get("src")?;
        if let Some(icon) = bundled(src) {
            return Some(cache.load(icon));
        }
        let source = fresh.or_else(|| sources.get(&item.id).cloned())?;
        let side = item.attrs.get("width").and_then(|v| v.parse::<f32>().ok());
        let image = match &source {
            Source::Vector(bytes) => cache.svg(bytes.clone(), side.unwrap_or(16.), DENSITY),
            Source::Raw(w, h, rgba) => cache.rgba(*w, *h, toned(item, rgba)),
            // Only a picture too large to be an icon is still encoded here: it is shown as it is.
            Source::Encoded(bytes) => cache.load(bytes.clone()),
        };
        if source.len() <= KEPT {
            sources.insert(item.id, source);
        }
        Some(image)
    });
    if let Some(image) = image {
        pictures.insert(item.id, image);
    } else {
        pictures.remove(&item.id);
    }
}

/// Where a picture `w` by `h` is drawn in a part it covers that keeps its top edge
/// (`object-position: top`): its left, its width and its height, in the part's points.
fn topped([w, h]: [f32; 2], [wide, high]: [f32; 2]) -> [f32; 3] {
    let by = (wide / w).max(high / h);
    [(wide - w * by) / 2., w * by, h * by]
}

pub(super) fn element(item: &Item, image: &Image) -> El {
    // `object-fit: cover`, asked for with `fit`; a picture is otherwise shown whole.
    let cover = covers(item);
    // `fitAt: top`: what does not fit is cut from the bottom, not from both ends. Rune centres
    // a picture that covers its part, so this one is laid out by hand in a box that cuts it.
    if cover
        && item.attrs.get("fitAt").is_some_and(|at| at == "top")
        && let (Some([w, h]), Some(part)) = (image.size(), slot(item))
    {
        let [left, wide, tall] = topped([w as f32, h as f32], part.map(|side| side / DENSITY));
        let radius = item.attrs.get("radius").and_then(|v| v.parse::<f32>().ok());
        return Corner::of(radius.unwrap_or(0.), None, item.round())
            .clip(col())
            .child(col().absolute(left, 0.).w(wide).h(tall).pixels(image.pixels()));
    }
    let fit = if cover {
        SurfaceFit::Fill
    } else {
        SurfaceFit::Fit
    };
    let picture = col().pixels_fit(image.pixels(), fit);
    let radius = item.attrs.get("radius").and_then(|v| v.parse::<f32>().ok());
    match (image.size(), radius) {
        // `border-radius` rounds the part, and a picture shown whole in it only where it
        // reaches the part's corners. Rune rounds the picture itself, so one that is not the
        // part's shape is drawn square inside a box cut to the corners.
        (Some([w, h]), Some(radius)) if !cover && w != h && radius > 0. => {
            Corner::of(radius, None, item.round()).clip(col()).child(picture.w_full().h_full())
        }
        _ => picture,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn encoded(picture: &RgbaImage, format: ImageFormat) -> Vec<u8> {
        let mut bytes = Vec::new();
        picture
            .write_to(&mut Cursor::new(&mut bytes), format)
            .unwrap();
        bytes
    }

    fn data(mime: &str, bytes: &[u8]) -> String {
        format!("data:{mime};base64,{}", STANDARD.encode(bytes))
    }

    fn img(attrs: &[(&str, &str)]) -> Item {
        serde_json::from_value(serde_json::json!({
            "id": 1,
            "tag": "img",
            "attrs": attrs.iter().copied().collect::<std::collections::HashMap<_, _>>(),
            "children": [],
        }))
        .unwrap()
    }

    fn raw(source: Option<Source>) -> (u32, u32, Arc<[u8]>) {
        match source {
            Some(Source::Raw(w, h, rgba)) => (w, h, rgba),
            Some(Source::Encoded(_)) => panic!("left encoded"),
            Some(Source::Vector(_)) => panic!("read as a drawing"),
            None => panic!("not read"),
        }
    }

    const ICON: Option<[f32; 2]> = Some([32., 32.]);

    #[test]
    fn a_picture_kept_at_its_top_is_cut_from_the_bottom_or_evenly_from_its_sides() {
        // A page in a square: as wide as the square, hanging out of its bottom.
        assert_eq!(topped([200., 400.], [40., 40.]), [0., 40., 80.]);
        // A banner: as tall as the square, an equal part cut from each side.
        assert_eq!(topped([400., 100.], [40., 40.]), [-60., 160., 40.]);
        assert_eq!(topped([64., 64.], [40., 40.]), [0., 40., 40.]);
    }

    #[test]
    fn loads_bundled_and_inline_images_but_never_files_or_urls() {
        let cache = ImageCache::new(Arc::new(|| {}));
        for src in [
            "./app-icons/Default.webp",
            "./app-icons/Default-Dark.webp",
            "./browser-icons/Firefox.webp",
        ] {
            let bytes = bundled(src).unwrap();
            let [w, h] = cache.load(bytes).wait().unwrap();
            assert!(w > 0 && w == h);
            let (mime, read) = data_url(&data("image/webp", bytes)).unwrap();
            assert_eq!((mime.as_str(), read.as_slice()), ("image/webp", bytes));
        }
        for src in [
            "./app-icons/../../Default.webp",
            "./browser-icons/Netscape.webp",
            "file:///tmp/icon.png",
            "https://example.org/favicon.png",
            "data:text/html;base64,PHN2Zy8+",
            "data:image/png;base64,PHN2Zy8+",
            "data:image/png;base64,!",
            "data:image/svg+xml;base64,bm90IGEgZHJhd2luZw==",
        ] {
            assert!(bundled(src).is_none());
            assert!(source(&img(&[("src", src)])).is_none(), "{src}");
        }
    }

    #[test]
    fn every_bundled_glyph_draws_and_takes_its_ink_from_its_part() {
        let cache = ImageCache::new(Arc::new(|| {}));
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/glyphs");
        let mut seen = 0;
        for file in std::fs::read_dir(dir).unwrap() {
            let path = file.unwrap().path();
            if path.extension().is_none_or(|kind| kind != "svg") {
                continue;
            }
            let name = path.file_stem().unwrap().to_str().unwrap();
            let source = crate::glyph(name);
            assert!(!source.is_empty(), "{name} is not bundled");
            // The web paints a glyph as a mask in its part's colour. Here its ink is written in
            // for `black` (and a second line's for `silver`), so any other paint would keep a
            // colour of its own, and anything but paths and plain strokes may not draw alike.
            for paint in ["fill=", "stroke="] {
                for (at, _) in source.match_indices(paint) {
                    let value = &source[at + paint.len() + 1..];
                    let value = &value[..value.find(['\'', '"']).unwrap()];
                    assert!(
                        ["none", "black", "silver"].contains(&value),
                        "{name} paints in {value}"
                    );
                }
            }
            for odd in [
                "style=",
                "opacity",
                "<mask",
                "Gradient",
                "filter",
                "currentColor",
            ] {
                assert!(!source.contains(odd), "{name} uses {odd}");
            }
            let drawn = cache.svg(
                source.replace("black", "#102030").into_bytes(),
                16.,
                DENSITY,
            );
            let [w, h] = drawn
                .wait()
                .unwrap_or_else(|_| panic!("{name} does not draw"));
            assert!(w == 32 && h > 0 && h <= 32, "{name} is {w} by {h}");
            seen += 1;
        }
        assert!(seen > 80, "only {seen} glyphs found");
    }

    #[test]
    fn a_drawing_is_read_only_where_it_says_it_is_one() {
        let svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'><rect width='8' height='8' fill='#16a34a'/></svg>";
        for src in [
            data("image/svg+xml", svg.as_bytes()),
            format!(
                "data:image/svg+xml,{}",
                svg.replace('<', "%3C").replace('#', "%23")
            ),
            format!(
                "data:image/svg+xml;charset=utf-8,{}",
                svg.replace('#', "%23")
            ),
        ] {
            let Some(Source::Vector(bytes)) = source(&img(&[("src", &src)])) else {
                panic!("{src}")
            };
            assert_eq!(&*bytes, svg.as_bytes());
        }
        // Rasterised at the part's size on the densest screen, it is sharp there.
        let cache = ImageCache::new(Arc::new(|| {}));
        let (mut pictures, mut sources) = (HashMap::default(), Sources::default());
        let src = data("image/svg+xml", svg.as_bytes());
        let mut item = img(&[("src", &src), ("width", "16"), ("height", "16")]);
        update(&mut item, Some(&cache), &mut pictures, &mut sources, false);
        assert_eq!(pictures[&1].wait().unwrap(), [32, 32]);
        let long = vec![b'<'; VECTOR_LIMIT + 1];
        assert!(read("image/svg+xml", long, ICON, false).is_none());
        // However small it is packed, a compressed drawing is not unpacked.
        let packed = [0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03].to_vec();
        assert!(read("image/svg+xml", packed, ICON, false).is_none());
    }

    #[test]
    fn a_picture_larger_than_its_part_is_resampled_to_it_with_clean_edges() {
        // A white disc on nothing, whose clear pixels are black underneath.
        let big = RgbaImage::from_fn(512, 512, |x, y| {
            let (dx, dy) = (x as f32 - 255.5, y as f32 - 255.5);
            Rgba([255 * u8::from(dx.hypot(dy) < 200.); 4])
        });
        let png = encoded(&big, ImageFormat::Png);
        let (w, h, rgba) = raw(read("image/png", png.clone(), ICON, false));
        assert_eq!((w, h), (32, 32));
        for pixel in rgba.as_chunks::<4>().0.iter().filter(|pixel| pixel[3] > 24) {
            assert!(pixel[0] > 240, "an edge went grey: {pixel:?}");
        }
        // A wide one keeps its shape, inside the part or covering it.
        let wide = encoded(&RgbaImage::new(640, 360), ImageFormat::Png);
        assert_eq!(raw(read("image/png", wide.clone(), ICON, false)).1, 18);
        let (w, h, _) = raw(read("image/png", wide.clone(), Some([76., 76.]), true));
        assert_eq!((w, h), (135, 76));
        // One no larger than its part is not blown up, and a small one is ready to draw.
        let small = encoded(&RgbaImage::new(16, 16), ImageFormat::Png);
        assert_eq!(raw(read("image/png", small, ICON, false)).0, 16);
        // With no size to fit, a picture that is no icon is Rune's to decode.
        assert!(matches!(
            read("image/png", png, None, false),
            Some(Source::Encoded(_))
        ));
        let huge = encoded(&RgbaImage::new(MAX_SIDE + 1, 1), ImageFormat::Png);
        assert!(read("image/png", huge, ICON, false).is_none());
    }

    #[test]
    fn a_picture_that_moves_is_stilled_on_its_first_frame() {
        use image::codecs::gif::GifEncoder;
        let frame =
            |color: [u8; 4]| image::Frame::new(RgbaImage::from_pixel(200, 200, Rgba(color)));
        let mut gif = Vec::new();
        GifEncoder::new(&mut gif)
            .encode_frames([frame([239, 68, 68, 255]), frame([34, 197, 94, 255])])
            .unwrap();
        // Rune would play both frames.
        assert!(
            ImageCache::new(Arc::new(|| {}))
                .load(gif.clone())
                .wait()
                .is_ok()
        );
        let (w, h, rgba) = raw(read("image/gif", gif, None, false));
        assert_eq!((w, h), (200, 200));
        assert!(rgba[0] > 200 && rgba[1] < 100, "{:?}", &rgba[..4]);
    }

    #[test]
    fn an_icon_file_gives_its_largest_picture_and_a_broken_one_none() {
        use image::codecs::ico::{IcoEncoder, IcoFrame};
        let sized = |side: u32, color: [u8; 4]| {
            let picture = RgbaImage::from_pixel(side, side, Rgba(color));
            IcoFrame::as_png(
                picture.as_raw(),
                side,
                side,
                image::ExtendedColorType::Rgba8,
            )
            .unwrap()
        };
        let mut ico = Vec::new();
        IcoEncoder::new(&mut ico)
            .encode_images(&[sized(16, [255, 0, 0, 255]), sized(64, [0, 0, 255, 255])])
            .unwrap();
        let (w, h, rgba) = raw(read("image/x-icon", ico, ICON, false));
        assert_eq!((w, h), (32, 32));
        assert!(rgba[2] > 200 && rgba[0] < 50);
        // Cut short, it has a picture's first bytes and no picture.
        let png = encoded(&RgbaImage::new(64, 64), ImageFormat::Png);
        assert!(read("image/png", png[..40].to_vec(), ICON, false).is_none());
    }

    #[test]
    fn a_part_redraws_inverted_from_what_it_kept_and_drops_a_picture_it_no_longer_names() {
        let cache = ImageCache::new(Arc::new(|| {}));
        let (mut pictures, mut sources) = (HashMap::default(), Sources::default());
        let white = encoded(
            &RgbaImage::from_pixel(2, 2, Rgba([255, 255, 255, 128])),
            ImageFormat::Png,
        );
        let icon = "bark-icon://abcdef0123456789abcd";
        // The host's patch with the picture, read on the pipe reader's thread.
        let mut item = img(&[("src", icon), ("imageData", &data("image/png", &white))]);
        prepare(&mut item);
        assert!(item.attrs.contains_key("picture"));
        update(&mut item, Some(&cache), &mut pictures, &mut sources, true);
        forget(&mut item);
        assert!(!item.attrs.contains_key("picture") && !item.attrs.contains_key("imageData"));
        assert!(waiting().iter().all(|(_, source)| source.len() != 16));
        let plain = pictures[&1].id();
        // Its colour is read later: the picture is not sent again.
        let mut item = img(&[("src", icon), ("invert", "0.88")]);
        update(&mut item, Some(&cache), &mut pictures, &mut sources, true);
        assert_ne!(pictures[&1].id(), plain);
        // A white icon inverted by 0.88 is the near black the web's filter draws, as solid as it was.
        assert_eq!(inverted(&[255, 255, 255, 128], 0.88), [31, 31, 31, 128]);
        // `saturate(0.6)` on pure red, as the web's filter gives it, and a grey left as it is.
        let mut paused = [255, 0, 0, 255, 90, 90, 90, 40];
        saturated(&mut paused, 0.6);
        assert_eq!(paused, [175, 22, 22, 255, 90, 90, 90, 40]);
        // The row is another tab's now: its last picture goes until the new one comes.
        let mut item = img(&[("src", "bark-icon://00000000000000000000")]);
        update(&mut item, Some(&cache), &mut pictures, &mut sources, false);
        assert!(pictures.is_empty() && sources.is_empty());
    }
}
