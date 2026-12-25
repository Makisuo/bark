//! The DevTools protocol, which the browser process speaks to a page's renderer: a script's value, a picture.

use super::*;

/// Sends the page's renderer a DevTools protocol message, and gives what it answers to `then`, exactly
/// once: an error when the page is gone, or goes before it answers.
pub(crate) fn devtools(id: i64, method: &str, params: Value, then: Answer) {
    devtools_in(id, None, method, params, then)
}

/// Sends a fire-and-forget DevTools protocol message to the page's renderer without allocating an
/// answer closure or tracking an entry in `State::answers`.
pub(crate) fn fire_devtools(id: i64, method: &str, params: Value) {
    fire_devtools_in(id, None, method, params)
}

/// `devtools` in a session of the page's: a frame's or a popup's that Chromium attached the page's agent
/// to (`Target.attachedToTarget`), or none for the page's own.
pub(crate) fn devtools_in(id: i64, session: Option<&str>, method: &str, params: Value, then: Answer) {
    let target = with(|state| {
        let browser = &state.pages.get(&id)?.browser;
        Some((browser.identifier(), browser.host()?))
    })
    .flatten();
    let Some((key, host)) = target else {
        return then(id, Err("The page is gone".into()));
    };
    send_devtools_in(key, id, &host, session, method, params, then);
}

/// `fire_devtools` in a session of the page's, or none for the page's own.
pub(crate) fn fire_devtools_in(id: i64, session: Option<&str>, method: &str, params: Value) {
    let target = with(|state| {
        let browser = &state.pages.get(&id)?.browser;
        browser.host()
    })
    .flatten();
    let Some(host) = target else {
        return;
    };
    let Some(message) = with(|state| {
        state.next_message += 1;
        state.next_message
    }) else {
        return;
    };
    let mut text = json!({ "id": message, "method": method, "params": params });
    if let Some(session) = session {
        text["sessionId"] = session.into();
    }
    let text = text.to_string();
    let _ = host.send_dev_tools_message(Some(text.as_bytes()));
}

/// Sends the browser `key` (the shell's page `id`, or 0 for none) a DevTools protocol message through
/// `host`, and gives what it answers to `then`, exactly once.
pub(crate) fn send_devtools(key: i32, id: i64, host: &BrowserHost, method: &str, params: Value, then: Answer) {
    send_devtools_in(key, id, host, None, method, params, then)
}

pub(crate) fn send_devtools_in(
    key: i32,
    id: i64,
    host: &BrowserHost,
    session: Option<&str>,
    method: &str,
    params: Value,
    then: Answer,
) {
    let Some(message) = with(|state| {
        state.next_message += 1;
        state.next_message
    }) else {
        return then(id, Err("Chromium is gone".into()));
    };
    with(|state| state.answers.insert(message, (key, id, then)));
    let mut text = json!({ "id": message, "method": method, "params": params });
    if let Some(session) = session {
        text["sessionId"] = session.into();
    }
    let text = text.to_string();
    if host.send_dev_tools_message(Some(text.as_bytes())) != 1 {
        let then = with(|state| state.answers.remove(&message)).flatten();
        if let Some((_, id, then)) = then {
            then(id, Err("The page did not take the message".into()));
        }
    }
}

/// Takes, now, every answer the browser `key`'s DevTools agent still owed: what is sent to it after this
/// is another agent's, whose answers are its own.
pub(crate) fn take_answers(key: i32) -> Vec<(i64, Answer)> {
    with(|state| {
        let messages: Vec<i32> = state
            .answers
            .iter()
            .filter(|(_, (at, _, _))| *at == key)
            .map(|(message, _)| *message)
            .collect();
        messages
            .into_iter()
            .filter_map(|message| state.answers.remove(&message))
            .map(|(_, id, then)| (id, then))
            .collect()
    })
    .unwrap_or_default()
}

