//! A theme's own shader: WGSL a person wrote in the theme editor, or an agent through `theme_save`, or
//! that came with a synced theme. It gives one function,
//!
//! ```wgsl
//! fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f
//! ```
//!
//! how far along the theme's colours a point is and how much light falls there, in place of `field`'s
//! (`backdrop.wgsl`). It never says a colour, so a theme's inks stay readable on whatever it draws.
//!
//! Nobody vouches for this code, and the window draws it, so `compile` lets in only what cannot take the
//! window down: it must pass naga's validator, reach nothing of the GPU's but its own numbers, and have a
//! limit on its work. Every turn of a loop starts by paying what its body costs out of a purse of `PURSE` a
//! point has in all, which ends a loop that never would; and what the code costs with each loop taken once
//! has to be under `MOST_WORK`. An index worked out as it runs is held to its array. The graphics card's own compiler has the last word (`Program::fails`).
//! A shader that does not get in is drawn as Mesh.
use serde::Serialize;
use std::collections::VecDeque;
use std::fmt::Write as _;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

/// `MAX_SHADER_LENGTH` in `@bark/protocol`.
pub const LONGEST: usize = 6000;
/// Steps the loops of a shader have for a point, all told. With `MOST_WORK` that is some 6 billion for a
/// window's picture of the shapes, a few milliseconds of a laptop's GPU, and only while it flows.
const PURSE: u64 = 40_000;
/// Signs a statement may have, commas aside: no sum or run of `!`s is nested deeper than it has signs, and
/// naga follows one with a call for each until the thread has no stack left.
const DENSEST: usize = 400;
/// Why one that is valid is not drawn: Rune's shader compiler follows 128 brackets in one another.
const TOO_DEEP: &str = "the graphics card cannot build it: try shorter sums and less nesting";
/// Sliders a shader has at most (`MAX_SHADER_SLIDERS`): the uniform's room.
pub const KNOBS: usize = 8;

const SHAPES: &str = include_str!("shapes.wgsl");
const SIGNATURE: &str = "fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f";

/// What every shapes' pass is told, a theme's own and Bark's (`texture.rs`), and the triangle it covers.
pub const PASS: &str = r"
struct BarkField { kind: f32, time: f32, focus: f32, aspect: f32, size: vec2f, pad: vec2f, knobs: array<vec4f, 2> }
@group(0) @binding(0) var<uniform> bark_field: BarkField;
@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
    return vec4f(f32(vi & 1u) * 4. - 1., f32(vi >> 1u) * 4. - 1., 0., 1.);
}
";

/// Why a shader was not let in, and the line of it that says so, counted from 1.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Problem {
    pub line: Option<u32>,
    pub message: String,
}

impl Problem {
    fn new(line: Option<u32>, message: impl Into<String>) -> Self {
        Self { line, message: message.into() }
    }
}

/// A shader let in: the whole of the pass it draws the shapes with.
#[derive(Debug)]
pub struct Program {
    pub wgsl: String,
    /// The same before its loops were priced, which tells it from another.
    draft: String,
    failed: AtomicBool,
}

impl Program {
    /// Marks it as one the graphics card's compiler turned down, though it is valid: nothing draws it again.
    pub fn fails(&self) {
        self.failed.store(true, Ordering::Relaxed);
    }

    pub fn failed(&self) -> bool {
        self.failed.load(Ordering::Relaxed)
    }
}

/// A shader as a theme has it: its program, which shaders that differ only by their sliders share, and
/// where the sliders are.
#[derive(Clone, Debug)]
pub struct Shader {
    pub program: Arc<Program>,
    pub knobs: [f32; KNOBS],
    /// No other source had, or will have, this number.
    pub id: u32,
}

