//! What a theme's shader must pass to be let in (`shader.rs`), read with naga. The website builds without
//! it: its window wears only Bark's own themes.
use super::{PURSE, Problem, SIGNATURE, TOO_DEEP, helpers, price};
use std::fmt::Write as _;

/// Steps a point may cost besides, with each loop taken once.
const MOST_WORK: u64 = 40_000;
/// The largest value a shader may name, in bytes.
const LARGEST: u32 = 1024;
/// Bytes a step moves: a `vec4f`.
const STRIDE: u64 = 16;
/// Turns the loops of Bark's own shapes take at most.
const OWN_TURNS: u64 = 5;

/// `wgsl` with the price of a turn of each loop.
fn priced(wgsl: &str, turns: &[u64]) -> String {
    turns.iter().enumerate().fold(wgsl.to_owned(), |mut out, (n, turn)| {
        // A turn that costs more than the purse holds is never taken, whatever more it costs.
        let _ = writeln!(out, "const {}: u32 = {}u;", price(n), turn.min(&(PURSE + 1)));
        out
    })
}

/// What a point costs in a module's functions at most.
struct Work<'a> {
    module: &'a naga::Module,
    info: &'a naga::valid::ModuleInfo,
    /// Of each function so far, its own steps with those it calls.
    calls: Vec<u64>,
    /// What a turn of each loop that pays for them costs, by its number.
    turns: Vec<Option<u64>>,
    /// Whether a loop was found that does not pay, or two that pay as one.
    unpaid: bool,
    /// Whether the function now counted is Bark's, whose loops do not pay.
    own: bool,
}

impl Work<'_> {
    /// Steps it takes to move a value of this type, past the one its expression costs.
    fn size(&self, ty: &naga::proc::TypeResolution) -> u64 {
        let size = ty.inner_with(&self.module.types).try_size(self.module.to_ctx());
        u64::from(size.unwrap_or(LARGEST)) / STRIDE
    }

    fn held(&self, ty: naga::Handle<naga::Type>) -> u64 {
        self.size(&naga::proc::TypeResolution::Handle(ty))
    }

    /// The whole of a function, with the room its variables take.
    fn whole(&mut self, function: &naga::Function, info: &naga::valid::FunctionInfo) -> u64 {
        let room: u64 = function.local_variables.iter().map(|(_, var)| self.held(var.ty)).sum();
        room.saturating_add(self.block(&function.body, function, info))
    }

    fn expression(&self, expression: &naga::Expression, info: &naga::valid::FunctionInfo) -> u64 {
        use naga::Expression;
        match expression {
            // `pow`, `sin` and their kind.
            Expression::Math { .. } => 4,
            // An array that is a value is copied to be indexed.
            Expression::Access { base, .. } => 1 + self.size(&info[*base].ty),
            _ => 1,
        }
    }

    fn block(&mut self, block: &naga::Block, function: &naga::Function, info: &naga::valid::FunctionInfo) -> u64 {
        use naga::Statement;
        block.iter().fold(0, |sum: u64, statement| {
            let cost = match statement {
                Statement::Emit(range) => range
                    .clone()
                    .map(|at| self.expression(&function.expressions[at], info) + self.size(&info[at].ty))
                    .sum(),
                Statement::Store { value, .. } => 1 + self.size(&info[*value].ty),
                Statement::Return { value: Some(value) } => 1 + self.size(&info[*value].ty),
                Statement::Block(inner) => self.block(inner, function, info),
                Statement::If { accept, reject, .. } => {
                    let accept = self.block(accept, function, info);
                    self.block(reject, function, info).saturating_add(accept).saturating_add(1)
                }
                Statement::Switch { cases, .. } => {
                    cases.iter().fold(1, |sum, case| self.block(&case.body, function, info).saturating_add(sum))
                }
                Statement::Loop { body, continuing, .. } => {
                    let body_cost = self.block(body, function, info);
                    let turn = self.block(continuing, function, info).saturating_add(body_cost).saturating_add(1);
                    if self.own {
                        turn.saturating_mul(OWN_TURNS)
                    } else {
                        match self.payment(body, function).and_then(|n| self.turns.get_mut(n)) {
                            Some(price @ None) => *price = Some(turn),
                            _ => self.unpaid = true,
                        }
                        // What is before the payment, a `while`'s condition, is taken once more than is paid for.
                        turn
                    }
                }
                // naga keeps functions in an order where each calls only those before it.
                Statement::Call { function, arguments, .. } => {
                    let moved: u64 = arguments.iter().map(|value| self.size(&info[*value].ty)).sum();
                    self.calls.get(function.index()).copied().unwrap_or(u64::MAX).saturating_add(2 + moved)
                }
                _ => 1,
            };
            sum.saturating_add(cost)
        })
    }

    /// The number of the loop with this body, by the payment `metered` put at its start.
    fn payment(&self, body: &naga::Block, function: &naga::Function) -> Option<usize> {
        use naga::{Expression, Statement};
        body.iter().find_map(|statement| match statement {
            Statement::Block(inner) => self.payment(inner, function),
            Statement::If { condition, .. } => {
                let Expression::Binary { op: naga::BinaryOperator::Less, left, right } = function.expressions[*condition]
                else {
                    return None;
                };
                let Expression::Load { pointer } = function.expressions[left] else { return None };
                let Expression::GlobalVariable(var) = function.expressions[pointer] else { return None };
                let Expression::Constant(price) = function.expressions[right] else { return None };
                let purse = self.module.global_variables[var].name.as_deref() == Some("bark_work");
                let name = self.module.constants[price].name.as_deref().filter(|_| purse)?;
                name.strip_prefix("bark_price_")?.parse().ok()
            }
            _ => None,
        })
    }

    /// What a point costs with each loop taken once, and a turn of each of the `loops`; none when one of
    /// them could go on without paying.
    fn of(module: &naga::Module, info: &naga::valid::ModuleInfo, loops: usize) -> Option<(u64, Vec<u64>)> {
        let mut work = Work { module, info, calls: Vec::new(), turns: vec![None; loops], unpaid: false, own: false };
        for (at, function) in module.functions.iter() {
            work.own = function.name.as_deref().is_some_and(|name| helpers().any(|own| own == name));
            let cost = work.whole(function, &work.info[at]);
            work.calls.push(cost);
        }
        work.own = false;
        let variables: u64 = module
            .global_variables
            .iter()
            .filter(|(_, var)| var.space == naga::AddressSpace::Private)
            .map(|(_, var)| work.held(var.ty))
            .sum();
        // A function nothing calls counts as well: naga keeps it, and the graphics card has to compile it.
        let mut most = work.calls.iter().copied().max().unwrap_or(0);
        for (at, entry) in module.entry_points.iter().enumerate() {
            most = most.max(work.whole(&entry.function, work.info.get_entry_point(at)).saturating_add(variables));
        }
        let turns = work.turns.into_iter().collect::<Option<_>>()?;
        (!work.unpaid).then_some((most, turns))
    }
}