/// `Target.setAutoAttach` for a page's frames in other processes, each in a session of its own, as agent
/// control attaches them (`AUTO_ATTACH` in `control/pages.ts`). Nothing waits for the debugger: a frame
/// that missed its override for a moment is drawn as it would be in Chrome until told.
pub(crate) fn frames_auto_attach() -> Value {
    json!({
        "autoAttach": true,
        "waitForDebuggerOnStart": false,
        "flatten": true,
        "filter": [{ "type": "iframe", "exclude": false }],
    })
}

/// `Target.setAutoAttach` turned off, which detaches the frames it attached.
pub(crate) fn no_auto_attach() -> Value {
    json!({ "autoAttach": false, "waitForDebuggerOnStart": false })
}

/// Maximum cached `(profile, origin)` entries for `native_dark` across a session.
const DARK_ORIGIN_LIMIT: usize = 512;

/// Whether Blink's `Emulation.setAutoDarkModeOverride` should be active: only when the shell wants the
/// page dark and the document (or its cached origin) is known to paint a light surface.
pub(crate) fn should_dark_override(dark: bool, native_dark: Option<bool>) -> bool {
    dark && native_dark == Some(false)
}

/// Looks up the last settled `native_dark` result for `(profile, origin_of(url))`.
pub(crate) fn cached_native_dark(state: &State, profile: &str, url: &str) -> Option<bool> {
    let origin = origin_of(url)?;
    state.dark_origins.get(&(profile.to_owned(), origin)).copied()
}

/// Remembers `native` for `(profile, origin_of(url))`, clearing the cache if it hits `DARK_ORIGIN_LIMIT`.
pub(crate) fn remember_native_dark(state: &mut State, profile: &str, url: &str, native: bool) {
    let Some(origin) = origin_of(url) else {
        return;
    };
    let key = (profile.to_owned(), origin);
    if state.dark_origins.len() >= DARK_ORIGIN_LIMIT && !state.dark_origins.contains_key(&key) {
        state.dark_origins.clear();
    }
    state.dark_origins.insert(key, native);
}

/// Drops cached `native_dark` origins for a retired profile (such as a closed Private profile).
pub(crate) fn forget_dark_origins(profile: &str) {
    with(|state| {
        state.dark_origins.retain(|(owner, _), _| owner != profile);
    });
}