fn identifier(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// The source with its comments blank, every other character where it was.
fn without_comments(source: &str) -> Result<String, Problem> {
    let mut out = String::with_capacity(source.len());
    let mut chars = source.chars().peekable();
    let mut line = 1;
    while let Some(c) = chars.next() {
        match (c, chars.peek()) {
            ('/', Some('/')) => {
                while chars.next_if(|c| *c != '\n').is_some() {}
            }
            ('/', Some('*')) => {
                let began = line;
                let mut depth = 0;
                let mut last = c;
                // `/*` nests in WGSL.
                loop {
                    let Some(c) = chars.next() else {
                        return Err(Problem::new(Some(began), "this comment never ends"));
                    };
                    match (last, c) {
                        ('/', '*') => (depth, last) = (depth + 1, ' '),
                        ('*', '/') => (depth, last) = (depth - 1, ' '),
                        _ => last = c,
                    }
                    if c == '\n' {
                        out.push('\n');
                        line += 1;
                    }
                    if depth == 0 {
                        break;
                    }
                }
                out.push(' ');
            }
            _ => {
                line += u32::from(c == '\n');
                out.push(c);
            }
        }
    }
    Ok(out)
}

/// The line of the first statement with more signs than `DENSEST`.
fn too_dense(code: &str) -> Option<u32> {
    let mut line = 1;
    let mut signs = 0;
    for c in code.chars() {
        match c {
            '\n' => line += 1,
            ';' | '{' | '}' => signs = 0,
            _ if identifier(c) || c == ',' || c.is_whitespace() => {}
            _ => signs += 1,
        }
        if signs > DENSEST {
            return Some(line);
        }
    }
    None
}

/// The words of a source, each with where it ends and its line.
fn words(source: &str) -> impl Iterator<Item = (&str, usize, u32)> {
    let mut at = 0;
    let mut line = 1;
    std::iter::from_fn(move || {
        let rest = &source[at..];
        let start = at + rest.find(identifier)?;
        line += source[at..start].matches('\n').count() as u32;
        let end = source[start..].find(|c| !identifier(c)).map_or(source.len(), |n| start + n);
        at = end;
        Some((&source[start..end], end, line))
    })
}

/// What follows `const` on a line that starts with it.
fn declared(line: &str) -> Option<&str> {
    line.trim().strip_prefix("const").filter(|rest| rest.starts_with(char::is_whitespace))
}

/// A slider: `const SCALE = 2.4; // 0.5..6`, a number and the range it may take, on a line of its own.
/// `shaderSliders` in `@bark/protocol` reads them the same.
fn knob(line: &str) -> Option<(&str, f32)> {
    let (code, note) = line.split_once("//")?;
    let (name, value) = declared(code)?.strip_suffix(';')?.split_once('=')?;
    let name = name.split_once(':').map_or(Some(name), |(name, ty)| (ty.trim() == "f32").then_some(name))?.trim();
    let number = |text: &str| {
        let plain = !text.is_empty() && text.chars().all(|c| c.is_ascii_digit() || matches!(c, '.' | '-'));
        text.parse::<f32>().ok().filter(|_| plain)
    };
    let (least, most) = note.split_whitespace().next()?.split_once("..")?;
    let named = name.starts_with(|c: char| c.is_ascii_alphabetic()) && name.chars().all(identifier);
    // `1...5` is from 1 to .5: a dot that ends a number is not read as part of a range.
    let ranged = ![least, most].iter().any(|end| end.ends_with('.'));
    (named && ranged && number(least)? < number(most)?).then_some((name, number(value.trim())?))
}

/// The constant loop `n` pays a turn with. A shader cannot write its name, which starts with `bark_`.
fn price(n: usize) -> String {
    format!("bark_price_{n}")
}

/// `code` with each loop's body paying for its turns, and how many loops it has.
fn metered(code: &str) -> (String, usize) {
    let mut out = String::with_capacity(code.len() + 64);
    let mut copied = 0;
    let mut loops = 0;
    for (word, end, _) in words(code) {
        if end < copied || !matches!(word, "for" | "while" | "loop") {
            continue;
        }
        // Neither a `for`'s head nor a `while`'s condition can hold a brace: the next one opens the body.
        let Some(open) = code[end..].find('{').map(|n| end + n + 1) else { continue };
        out.push_str(&code[copied..open]);
        let price = price(loops);
        let _ = write!(out, "if (bark_work < {price}) {{ break; }} bark_work -= {price};");
        copied = open;
        loops += 1;
    }
    out.push_str(&code[copied..]);
    (out, loops)
}

/// The names of Bark's own that a shader may call, which it cannot give to something else.
fn helpers() -> impl Iterator<Item = &'static str> {
    SHAPES.lines().filter_map(|line| line.strip_prefix("fn ")?.split('(').next())
}