/// Each function of a module, those the graphics card enters by last, with what naga found of it.
fn functions<'a>(
    module: &'a naga::Module,
    info: &'a naga::valid::ModuleInfo,
) -> impl Iterator<Item = (&'a naga::Function, &'a naga::valid::FunctionInfo)> {
    let entries = module.entry_points.iter().enumerate();
    let entries = entries.map(|(at, entry)| (&entry.function, info.get_entry_point(at)));
    module.functions.iter().map(|(at, function)| (function, &info[at])).chain(entries)
}

/// How many values `base[..]` picks from, where `index` is worked out as the shader runs; none for the rest.
fn picked(expression: &naga::Expression, module: &naga::Module, info: &naga::valid::FunctionInfo) -> Option<(naga::Handle<naga::Expression>, Option<u32>)> {
    let naga::Expression::Access { base, index } = *expression else { return None };
    let length = match info[base].ty.inner_with(&module.types).indexable_length(module) {
        Ok(naga::proc::IndexableLength::Known(length)) if length > 0 => Some(length),
        _ => None,
    };
    Some((index, length))
}

/// `wgsl` with every such index held to the last value there is. Rune's shader compiler leaves them as they
/// are, and one past the end reads, or writes, whatever of the graphics card's memory is there. It adds no line.
fn held(wgsl: &str, module: &naga::Module, info: &naga::valid::ModuleInfo) -> Option<String> {
    let mut added = std::collections::BTreeMap::new();
    for (function, info) in functions(module, info) {
        for (at, expression) in function.expressions.iter() {
            let Some((_, length)) = picked(expression, module, info) else { continue };
            let span = function.expressions.get_span(at).to_range()?;
            let close = span.end.checked_sub(1)?;
            let mut depth = 0;
            // Back over what is in brackets of its own, to the one this index opens with.
            let open = wgsl.get(span.clone())?.char_indices().rev().find_map(|(at, c)| {
                depth += i32::from(c == ']') - i32::from(c == '[');
                (depth == 0).then_some(span.start + at)
            })?;
            added.insert(open + 1, "min(u32(".to_owned());
            added.insert(close, format!("), {}u)", length? - 1));
        }
    }
    let mut out = String::with_capacity(wgsl.len() + 24 * added.len());
    let mut copied = 0;
    for (at, text) in added {
        out.push_str(wgsl.get(copied..at)?);
        out.push_str(&text);
        copied = at;
    }
    out.push_str(wgsl.get(copied..)?);
    Some(out)
}