/// Runtime stays enabled for bindings and execution context identity. When no agent is listening,
/// these events would be discarded by on_dev_tools_event. Recognize only the canonical event prefix.
/// Other encodings and method results must still reach CEF's normal dispatch.
pub(crate) fn unused_runtime_event(bytes: &[u8]) -> bool {
    bytes.starts_with(br#"{"method":"Runtime.consoleAPICalled","#)
        || bytes.starts_with(br#"{"method":"Runtime.exceptionThrown","#)
        || bytes.starts_with(br#"{"method":"Runtime.exceptionRevoked","#)
}

/// Fast byte check for `on_dev_tools_message` when no agent drives the page: skips `serde_json`
/// deserialization on console logs, binding calls, and page events that `frame_event` ignores.
pub(crate) fn is_frame_target_message(bytes: &[u8]) -> bool {
    // A binding payload can be large. Skip the payload for the usual
    // method-first events, falling back to the full search for other layouts.
    if bytes.starts_with(br#"{"method":""#) {
        return bytes.starts_with(br#"{"method":"Target.attachedToTarget""#)
            || bytes.starts_with(br#"{"method":"Target.detachedFromTarget""#);
    }
    fn contains(haystack: &[u8], needle: &[u8]) -> bool {
        haystack.windows(needle.len()).any(|window| window == needle)
    }
    contains(bytes, b"Target.attachedToTarget") || contains(bytes, b"Target.detachedFromTarget")
}

/// Draws the page `id`, or its frame in `session`, dark or not (`Emulation.setAutoDarkModeOverride`).
pub(crate) fn darken(id: i64, session: Option<&str>, dark: bool) {
    let params = if dark { json!({ "enabled": true }) } else { json!({}) };
    if session.is_some() {
        return fire_devtools_in(id, session, "Emulation.setAutoDarkModeOverride", params);
    }
    let then: Answer = Box::new(|id, answer| {
        if let Err(error) = answer {
            eprintln!("Page {id} could not be drawn dark: {error}");
        }
    });
    devtools_in(id, None, "Emulation.setAutoDarkModeOverride", params, then)
}

/// Emulates `prefers-color-scheme: dark` on page `id` (or its frame in `session`), or clears the
/// override so it follows the system's appearance. A site forced dark in Light appearance then uses
/// its own dark theme first instead of Chromium's inversion over its light theme.
pub(crate) fn emulate_color_scheme(id: i64, session: Option<&str>, dark: bool) {
    let features = if dark {
        json!([{ "name": "prefers-color-scheme", "value": "dark" }])
    } else {
        json!([])
    };
    fire_devtools_in(
        id,
        session,
        "Emulation.setEmulatedMedia",
        json!({ "features": features }),
    )
}

/// Applies Chromium's auto dark mode override and cross-process iframe attaching for page `id` from
/// its current `dark` and `native_dark` flags: active only when the shell wants the page dark and
/// the document is known to paint a light surface. Deduplicates against `page.dark_override` so
/// redundant commits never trigger Blink style invalidations.
pub(crate) fn apply_dark_override(id: i64) {
    let driven = driven(id);
    // Whether to turn attaching on or off: on while force-darkened, off otherwise unless an agent
    // drives the page, whose frames it attaches itself.
    let Some((effective, changed, frames, attach)) = with(|state| {
        let page = state.pages.get_mut(&id)?;
        let effective = should_dark_override(page.dark, page.native_dark);
        let changed = page.dark_override != effective;
        page.dark_override = effective;
        let attach = if effective && !page.attaching {
            Some(true)
        } else if !effective && page.attaching && !driven {
            Some(false)
        } else {
            None
        };
        if let Some(on) = attach {
            page.attaching = on;
        }
        Some((
            effective,
            changed,
            page.frames.iter().cloned().collect::<Vec<_>>(),
            attach,
        ))
    })
    .flatten() else {
        return;
    };
    if changed {
        darken(id, None, effective);
        for session in frames {
            emulate_color_scheme(id, Some(&session), effective);
            darken(id, Some(&session), effective);
        }
    }
    // Turned off, Chromium detaches the frames, which are heard going (`frame_event`).
    match attach {
        Some(true) => fire_devtools(id, "Target.setAutoAttach", frames_auto_attach()),
        Some(false) => fire_devtools(id, "Target.setAutoAttach", no_auto_attach()),
        None => {}
    }
}

/// The shell asked to draw page `id` dark or not (`Command::AutoDark`). Emulates dark color scheme
/// so sites with a native dark theme switch to it even in Light appearance, and applies Chromium's
/// auto dark mode override only when the document is known to paint a light surface.
pub(crate) fn set_auto_dark(id: i64, dark: bool) {
    let Some(emulate_changed) = with(|state| {
        let page = state.pages.get_mut(&id)?;
        page.dark = dark;
        let changed = page.emulated_dark != dark;
        page.emulated_dark = dark;
        Some(changed)
    })
    .flatten() else {
        return;
    };
    if emulate_changed {
        emulate_color_scheme(id, None, dark);
    }
    apply_dark_override(id);
}

/// `dark-page.ts` reported whether page `id`'s current document already draws a dark surface.
/// Caches the result for the document's origin and applies or clears Chromium's auto dark mode
/// override when the shell wants the page dark.
pub(crate) fn set_native_dark(id: i64, native: bool) {
    let update = with(|state| {
        let (profile, url, changed, dark) = {
            let page = state.pages.get_mut(&id)?;
            let changed = page.native_dark != Some(native);
            page.native_dark = Some(native);
            (page.profile.clone(), page.url.clone(), changed, page.dark)
        };
        remember_native_dark(state, &profile, &url, native);
        Some(changed && dark)
    })
    .flatten();
    if update == Some(true) {
        apply_dark_override(id);
    }
}

/// Whether the page `id` hears its frames' sessions come and go: Bark has them attached, or some are still
/// attached that it must hear go.
pub(crate) fn hears_frames(id: i64) -> bool {
    with(|state| {
        state
            .pages
            .get(&id)
            .is_some_and(|page| page.attaching || !page.frames.is_empty())
    })
    .unwrap_or(false)
}

/// The page's DevTools agent went: the next has no frames attached and nothing drawn dark, until the
/// shell tells the page again where it is (`AutoDark`, at each commit).
pub(crate) fn frames_gone(key: i32) {
    with(|state| {
        let id = *state.ids.get(&key)?;
        let page = state.pages.get_mut(&id)?;
        page.frames.clear();
        page.attaching = false;
        page.native_dark = None;
        page.emulated_dark = false;
        page.dark_override = false;
        Some(())
    });
}

/// A frame of the page `id` in another process was attached in a session of its own, or detached. A page
/// force-darkened by Chromium has the frame drawn dark too: Chromium gives an embedded document whose
/// color scheme is not its frame element's an opaque backdrop of its own scheme, so a light extension
/// frame over a page drawn dark (1Password's inline menu and notifications) sat on a white box.
pub(crate) fn frame_event(id: i64, event: &Value) {
    let method = event.get("method").and_then(Value::as_str);
    let params = event.get("params");
    let session = params
        .and_then(|params| params.get("sessionId"))
        .and_then(Value::as_str);
    let Some(session) = session.map(str::to_owned) else { return };
    match method {
        Some("Target.attachedToTarget") => {
            let kind = params.and_then(|params| params.pointer("/targetInfo/type"));
            if kind.and_then(Value::as_str) != Some("iframe") {
                return;
            }
            let effective = with(|state| {
                let page = state.pages.get_mut(&id)?;
                page.frames.insert(session.clone());
                Some(should_dark_override(page.dark, page.native_dark))
            })
            .flatten();
            if effective == Some(true) {
                emulate_color_scheme(id, Some(&session), true);
                darken(id, Some(&session), true);
                // Its own frames in other processes are attached through it.
                fire_devtools_in(id, Some(&session), "Target.setAutoAttach", frames_auto_attach());
            }
        }
        Some("Target.detachedFromTarget") => {
            with(|state| {
                if let Some(page) = state.pages.get_mut(&id) {
                    page.frames.remove(&session);
                }
            });
        }
        _ => {}
    }
}

/// What `Runtime.evaluate` gave: the value, or the exception the script threw.
pub(crate) fn evaluated(result: Result<Value, String>) -> Result<Value, String> {
    let result = result?;
    if let Some(details) = result.get("exceptionDetails") {
        let text = details
            .pointer("/exception/description")
            .or_else(|| details.get("text"))
            .and_then(Value::as_str)
            .unwrap_or("Script failed");
        return Err(text.to_owned());
    }
    Ok(result
        .pointer("/result/value")
        .cloned()
        .unwrap_or(Value::Null))
}

/// Runs a script in the page's main world, or in the isolated world the shell numbers `world`, which is
/// made in the page's document the first time it is asked for.
pub(crate) fn script(
    id: i64,
    serial: i64,
    code: String,
    world: Option<i64>,
    gesture: bool,
    await_promise: bool,
    frames: bool,
) {
    let wait = gesture || await_promise;
    let pending = Rc::new(Pending::new(serial));
    if frames {
        return script_in_frames(id, code, gesture, pending);
    }
    let run = move |id: i64, context: Option<i64>, pending: Rc<Pending>| {
        let mut params = json!({
            "expression": code,
            "returnByValue": true,
            "userGesture": gesture,
            "awaitPromise": wait,
        });
        if let Some(context) = context {
            params["contextId"] = context.into();
        }
        devtools(
            id,
            "Runtime.evaluate",
            params,
            Box::new(move |_, result| pending.answer(evaluated(result))),
        );
    };
    let Some(world) = world else {
        return run(id, None, pending);
    };
    if let Some(context) = with(|state| {
        state
            .pages
            .get(&id)
            .and_then(|page| page.worlds.get(&world).copied())
    })
    .flatten()
    {
        return run(id, Some(context), pending);
    }
    // The world is of this document: one made as another commits is used once and not kept.
    let commits = with(|state| state.pages.get(&id).map(|page| page.commits)).flatten();
    devtools(
        id,
        "Page.getFrameTree",
        json!({}),
        Box::new(move |id, tree| {
            let Some(frame) = tree
                .ok()
                .and_then(|tree| tree.pointer("/frameTree/frame/id").cloned())
            else {
                return pending.answer(Err("The page has no frame".into()));
            };
            devtools(
                id,
                "Page.createIsolatedWorld",
                json!({ "frameId": frame, "worldName": format!("bark-{world}") }),
                Box::new(move |id, made| {
                    let Some(context) = made
                        .ok()
                        .and_then(|made| made.get("executionContextId").and_then(Value::as_i64))
                    else {
                        return pending.answer(Err("Chromium made no isolated world".into()));
                    };
                    with(|state| {
                        state
                            .pages
                            .get_mut(&id)
                            .filter(|page| Some(page.commits) == commits)
                            .map(|page| page.worlds.insert(world, context))
                    });
                    run(id, Some(context), pending);
                }),
            );
        }),
    );
}

/// Runs `code`, an expression, in every frame of the page in its process, each in an isolated world of
/// Bark's own (the page's scripts can neither call it nor see what it keeps, and Chromium gives a frame the
/// same world each time it is named), as if the person had clicked only with `gesture`: a pause gives no
/// frame the activation a popup or a play needs. Answers a list, one result a frame, or
/// `null` where it could not run. A frame of another site in a process of its own is not in the page's
/// frame tree, and is not reached.
pub(crate) fn script_in_frames(id: i64, code: String, gesture: bool, pending: Rc<Pending>) {
    devtools(
        id,
        "Page.getFrameTree",
        json!({}),
        Box::new(move |id, tree| {
            let mut frames = Vec::new();
            if let Some(root) = tree.ok().as_ref().and_then(|tree| tree.get("frameTree")) {
                collect_frames(root, &mut frames);
            }
            if frames.is_empty() {
                return pending.answer(Ok(json!([])));
            }
            let results = Rc::new(RefCell::new(vec![Value::Null; frames.len()]));
            let left = Rc::new(Cell::new(frames.len()));
            for (index, frame) in frames.into_iter().enumerate() {
                let (results, left, pending, code) =
                    (results.clone(), left.clone(), pending.clone(), code.clone());
                let done = move |value: Value| {
                    results.borrow_mut()[index] = value;
                    left.set(left.get() - 1);
                    if left.get() == 0 {
                        pending.answer(Ok(Value::Array(results.take())));
                    }
                };
                devtools(
                    id,
                    "Page.createIsolatedWorld",
                    json!({ "frameId": frame, "worldName": "bark-frames" }),
                    Box::new(move |id, made| {
                        let Some(context) = made
                            .ok()
                            .and_then(|made| made.get("executionContextId").and_then(Value::as_i64))
                        else {
                            return done(Value::Null);
                        };
                        devtools(
                            id,
                            "Runtime.evaluate",
                            json!({
                                "expression": code,
                                "contextId": context,
                                "returnByValue": true,
                                "userGesture": gesture,
                                "awaitPromise": true,
                            }),
                            Box::new(move |_, result| done(evaluated(result).unwrap_or(Value::Null))),
                        );
                    }),
                );
            }
        }),
    );
}

/// The ids of `node`'s frame and of every frame inside it, from `Page.getFrameTree`.
pub(crate) fn collect_frames(node: &Value, out: &mut Vec<Value>) {
    if let Some(frame) = node.pointer("/frame/id") {
        out.push(frame.clone());
    }
    for child in node.get("childFrames").and_then(Value::as_array).into_iter().flatten() {
        collect_frames(child, out);
    }
}

/// A picture of the page as base64: a PNG, or a JPEG no wider than `max_width` pixels when one is given.
///
/// The page takes one at a time, the next once Chromium answered the last. For a clip, Chromium emulates
/// a viewport over the page and, when the picture is taken, puts back the emulation it found: a picture
/// asked while another is taken (a tab's snapshot after each load stops, and as it hides) finds the
/// other's, and puts that back last. The page is then drawn moved down by as much as it is scrolled, with
/// nothing above, until it reloads.
/// Captures the page's viewport as a base64-encoded PNG for in-process window compositing
/// (`Handoff.swift` when Screen Recording permission is unavailable). It lives for one restart, which waits
/// for it: encoded for speed, not size.
pub(crate) fn capture_png(id: i64, then: Box<dyn FnOnce(Option<String>)>) {
    devtools(
        id,
        "Page.captureScreenshot",
        json!({ "format": "png", "optimizeForSpeed": true }),
        Box::new(move |_, result| {
            let png = result
                .ok()
                .and_then(|shot| shot.get("data").and_then(Value::as_str).map(str::to_owned));
            then(png);
        }),
    );
}

pub(crate) fn capture(id: i64, serial: i64, max_width: Option<f64>) {
    let pending = Rc::new(Pending::new(serial));
    let now = with(|state| {
        let Some(page) = state.pages.get_mut(&id) else {
            return Some(pending.clone());
        };
        match &mut page.captures {
            Some(queue) => {
                queue.push_back((pending.clone(), max_width));
                None
            }
            None => {
                page.captures = Some(VecDeque::new());
                Some(pending.clone())
            }
        }
    })
    .flatten();
    if let Some(pending) = now {
        take_picture(id, pending, max_width)
    }
}

/// The page's picture was taken, or failed: it takes the next it was asked for, or none.
pub(crate) fn captured(id: i64) {
    let next = with(|state| {
        let page = state.pages.get_mut(&id)?;
        let next = page.captures.as_mut()?.pop_front();
        if next.is_none() {
            page.captures = None;
        }
        next
    })
    .flatten();
    if let Some((pending, max_width)) = next {
        take_picture(id, pending, max_width)
    }
}

pub(crate) fn take_picture(id: i64, pending: Rc<Pending>, max_width: Option<f64>) {
    // The next picture is taken once this one is answered, or let go unanswered.
    let done = Rc::new(Then::new(move || {
        // SAFETY: plain values, on the main thread, where Chromium answers.
        #[cfg(target_os = "macos")]
        unsafe {
            crate::macos::bark_chromium_picture(id, true)
        };
        captured(id)
    }));
    let shot = move |id: i64, params: Value, pending: Rc<Pending>| {
        let done = done.clone();
        // SAFETY: plain values, on the main thread, where Chromium answers.
        #[cfg(target_os = "macos")]
        unsafe {
            crate::macos::bark_chromium_picture(id, false)
        };
        devtools(
            id,
            "Page.captureScreenshot",
            params,
            Box::new(move |_, result| {
                pending.answer(result.map(|shot| shot.get("data").cloned().unwrap_or(Value::Null)));
                done.run();
            }),
        )
    };
    let Some(max_width) = max_width.filter(|width| *width > 0.) else {
        return shot(id, json!({ "format": "png" }), pending);
    };
    devtools(
        id,
        "Page.getLayoutMetrics",
        json!({}),
        Box::new(move |id, metrics| {
            let metrics = metrics.unwrap_or_default();
            let viewport = metrics
                .get("cssVisualViewport")
                .cloned()
                .unwrap_or_default();
            let number = |key: &str| viewport.get(key).and_then(Value::as_f64).unwrap_or(0.);
            let (width, height) = (number("clientWidth"), number("clientHeight"));
            if width <= 0. || height <= 0. {
                return shot(id, json!({ "format": "jpeg" }), pending);
            }
            // A small page is never enlarged for a snapshot.
            let scale = (max_width / width).min(1.);
            shot(
                id,
                json!({
                    "format": "jpeg",
                    "quality": 80,
                    "clip": {
                        "x": number("pageX"), "y": number("pageY"),
                        "width": width, "height": height, "scale": scale,
                    },
                }),
                pending,
            )
        }),
    );
}