/// The whole pass for a shader's `code`, comments gone, with `knobs` its sliders in order.
fn pass(code: &str, knobs: &[&str]) -> (String, usize) {
    let (code, loops) = metered(code);
    let set: String = knobs
        .iter()
        .enumerate()
        .map(|(i, name)| format!("    {name} = bark_field.knobs[{}][{}];\n", i / 4, i % 4))
        .collect();
    // The shader comes first, so its lines are the module's.
    let whole = format!(
        "{code}\n{SHAPES}\n{PASS}
var<private> bark_work: u32;
// The middle of the window's sidebar, on the scale of `p.x`; of a swatch, its middle.
var<private> sidebar: f32;
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {{
    bark_work = {PURSE}u;
    sidebar = bark_field.focus;
{set}    let at = shade(pos.xy / bark_field.size * vec2f(bark_field.aspect, 1.), bark_field.time, bark_field.aspect);
    return vec4f(clamp(at, vec2f(0.), vec2f(1.)), 0., 0.);
}}
"
    );
    (whole, loops)
}

#[cfg(not(target_arch = "wasm32"))]
mod check;
#[cfg(not(target_arch = "wasm32"))]
use check::admit;

/// The website's window wears only Bark's own themes, and goes without naga: it lets no shader in.
#[cfg(target_arch = "wasm32")]
fn admit(_: &str, _: usize, _: u32) -> Result<String, Problem> {
    Err(Problem::new(None, "a theme's own shader is drawn by the desktop app alone"))
}

/// The program for `source`, from `known` when one is the same but for its sliders, and those.
fn compile(source: &str, known: impl Fn(&str) -> Option<Arc<Program>>) -> Result<(Arc<Program>, [f32; KNOBS]), Problem> {
    if source.len() > LONGEST {
        return Err(Problem::new(None, format!("a shader may be {LONGEST} characters long")));
    }
    let code = without_comments(source)?;
    if let Some(line) = too_dense(&code) {
        return Err(Problem::new(Some(line), "this statement is too long to follow: split it into several"));
    }
    let mut shade = false;
    let mut last = "";
    for (word, _, line) in words(&code) {
        if word.starts_with("bark_") {
            return Err(Problem::new(Some(line), "names that start with `bark_` are Bark's"));
        }
        if last == "fn" {
            shade |= word == "shade";
            if helpers().any(|own| own == word) || matches!(word, "vs" | "fs") {
                return Err(Problem::new(Some(line), format!("`{word}` is one of Bark's own: call it, or pick another name")));
            }
        }
        last = word;
    }
    if !shade {
        return Err(Problem::new(None, format!("write `{SIGNATURE}`")));
    }
    let lines = code.matches('\n').count() as u32 + 1;
    let mut names = Vec::new();
    let mut knobs = [0.; KNOBS];
    // A slider's number is a variable set before each point, so moving it builds nothing again.
    let mut turned = String::with_capacity(code.len());
    for (line, stripped) in source.split('\n').zip(code.split('\n')) {
        match knob(line).filter(|(name, _)| stripped.contains(name) && names.len() < KNOBS) {
            Some((name, value)) if declared(stripped).is_some() => {
                knobs[names.len()] = value;
                names.push(name);
                turned.push_str(&format!("var<private> {name}: f32;"));
            }
            _ => turned.push_str(stripped),
        }
        turned.push('\n');
    }
    let build = |code: &str, names: &[&str]| {
        let (draft, loops) = pass(code, names);
        match known(&draft) {
            Some(program) => Ok(program),
            None => admit(&draft, loops, lines).map(|wgsl| Arc::new(Program { wgsl, draft, failed: AtomicBool::new(false) })),
        }
    };
    if !names.is_empty()
        && let Ok(program) = build(&turned, &names)
    {
        return Ok((program, knobs));
    }
    // One used where only a constant may be (an array's length, a loop's whole number) stays a constant.
    Ok((build(&code, &[])?, [0.; KNOBS]))
}

/// How many sources are kept: a `Look`'s six bits for its kind, less Bark's own eight.
const ROOM: usize = 56;
/// The first kind that is a theme's own shader.
pub const FIRST: u8 = 8;

/// Every source lately drawn, by the place its `Look` names it by. A drag of a slider is a source a step.
#[derive(Default)]
struct Shelf {
    places: Vec<(String, Result<Shader, Problem>)>,
    /// Places, the least lately used first.
    order: VecDeque<u8>,
    made: u32,
}