/// Whether `held` reached every index, and `min` is WGSL's own and no function the shader calls that.
fn all_held(module: &naga::Module, info: &naga::valid::ModuleInfo) -> bool {
    use naga::{Expression, Literal, MathFunction};
    functions(module, info).all(|(function, info)| {
        function.expressions.iter().filter_map(|(_, each)| picked(each, module, info)).all(|(index, length)| {
            let Expression::Math { fun: MathFunction::Min, arg1: Some(last), .. } = function.expressions[index] else {
                return false;
            };
            matches!((&function.expressions[last], length), (Expression::Literal(Literal::U32(last)), Some(length)) if *last < length)
        })
    })
}

/// Where a shader calls what Rune's shader compiler has no word for in Metal's language, if it does.
fn unknown(module: &naga::Module, info: &naga::valid::ModuleInfo) -> Option<naga::Span> {
    use naga::{DerivativeControl, Expression, MathFunction as Math, ScalarKind};
    functions(module, info).find_map(|(function, info)| {
        function.expressions.iter().find_map(|(at, expression)| {
            let found = match *expression {
                Expression::Derivative { ctrl, .. } => ctrl != DerivativeControl::None,
                Expression::Math { fun: Math::Dot, arg, .. } => {
                    info[arg].ty.inner_with(&module.types).scalar_kind() != Some(ScalarKind::Float)
                }
                Expression::Math { fun, .. } => matches!(
                    fun,
                    Math::Modf
                        | Math::Frexp
                        | Math::FaceForward
                        | Math::CountTrailingZeros
                        | Math::CountLeadingZeros
                        | Math::CountOneBits
                        | Math::ReverseBits
                        | Math::ExtractBits
                        | Math::InsertBits
                        | Math::FirstTrailingBit
                        | Math::FirstLeadingBit
                        | Math::Dot4I8Packed
                        | Math::Dot4U8Packed
                        | Math::Pack4x8snorm
                        | Math::Pack4x8unorm
                        | Math::Pack2x16snorm
                        | Math::Pack2x16unorm
                        | Math::Pack4xI8
                        | Math::Pack4xU8
                        | Math::Pack4xI8Clamp
                        | Math::Pack4xU8Clamp
                        | Math::Unpack4x8snorm
                        | Math::Unpack4x8unorm
                        | Math::Unpack2x16snorm
                        | Math::Unpack2x16unorm
                        | Math::Unpack4xI8
                        | Math::Unpack4xU8
                ),
                _ => false,
            };
            found.then(|| function.expressions.get_span(at))
        })
    })
}

/// Takes the shader's own names off everything in a module, for the writer to give each thing one that nothing
/// else has. Bark's start with `bark_`, which a shader cannot write, and stay.
fn unnamed(module: &mut naga::Module) {
    fn rename(name: &mut Option<String>, to: &str) {
        if name.as_deref().is_some_and(|name| !name.starts_with("bark_")) {
            *name = Some(to.to_owned());
        }
    }
    let kinds: Vec<_> = module.types.iter().filter(|(_, ty)| ty.name.is_some()).map(|(at, ty)| (at, ty.clone())).collect();
    for (at, mut ty) in kinds {
        // Two of a kind are one to the arena, unless their names differ.
        ty.name = Some(format!("bark_kind_{}", at.index()));
        if let naga::TypeInner::Struct { members, .. } = &mut ty.inner {
            members.iter_mut().for_each(|member| rename(&mut member.name, "part"));
        }
        module.types.replace(at, ty);
    }
    module.constants.iter_mut().for_each(|(_, constant)| rename(&mut constant.name, "fixed"));
    module.global_variables.iter_mut().for_each(|(_, var)| rename(&mut var.name, "kept"));
    module.functions.iter_mut().for_each(|(_, function)| rename(&mut function.name, "work"));
    let entries = module.entry_points.iter_mut().map(|entry| &mut entry.function);
    for function in module.functions.iter_mut().map(|(_, function)| function).chain(entries) {
        function.arguments.iter_mut().for_each(|argument| rename(&mut argument.name, "given"));
        function.local_variables.iter_mut().for_each(|(_, var)| rename(&mut var.name, "room"));
        function.named_expressions.values_mut().for_each(|name| "value".clone_into(name));
    }
}

/// Has the writer write a `let` that is a plain number as one. By itself it puts the number wherever the name
/// was, and WGSL refuses a sum of plain numbers that is too large, which one of `let`s may be.
fn told(module: &mut naga::Module) {
    use naga::Expression;
    let entries = module.entry_points.iter_mut().map(|entry| &mut entry.function);
    for function in module.functions.iter_mut().map(|(_, function)| function).chain(entries) {
        let plain = |at: &naga::Handle<Expression>| {
            matches!(function.expressions[*at], Expression::Literal(_) | Expression::Constant(_) | Expression::ZeroValue(_))
        };
        let lets = function.named_expressions.keys().copied().filter(plain);
        let lets = lets.map(|at| naga::Statement::Emit(naga::Range::new_from_bounds(at, at))).collect();
        function.body.splice(0..0, naga::Block::from_vec(lets));
    }
}

/// A checked shader as naga understood it, for Rune's compiler to read. What a theme wrote never gets there:
/// Rune copies it into the graphics card's language as it stands, where the length of an array is worked out
/// again, and may round to another, and where `var a = a[7];` reads the new `a`. Here every length and
/// constant is a plain number, and no two things share a name.
fn rewritten(wgsl: &str) -> Option<String> {
    let mut module = parse(wgsl).ok()?;
    unnamed(&mut module);
    let info = validate(&module).ok()?;
    told(&mut module);
    let out = naga::back::wgsl::write_string(&module, &info, naga::back::wgsl::WriterFlags::empty()).ok()?;
    // What is drawn is what was checked: the window's own device takes a shader that is not valid as a
    // reason to end.
    let module = parse(&out).ok()?;
    let info = validate(&module).ok()?;
    all_held(&module, &info).then_some(out)
}

fn parse(wgsl: &str) -> Result<naga::Module, naga::front::wgsl::ParseError> {
    naga::front::wgsl::parse_str(wgsl)
}

fn validate(module: &naga::Module) -> Result<naga::valid::ModuleInfo, Box<naga::WithSpan<naga::valid::ValidationError>>> {
    naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::empty())
        .validate(module)
        .map_err(Box::new)
}

/// Lets a shader in with its loops priced, or says why not. `lines` is how many are its own.
pub(super) fn admit(draft: &str, loops: usize, lines: u32) -> Result<String, Problem> {
    let at = |line: Option<u32>| line.filter(|line| *line <= lines);
    let wgsl = &priced(draft, &vec![1; loops]);
    let module = parse(wgsl).map_err(|error| {
        let line = error.location(wgsl).map(|place| place.line_number);
        match at(line) {
            // The call to it is Bark's: what is wrong there is what `shade` takes or gives.
            None if line.is_some() => Problem::new(None, format!("`shade` must be written `{SIGNATURE}`")),
            line => Problem::new(line, error.message()),
        }
    })?;
    let own = |name: &Option<String>| matches!(name.as_deref(), Some("bark_field"));
    if module
        .global_variables
        .iter()
        .any(|(_, var)| var.space != naga::AddressSpace::Private && !own(&var.name))
        || module.entry_points.len() != 2
        || !module.overrides.is_empty()
    {
        return Err(Problem::new(
            None,
            "a theme's shader has only functions, constants and private variables: no entry points, bindings or overrides",
        ));
    }
    let large = |ty: &naga::Type| ty.inner.try_size(module.to_ctx()).is_none_or(|size| size > LARGEST);
    if module.types.iter().any(|(_, ty)| large(ty)) {
        return Err(Problem::new(None, format!("a value is larger than {LARGEST} bytes")));
    }
    let info = validate(&module).map_err(|error| {
        let line = error.location(wgsl).map(|place| place.line_number);
        let mut message = error.as_inner().to_string();
        let mut cause = std::error::Error::source(error.as_inner());
        while let Some(why) = cause {
            message = why.to_string();
            cause = why.source();
        }
        Problem::new(at(line), message)
    })?;
    if let Some(span) = unknown(&module, &info) {
        let called = span.to_range().and_then(|span| wgsl.get(span)).and_then(|call| call.split('(').next());
        let what = called.map_or("a function here".to_owned(), |name| format!("`{}`", name.trim()));
        return Err(Problem::new(at(Some(span.location(wgsl).line_number)), format!("Bark cannot draw with {what}")));
    }
    let reach = || Problem::new(None, "an index is written in a way Bark cannot hold to its array");
    let draft = &held(draft, &module, &info).ok_or_else(reach)?;
    let module = parse(&priced(draft, &vec![1; loops])).map_err(|_| reach())?;
    let info = validate(&module).map_err(|_| reach())?;
    if !all_held(&module, &info) {
        return Err(reach());
    }
    // A loop this did not find would run for as long as it liked.
    let Some((most, turns)) = Work::of(&module, &info, loops) else {
        return Err(Problem::new(None, "a loop is written in a way Bark cannot limit"));
    };
    if most > MOST_WORK {
        return Err(Problem::new(
            None,
            format!("too much work for each point: about {most} steps, where {MOST_WORK} may be taken"),
        ));
    }
    // It comes out with more brackets than it went in with, and may have too many now.
    rewritten(&priced(draft, &turns)).ok_or_else(|| Problem::new(None, TOO_DEEP))
}