fn shelf() -> std::sync::MutexGuard<'static, Shelf> {
    static SHELF: OnceLock<Mutex<Shelf>> = OnceLock::new();
    SHELF.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner)
}

impl Shelf {
    fn touch(&mut self, place: u8) {
        self.order.retain(|each| *each != place);
        self.order.push_back(place);
    }

    fn place(&mut self, source: &str) -> u8 {
        if let Some(place) = self.places.iter().position(|(each, _)| each == source) {
            self.touch(place as u8);
            return place as u8;
        }
        let known = |draft: &str| {
            self.places.iter().find_map(|(_, shader)| {
                shader.as_ref().ok().filter(|shader| shader.program.draft == draft).map(|shader| shader.program.clone())
            })
        };
        let made = compile(source, known);
        self.made += 1;
        let entry = (source.to_owned(), made.map(|(program, knobs)| Shader { program, knobs, id: self.made }));
        let place = if self.places.len() < ROOM {
            self.places.push(entry);
            self.places.len() as u8 - 1
        } else {
            let place = self.order.pop_front().unwrap_or(0);
            self.places[usize::from(place)] = entry;
            place
        };
        self.touch(place);
        place
    }
}

/// The kind a `Look` calls `source` by; none when it is not let in.
pub fn kind(source: &str) -> Option<u8> {
    let mut shelf = shelf();
    let place = shelf.place(source);
    let shader = shelf.places[usize::from(place)].1.as_ref().ok()?;
    (!shader.program.failed()).then_some(FIRST + place)
}

/// The shader a kind names, for as long as it is kept and can be drawn.
pub fn of(kind: u8) -> Option<Shader> {
    let place = kind.checked_sub(FIRST)?;
    let mut shelf = shelf();
    let shader = shelf.places.get(usize::from(place))?.1.clone().ok()?;
    shelf.touch(place);
    (!shader.program.failed()).then_some(shader)
}

/// Why `source` is not let in, if it is not.
pub fn problem(source: &str) -> Option<Problem> {
    let mut shelf = shelf();
    let place = shelf.place(source);
    match &shelf.places[usize::from(place)].1 {
        Ok(shader) if shader.program.failed() => {
            Some(Problem::new(None, TOO_DEEP))
        }
        Ok(_) => None,
        Err(problem) => Some(problem.clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RINGS: &str = "// Rings round the sidebar.
const COUNT = 6.5; // 1..12 how many
const EDGE: f32 = 0.2; // 0..1
fn wave(d: f32) -> f32 { return .5 + .5 * sin(d); }
fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
    let d = distance(p, vec2f(.2, .5)) * COUNT * 6.28 - t;
    return vec2f(wave(d), smoothstep(1. - EDGE, 1., wave(d)) * .5);
}
";

    fn built(source: &str) -> Result<(Arc<Program>, [f32; KNOBS]), Problem> {
        compile(source, |_| None)
    }

    fn refused(source: &str) -> Problem {
        built(source).expect_err("it is let in")
    }

    fn shade(body: &str) -> String {
        format!("fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {{\n{body}\n}}")
    }

    /// What a turn of each loop pays.
    fn prices(program: &Program) -> Vec<u32> {
        let set = program.wgsl.lines().filter_map(|line| line.strip_prefix("const bark_price_"));
        set.map(|line| line.split_once("= ").unwrap().1.trim_end_matches("u;").parse().unwrap()).collect()
    }

    /// Functions that each call the last twice, with no loop in them.
    fn doubling(times: usize) -> String {
        let first = "fn go0(x: f32) -> f32 { return sin(x); }\n".to_owned();
        (1..times).fold(first, |source, i| {
            source + &format!("fn go{i}(x: f32) -> f32 {{ return go{0}(x) + go{0}(x + 1.); }}\n", i - 1)
        })
    }

    #[test]
    fn a_slider_moves_with_the_program_it_had() {
        let (program, knobs) = built(RINGS).unwrap();
        assert_eq!(knobs[..3], [6.5, 0.2, 0.]);
        let moved = built(&RINGS.replace("6.5", "9")).unwrap();
        assert_eq!((moved.0.wgsl == program.wgsl, moved.1[0]), (true, 9.));
        // The shelf hands the same one back, so its pipeline is not built again.
        let [a, b] = [RINGS.to_owned(), RINGS.replace("6.5", "2")].map(|source| of(kind(&source).unwrap()).unwrap());
        assert!(Arc::ptr_eq(&a.program, &b.program) && a.id != b.id);
    }

    #[test]
    fn only_a_number_with_its_range_is_a_slider() {
        assert_eq!(knob("  const A_1 = -2.5; // -3..0.5 drift"), Some(("A_1", -2.5)));
        assert_eq!(knob("const\tA = 2.; // .5..3"), Some(("A", 2.)));
        for line in ["const A = 2.;", "const A = 2.; // about 2", "const A = 2.; // 3..1", "let A = 2.; // 0..3",
            "const A = 1. + 1.; // 0..3", "const A: i32 = 2; // 0..3", "const A = 2.; // ..3",
            "const A = 2.; // 1...5", "const A = 2.; // 0..5.", "constA = 2.; // 0..3"] {
            assert_eq!(knob(line), None, "{line}");
        }
        // Where only a constant will do, it is one.
        let whole = format!("const N = 3; // 1..6\n{}", shade("var s = 0.; for (var i = 0; i < N; i++) { s += .1; } return vec2f(s, 0.);"));
        assert_eq!(built(&whole).unwrap().1, [0.; KNOBS]);
    }

    #[test]
    fn a_problem_names_the_line_it_is_on() {
        let typo = refused(&shade("let a = p.x;\n/* two\nlines */ return vec2f(b, 0.);"));
        assert_eq!(typo.line, Some(4));
        assert!(typo.message.contains('b'), "{}", typo.message);
        assert_eq!(refused(&shade("return vec2f(1.;")).line, Some(2));
        assert_eq!(refused("fn other() {}").line, None);
        assert!(refused("fn shade(p: vec2f) -> f32 { return 1.; }").message.contains(SIGNATURE));
        assert_eq!(refused(&format!("\nfn mesh() {{}}\n{}", shade("return p;"))).line, Some(2));
        assert_eq!(refused(&format!("/* never\n{}", shade("return p;"))).line, Some(1));
    }

    #[test]
    fn a_shader_reaches_nothing_but_its_own_numbers() {
        let plain = shade("return p;");
        for extra in [
            "@group(0) @binding(1) var<storage, read_write> loot: array<u32>;",
            "@compute @workgroup_size(1) fn go() {}",
            "@group(1) @binding(0) var other: texture_2d<f32>;",
            "override A: f32 = 1.;",
            "var<private> big: array<vec4f, 4096>;",
            "var<private> huge: array<array<vec4f, 65535>, 65535>;",
            "fn peek() -> f32 { return bark_field.time; }",
            "fn refill() { bark_work = 9u; }",
        ] {
            assert!(built(&format!("{extra}\n{plain}")).is_err(), "{extra}");
        }
    }

    #[test]
    fn a_loop_that_never_ends_is_ended() {
        for body in [
            "loop { }  return p;",
            "while true { } return p;",
            "for (;;) { continue; } return p;",
            "var i = 0; loop { i++; continuing { break if i < 0; } } return p;",
        ] {
            let (program, _) = built(&shade(body)).unwrap_or_else(|error| panic!("{body}: {error:?}"));
            assert_eq!(program.wgsl.matches("bark_work = (").count(), 1, "{body}");
            assert_eq!(prices(&program).len(), 1, "{body}: a loop has no price");
        }
    }

    #[test]
    fn an_index_is_held_to_its_array() {
        for (body, held) in [
            ("var a: array<f32, 4>; let i = i32(p.x * 9.); a[i] = 1.; return vec2f(a[i + 1], 0.);", 2),
            ("var a: array<array<f32, 3>, 2>; let i = u32(t); a[i][(i * 2u)] += 1.; return vec2f(a[1][i], 0.);", 5),
            ("let a = array(3, 0, 2); return vec2f(p[a[a[i32(t)]]], 0.);", 3),
            ("var m = mat2x2f(p, p); m[i32(t)][ 1 ] = 2.; let q = &m; return (*q)[u32(t)];", 2),
            ("let a = array(1., 2., 3.); /* a[t] */ return vec2f(a[2u], p[ 1 ]); // a[", 0),
            // Known before it is drawn, and written as the number it is.
            ("let a = array(1., 2., 3.); return vec2f(a[i32(2.9999999999)], 0.);", 0),
            ("const N = 3; var a: array<array<f32, 3>, 2>; return vec2f(a[N - 2][N - 1], p[N - 2]);", 0),
        ] {
            let (program, _) = built(&shade(body)).unwrap_or_else(|error| panic!("{body}: {error:?}"));
            assert_eq!(program.wgsl.matches("[min(u32(").count(), held, "{}", program.wgsl);
        }
        // The graphics card would round this one to 3, past the end.
        let known = format!("const A = array(1., 2., 3.)[i32(2.9999999999)];\n{}", shade("return vec2f(A, 0.);"));
        let (program, _) = built(&known).unwrap();
        assert!(program.wgsl.contains("(3f, 0f)") && !program.wgsl.contains("2.99"), "{}", program.wgsl);
        // `min` is its own here, and holds nothing.
        let own = "fn min(a: u32, b: u32) -> u32 { return 9u; }";
        let body = "let a = array(1., 2.); return vec2f(a[i32(t)], 0.);";
        assert!(refused(&format!("{own}\n{}", shade(body))).message.contains("index"));
    }

    /// The length of each array in a SPIR-V module.
    fn lengths(spirv: &[u32]) -> Vec<u32> {
        let (mut constants, mut found, mut at) = (std::collections::HashMap::new(), Vec::new(), 5);
        while at < spirv.len() {
            match spirv[at] & 0xffff {
                43 => _ = constants.insert(spirv[at + 2], spirv[at + 3]),
                28 => found.push(constants[&spirv[at + 3]]),
                _ => {}
            }
            at += (spirv[at] >> 16) as usize;
        }
        found
    }

    /// Rune writes what it is given into each language as it stands: what naga made of a length, or of a name
    /// used twice, has to be in the text.
    #[test]
    fn no_graphics_card_is_left_a_length_or_a_name_to_work_out() {
        let sum = "(i32(16777217.) - 16777216) * 12 + 1";
        let point = "p: vec2f, t: f32, aspect: f32";
        for source in [
            format!("fn shade({point}) -> vec2f {{ var a: array<f32, {sum}>; a[i32(t)] = 1.; return vec2f(a[12], a[i32(t)]); }}"),
            format!("struct S {{ a: array<f32, {sum}>, b: f32 }}
                fn shade({point}) -> vec2f {{ var s: S; s.a[3] = 0.; return vec2f(s.b, s.a[u32(t)]); }}"),
            format!("const N = {sum}; alias A = array<f32, N>; var<private> v: A;
                fn same(a: A) -> A {{ return a; }}
                fn shade({point}) -> vec2f {{ let b = same(v); return vec2f(b[12], b[i32(t)]); }}"),
            format!("fn shade({point}) -> vec2f {{ let i = u32(t); var a: array<f32, 13>;
                {{ var a: array<f32, 2> = array<f32, 2>(a[i], a[7]); return vec2f(a[0], a[1]); }} }}"),
            format!("const a = array<f32, 13>(); fn shade({point}) -> vec2f {{ let i = u32(t);
                let a: array<f32, 2> = array<f32, 2>(a[i], a[7]);
                for (var p: vec3f = vec3f(p[1], a[i], p[0]); p.x < 2.; p.x += 1.) {{ }}
                return vec2f(a[1], a[i]); }}"),
            // The names Rune gives what it may not call by its own.
            format!("fn shade({point}) -> vec2f {{ let i = u32(t); var half: array<f32, 13>;
                {{ var _r_half: array<f32, 2> = array<f32, 2>(half[i], 0.); return vec2f(_r_half[0], half[1]); }} }}"),
        ] {
            let (program, _) = built(&source).unwrap_or_else(|problem| panic!("{source}: {problem:?}"));
            let mut last = "";
            let mut named = std::collections::HashSet::new();
            for (word, _, _) in words(&program.wgsl).filter(|(word, _, _)| !matches!(*word, "private" | "uniform")) {
                if word == "fn" {
                    // Numbered over again in each function, by what they name.
                    named.retain(|name: &&str| !name.starts_with("_e"));
                }
                assert!(!matches!(last, "var" | "let" | "const" | "fn") || named.insert(word), "`{word}` twice in {}", program.wgsl);
                last = word;
            }
            let fs = || Some("fs".to_owned());
            let metal = rune_wgsl::compile_to_msl(&program.wgsl, &rune_wgsl::MslOptions { entry_point: fs(), ..Default::default() });
            let metal = metal.unwrap().source;
            assert!(metal.contains("array<float, 13>") && !metal.contains("16777216"), "{metal}");
            let hlsl = rune_wgsl::compile_to_hlsl(&program.wgsl, &rune_wgsl::HlslOptions { entry_point: fs(), ..Default::default() });
            let hlsl = hlsl.unwrap().source;
            assert!(hlsl.contains("[13]") && !hlsl.contains("16777216"), "{hlsl}");
            let spirv = rune_wgsl::compile_to_spv(&program.wgsl, &rune_wgsl::SpvOptions { entry_point: fs(), ..Default::default() });
            let lengths = lengths(&spirv.unwrap());
            assert!(lengths.contains(&13) && lengths.iter().all(|length| [2, 13].contains(length)), "{lengths:?}");
        }
    }

    #[test]
    fn a_let_that_is_a_plain_number_may_be_too_large_to_work_out() {
        for body in [
            "let seed = 2654435769u; let turned = (seed << 13u) | (seed >> 19u); return vec2f(f32(u32(p.x) ^ turned), 0.);",
            "let far = 1e20; var best = far * far; best = min(best, p.x); return vec2f(best, 0.);",
            "const FAR = 1e20; let far = FAR; let none = vec2f(); return vec2f(far * far, 1. / none.x);",
            "let low = 1.; let high = 0.; return vec2f(clamp(p.x, low, high), sqrt(high - low));",
            "for (var i = 0; i < 3; i++) { let zero = 0.; if 1. / zero > p.x { return p; } } return p;",
        ] {
            built(&shade(body)).unwrap_or_else(|problem| panic!("{body}: {problem:?}"));
        }
    }

    #[test]
    fn a_function_rune_cannot_compile_is_named_with_its_line() {
        for (body, name) in [
            ("let a = 1u;\nreturn vec2f(f32(countOneBits(a)), 0.);", "`countOneBits`"),
            ("let a = 1u;\nreturn unpack4x8unorm(a).xy;", "`unpack4x8unorm`"),
            ("let a = vec2i(p);\nreturn vec2f(f32(dot(a, a)), 0.);", "`dot`"),
            ("let a = p.x;\nreturn vec2f(dpdxFine(a), 0.);", "`dpdxFine`"),
        ] {
            let problem = refused(&shade(body));
            assert_eq!(problem.line, Some(3), "{body}: {problem:?}");
            assert!(problem.message.contains(name), "{problem:?}");
        }
        built(&shade("return vec2f(dot(p, p), dpdx(p.x));")).unwrap();
    }

    #[test]
    fn each_loop_pays_what_its_own_turn_costs() {
        // The dear one is called first, and nothing calls the last.
        let source = format!(
            "fn dear(p: vec2f) -> f32 {{ var s = 0.; for (var i = 0; i < 9; i++) {{ s += fbm(p + s); }} return s; }}
            {}
            fn idle() {{ loop {{ }} }}",
            shade("var s = 0.; while s < 3. { s += 1.; } return vec2f(dear(p), s);")
        );
        let (program, _) = built(&source).unwrap();
        let prices = prices(&program);
        let [dear, cheap, idle] = prices[..] else { panic!("{prices:?}") };
        assert!(dear > 10 * cheap && cheap > idle && idle > 0, "{prices:?}");
    }

    #[test]
    fn a_shader_cannot_change_what_is_drawn_after_it_is_checked() {
        // The numbers loops once waited for their price as, and a check that holds only while they stay.
        let source = format!(
            "const_assert 4000000000u > 1000000u;\nconst BIG = 4000000000u;\n{}",
            shade("for (var i = 0u; i < 4000000000u; i++) { } return p;")
        );
        let (program, _) = built(&source).unwrap();
        assert_eq!(program.wgsl.matches("4000000000u").count(), 2);
        assert_eq!(prices(&program).len(), 1);
        // A turn dearer than any number a price could be.
        let source = format!("{}{}", doubling(40), shade("for (;;) { break; } return p;"));
        assert!(refused(&source).message.contains("too much work"));
        let source = shade(&format!("var s = p; loop {{ {} }} return s;", "s = stir(s, t); ".repeat(200)));
        let (program, _) = built(&source).unwrap_or_else(|problem| panic!("{problem:?}"));
        assert!(u64::from(prices(&program)[0]) <= PURSE + 1);
    }

    #[test]
    fn large_values_cost_what_moving_them_does() {
        let price = |step: &str| {
            let source = format!(
                "fn first(a: array<vec4f, 64>) -> vec4f {{ return a[0]; }}\n{}",
                shade(&format!(
                    "var a: array<vec4f, 64>; var b = a; for (var i = 0; i < 9; i++) {{ {step} }} return b[1].xy;"
                ))
            );
            prices(&built(&source).unwrap().0)[0]
        };
        let small = price("b[0] = a[0];");
        for step in ["b = a;", "b[0] = first(a);", "let c = a; b[0] = c[i];"] {
            assert!(price(step) > small + 60, "{step}");
        }
        assert!(refused(&format!("var<private> big: array<vec4f, 65>;\n{}", shade("return p;"))).message.contains("larger"));
        // Many that are each small enough.
        let many: String = (0..150).map(|n| format!("var<private> v{n}: array<vec4f, 64>;")).collect();
        built(&format!("{many}\n{}", shade("return p;"))).unwrap();
    }

    #[test]
    fn a_shader_too_dear_for_every_point_is_refused() {
        for body in ["return vec2f(go39(p.x), 0.);", "return p;"] {
            assert!(refused(&(doubling(40) + &shade(body))).message.contains("too much work"), "{body}");
        }
        let deep = "s += aurora(p * s, t).x; ".repeat(60);
        assert!(refused(&shade(&format!("var s = 0.; for (var i = 0; i < 9; i++) {{ {deep} }} return vec2f(s, 0.);"))).message.contains("too much work"));
        // A warped, layered one is well inside it.
        built(&shade("var s = 0.; for (var i = 0; i < 5; i++) { s += fbm(stir(p * 3., t) + f32(i)) * .2; } return vec2f(s, mesh(p, t).y);")).unwrap();
    }

    #[test]
    fn every_starter_is_let_in_with_its_sliders() {
        let protocol = include_str!("../../../../../packages/protocol/src/shader.ts");
        let starters: Vec<_> =
            protocol.split("shader: `").skip(1).map(|rest| rest.split('`').next().unwrap()).collect();
        assert!(starters.len() >= 6, "{}", starters.len());
        for starter in starters {
            let (_, knobs) = built(starter).unwrap_or_else(|problem| panic!("{starter}\n{problem:?}"));
            // Three each: `knob` and `shaderSliders` read the same lines.
            assert_eq!(knobs.iter().filter(|knob| **knob != 0.).count(), 3, "{starter}");
        }
    }

    #[test]
    fn nesting_without_end_is_an_error_and_not_a_crash() {
        for body in [
            format!("return {}p{};", "(".repeat(2500), ")".repeat(2500)),
            format!("return p{};", ".xy".repeat(1900)),
            format!("return p{};", "+t".repeat(2900)),
            format!("return p * f32({}7i);", "~".repeat(5800)),
            format!("return p * f32({}(t > 1.));", "!".repeat(5800)),
            format!("{}{} return p;", "{".repeat(2500), "}".repeat(2500)),
        ] {
            assert_eq!(refused(&shade(&body)).line.unwrap_or(2), 2);
        }
        // As deep as statements and types go within the length: naga follows them.
        let _ = built(&shade(&format!("let a = t > 1.; if a {{}} {} return p;", "else if a{}".repeat(530))));
        let types: String = (1..230).map(|n| format!("alias a{n}=array<a{},1>;", n - 1)).collect();
        let _ = built(&format!("alias a0=f32;{types}{}", shade("var a: a229; let b = a; return p;")));
        let calls: String = (1..180).map(|n| format!("fn g{n}()->f32{{return g{}();}}", n - 1)).collect();
        let _ = built(&format!("{calls}fn g0()->f32{{return 1.;}}{}", shade("return p * g179();")));
        // What naga follows, the graphics card's compiler may not (`theme_pictures.rs`).
    }

    #[test]
    fn the_shelf_forgets_the_oldest() {
        let source = |n: usize| shade(&format!("return p * {n}.5;"));
        let first = kind(&source(0)).unwrap();
        let id = of(first).unwrap().id;
        for n in 1..=ROOM * 2 {
            kind(&source(n)).unwrap();
        }
        assert!(of(first).is_none_or(|now| now.id != id));
        assert_eq!(kind("fn nothing() {}"), None);
        assert!(problem("fn nothing() {}").is_some());
    }
}
