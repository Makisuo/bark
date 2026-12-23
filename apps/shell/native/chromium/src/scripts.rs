//! The scripts Bark runs in every page: the media player's, its isolated world's, and blocking's.

use super::*;

/// The binding the media player's script tells the shell through (`media-page.ts`, `engine.ts`).
pub(crate) const MEDIA_BINDING: &str = "__barkMedia";
/// The longest media report the shell is given, as WebKit's pages give it.
pub(crate) const MEDIA_REPORT_LIMIT: usize = 65536;

/// Does `then` at the last of the `parts` calls to what it gives back.
pub(crate) fn once_all(parts: usize, then: Box<dyn FnOnce(i64)>) -> Rc<dyn Fn(i64)> {
    let left = Cell::new(parts);
    let then = Cell::new(Some(then));
    Rc::new(move |id| {
        left.set(left.get().saturating_sub(1));
        if left.get() == 0
            && let Some(then) = then.take()
        {
            then(id)
        }
    })
}

/// Gives a new page `id` the scripts its documents run: the media player's (`media`) with the binding it
/// speaks through, Bark's isolated world's (`isolated`), and blocking's.
///
/// None waits for another's answer, and all are sent before the page goes anywhere (the shell sends it only
/// once it hears `Ready`). Chromium answers a new page only once its first navigation gives it a renderer, but
/// runs what it was sent before that navigation, in order, before the navigation's document. A script sent
/// later, once another was answered or once the navigation started, misses that document. So does a change to
/// blocking's scripts between here and that document: the old ones can be taken out only once Chromium has
/// answered with their identifiers, so the change is in the next document.
///
/// A first document can still come before them: a page made at its address has one already, and a document
/// whose `Cross-Origin-Opener-Policy` gives it another process starts before Chromium moves the page's agent
/// there. So they run at once in the documents the page has too (`runImmediately`), but for a `popup`'s: its own
/// script, before the media player's, is not run again.
pub(crate) fn install_scripts(id: i64, media: Option<String>, isolated: Option<String>, popup: bool) {
    // Chromium puts a binding in a document, and runs a document's scripts, only for an agent that has the
    // page's runtime and page domains on.
    if let Some(media) = media {
        fire_devtools(id, "Runtime.enable", json!({}));
        fire_devtools(id, "Runtime.addBinding", json!({ "name": MEDIA_BINDING }));
        fire_devtools(id, "Page.enable", json!({}));
        // A document that came before the agent told it of no `Page.frameNavigated` (`isolated_contexts`).
        devtools(
            id,
            "Page.getFrameTree",
            json!({}),
            Box::new(|id, tree| {
                if let Ok(tree) = tree
                    && let Some(frame) = tree.pointer("/frameTree/frame/id").and_then(Value::as_str)
                {
                    set_main_frame(id, frame.to_owned())
                }
            }),
        );
        fire_devtools(
            id,
            "Page.addScriptToEvaluateOnNewDocument",
            json!({ "source": media, "runImmediately": !popup }),
        );
        install_isolated(id, isolated, !popup);
    } else {
        // No media script, but the blocking scripts still run in its documents.
        fire_devtools(id, "Page.enable", json!({}));
    }
    install_blocking(id, true);
}

/// The binding Bark's isolated world tells the shell through (`isolated-page.ts`): Chromium gives it to
/// that world alone, so the page's own scripts cannot call it.
pub(crate) const ISOLATED_BINDING: &str = "__barkIsolated";
/// Bark's isolated world in each frame, as both engines name it.
pub(crate) const ISOLATED_WORLD: &str = "bark-isolated";

#[derive(Default)]
struct PageContexts {
    main_frame: Option<String>,
    isolated: HashSet<i64>,
    frames: HashMap<i64, String>,
}

thread_local! {
    /// Each page's execution contexts of Bark's isolated world and frame ids, as Chromium says they
    /// come and go: used to verify both isolated-world and main-frame origin of binding calls.
    static ISOLATED_CONTEXTS: RefCell<HashMap<i64, PageContexts>> = RefCell::default();
}

pub(crate) fn set_main_frame(id: i64, frame_id: String) {
    ISOLATED_CONTEXTS.with_borrow_mut(|contexts| {
        contexts.entry(id).or_default().main_frame = Some(frame_id);
    });
}

pub(crate) fn forget_contexts(id: i64) {
    ISOLATED_CONTEXTS.with_borrow_mut(|contexts| {
        contexts.remove(&id);
    });
}

/// Hears what Chromium says of page `id`'s execution contexts and main frame, to know its isolated world's
/// contexts and which frame each binding call came from.
pub(crate) fn isolated_contexts(id: i64, method: &str, params: &Value) {
    ISOLATED_CONTEXTS.with_borrow_mut(|contexts| match method {
        "Page.frameNavigated" => {
            let frame = &params["frame"];
            if frame.get("parentId").is_none_or(Value::is_null)
                && let Some(frame_id) = frame.get("id").and_then(Value::as_str)
            {
                contexts.entry(id).or_default().main_frame = Some(frame_id.to_owned());
            }
        }
        "Runtime.executionContextCreated" => {
            let context = &params["context"];
            if let Some(made) = context["id"].as_i64() {
                let entry = contexts.entry(id).or_default();
                if let Some(frame_id) = context.pointer("/auxData/frameId").and_then(Value::as_str) {
                    entry.frames.insert(made, frame_id.to_owned());
                }
                if context["name"].as_str() == Some(ISOLATED_WORLD) {
                    entry.isolated.insert(made);
                }
            }
        }
        "Runtime.executionContextDestroyed" => {
            if let (Some(known), Some(gone)) =
                (contexts.get_mut(&id), params["executionContextId"].as_i64())
            {
                known.isolated.remove(&gone);
                known.frames.remove(&gone);
            }
        }
        "Runtime.executionContextsCleared" => {
            if let Some(known) = contexts.get_mut(&id) {
                known.isolated.clear();
                known.frames.clear();
            }
        }
        _ => (),
    })
}

/// Whether the context `called` from is one of page `id`'s isolated world's.
pub(crate) fn in_isolated_world(id: i64, called: Option<i64>) -> bool {
    called.is_some_and(|called| {
        ISOLATED_CONTEXTS.with_borrow(|contexts| {
            contexts
                .get(&id)
                .is_some_and(|known| known.isolated.contains(&called))
        })
    })
}

/// Whether `called` belongs to page `id`'s main frame (`None` when the main frame id is not yet known).
pub(crate) fn is_main_frame_context(id: i64, called: Option<i64>) -> Option<bool> {
    let called = called?;
    ISOLATED_CONTEXTS.with_borrow(|contexts| {
        let known = contexts.get(&id)?;
        let main = known.main_frame.as_deref()?;
        let frame = known.frames.get(&called)?;
        Some(frame == main)
    })
}

/// Gives the page `id` Bark's isolated world in every document from its next on, its script, and the
/// binding that world alone has; `now` puts them in the documents the page has too. Only the page's main
/// target hears it: a cross-origin frame Chromium puts in a process of its own has none of it.
fn install_isolated(id: i64, script: Option<String>, now: bool) {
    let Some(script) = script else {
        return;
    };
    // A click the shell won't answer stays the engine's.
    #[cfg(not(target_os = "macos"))]
    if !hears_presses() {
        return;
    }
    // The page's runtime and page domains are on already (`install_scripts`).
    fire_devtools(
        id,
        "Runtime.addBinding",
        json!({ "name": ISOLATED_BINDING, "executionContextName": ISOLATED_WORLD }),
    );
    fire_devtools(
        id,
        "Page.addScriptToEvaluateOnNewDocument",
        json!({ "source": script, "worldName": ISOLATED_WORLD, "runImmediately": now }),
    );
}

/// What Bark's isolated world said (`isolated-page.ts`): the link under the pointer, a click Bark
/// answers itself (`link-page.ts`), a link a person dropped at the page's edge for Split View
/// (`split-link-page.ts`, which says it from the main frame alone), or whether the document already
/// draws a dark surface (`dark-page.ts`, main frame alone, handled here in Chromium).
pub(crate) fn isolated_said(id: i64, said: &str, main_frame: Option<bool>) {
    if said.len() > MEDIA_REPORT_LIMIT {
        return;
    }
    let Ok(said) = serde_json::from_str::<Value>(said) else {
        return;
    };
    let channel = match said.get("channel").and_then(Value::as_str) {
        Some("link") => "bark:link",
        Some("splitLink") if main_frame != Some(false) => "bark:split-link",
        Some("dark") if main_frame != Some(false) => {
            if let Some(native) = said.pointer("/payload/nativeDark").and_then(Value::as_bool) {
                set_native_dark(id, native);
            }
            return;
        }
        _ => return,
    };
    if let Some(report) = said.get("payload").filter(|report| report.is_object()) {
        emit(
            "Message",
            id,
            json!({ "channel": channel, "payload": report }),
        )
    }
}

/// The scripts every page's documents run for Bark's ad and tracker blocking, in the page's world and in
/// Bark's own (`page-script.ts`), each "" for none: one pair for the process, whichever thread the shell's
/// command came in on.
static BLOCKING_SCRIPTS: std::sync::Mutex<(String, String)> =
    std::sync::Mutex::new((String::new(), String::new()));

/// The world the hiding script runs in: the page's own scripts see none of its rules.
pub(crate) const BLOCKING_WORLD: &str = "Bark blocking";

/// The blocking scripts with the world each runs in, none in the page's and Bark's otherwise, each made to
/// do nothing in a page whose site is one of `paused`.
pub(crate) fn blocking_scripts(paused: &[String]) -> Vec<(String, Option<&'static str>)> {
    let (page, isolated) = BLOCKING_SCRIPTS.lock().map(|held| held.clone()).unwrap_or_default();
    [(page, None), (isolated, Some(BLOCKING_WORLD))]
        .into_iter()
        .filter(|(script, _)| !script.is_empty())
        .map(|(script, world)| (unless_paused(&script, paused), world))
        .collect()
}

/// `script`, run only in a document whose page is on none of the `paused` sites or a site under one, as
/// `blocking::paused` reads them. The page is the top document's, which a frame knows by its ancestors'
/// origins. The sites stay in the script's own scope: the page's scripts can neither read nor change them,
/// and run only after it.
pub(crate) fn unless_paused(script: &str, paused: &[String]) -> String {
    if paused.is_empty() {
        return script.to_owned();
    }
    let sites = serde_json::to_string(paused).unwrap_or_else(|_| "[]".to_owned());
    format!(
        "(() => {{ const paused = {sites}; let where = location; \
         const above = location.ancestorOrigins; \
         try {{ if (above && above.length > 0) where = new URL(above[above.length - 1]); }} catch {{}} \
         const host = where.hostname.toLowerCase().replace(/^\\[|\\]$/g, \"\").replace(/\\.$/, \"\"); \
         if (/^https?:$/.test(where.protocol) && \
           paused.some((site) => host === site || host.endsWith(\".\" + site))) return; \
         {script}\n}})()"
    )
}

/// Gives each page the blocking scripts again where its profile's paused sites are not what its scripts
/// were made for, or every page when `all`.
pub(crate) fn refresh_blocking(all: bool) {
    let ids: Vec<i64> = with(|state| {
        state
            .pages
            .iter()
            .filter(|(_, page)| all || blocking::paused_sites(&page.profile) != page.blocking_paused)
            .map(|(id, _)| *id)
            .collect()
    })
    .unwrap_or_default();
    for id in ids {
        install_blocking(id, false);
    }
}

/// The shell's ad and tracker blocking (`op: "blocking"`): its rules from now on, for every request, and
/// its scripts for every page's next document.
pub(crate) fn set_blocking(cmd: &Value) {
    blocking::set(cmd);
    let scripts = (
        string(cmd, "pageScript").unwrap_or_default(),
        string(cmd, "isolatedScript").unwrap_or_default(),
    );
    let changed = BLOCKING_SCRIPTS
        .lock()
        .map(|mut held| std::mem::replace(&mut *held, scripts.clone()) != scripts)
        .unwrap_or(false);
    refresh_blocking(changed);
}

/// The sites each profile paused blocking on changed, and nothing else (`op: "blockingPaused"`): the pages
/// of those profiles have scripts made for the new sites. The shell reloads the page it paused, which waits
/// for its scripts to change.
pub(crate) fn set_blocking_paused(cmd: &Value) {
    blocking::set_paused(cmd);
    refresh_blocking(false);
}

/// Gives the page `id` the blocking scripts as they are now, made for its profile's paused sites, in place
/// of any it had. The page's agent is on already (`install_scripts`).
///
/// `now` also runs them in the documents the page has, for a new page, whose first document may have started
/// before the scripts are in (`install_scripts`).
pub(crate) fn install_blocking(id: i64, now: bool) {
    // A change under way takes this one up when it is done.
    let busy = with(|state| {
        state.pages.get_mut(&id).map(|page| {
            if page.blocking_busy {
                page.blocking_again = true;
            }
            std::mem::replace(&mut page.blocking_busy, true)
        })
    })
    .flatten();
    if busy != Some(false) {
        return;
    }
    let Some((old, paused)) = with(|state| {
        state.pages.get_mut(&id).map(|page| {
            page.blocking_paused = blocking::paused_sites(&page.profile);
            (std::mem::take(&mut page.blocking_scripts), page.blocking_paused.clone())
        })
    })
    .flatten() else {
        return;
    };
    let scripts = blocking_scripts(&paused);
    let done = move |id: i64, identifiers: Vec<String>| {
        let after = with(|state| {
            state.pages.get_mut(&id).map(|page| {
                page.blocking_scripts = identifiers;
                page.blocking_busy = false;
                let again = std::mem::take(&mut page.blocking_again);
                (again, page.blocking_reload.take(), page.browser.clone())
            })
        })
        .flatten();
        let Some((again, reload, browser)) = after else { return };
        if again {
            // The scripts changed again: the reload waits for those too.
            with(|state| state.pages.get_mut(&id).map(|page| page.blocking_reload = reload));
            install_blocking(id, false);
        } else if reload == Some(true) {
            browser.reload_ignore_cache()
        } else if reload == Some(false) {
            browser.reload()
        }
    };
    // Taken out and put in within one run of messages, which the page does in order; done once each is
    // answered, so a reload held for the change finds the old scripts gone, with none in their place too.
    let added = Rc::new(RefCell::new(Vec::new()));
    let took = added.clone();
    let answered = once_all(old.len() + 1, Box::new(move |id| done(id, took.take())));
    for identifier in old {
        let answered = answered.clone();
        devtools(
            id,
            "Page.removeScriptToEvaluateOnNewDocument",
            json!({ "identifier": identifier }),
            Box::new(move |id, _| answered(id)),
        );
    }
    add_scripts(
        id,
        scripts,
        now,
        Box::new(move |id, identifiers| {
            added.replace(identifiers);
            answered(id)
        }),
    );
}

/// Puts `scripts` in the page's next documents, each in its world, all sent at once and run in this order;
/// then `done` with the identifier of each it took.
pub(crate) fn add_scripts(
    id: i64,
    scripts: Vec<(String, Option<&'static str>)>,
    now: bool,
    done: Box<dyn FnOnce(i64, Vec<String>)>,
) {
    if scripts.is_empty() {
        return done(id, Vec::new());
    }
    let added = Rc::new(RefCell::new(vec![None; scripts.len()]));
    let took = added.clone();
    let answered = once_all(
        scripts.len(),
        Box::new(move |id| done(id, took.take().into_iter().flatten().collect())),
    );
    for (at, (source, world)) in scripts.into_iter().enumerate() {
        let mut params = json!({ "source": source, "runImmediately": now });
        if let Some(world) = world {
            params["worldName"] = json!(world);
        }
        let (added, answered) = (added.clone(), answered.clone());
        devtools(
            id,
            "Page.addScriptToEvaluateOnNewDocument",
            params,
            Box::new(move |id, answer| {
                added.borrow_mut()[at] = answer
                    .ok()
                    .and_then(|value| value.get("identifier").and_then(Value::as_str).map(str::to_owned));
                answered(id)
            }),
        );
    }
}

/// What the media player's script said, as the page's `Message` on the channel it names. The page's own
/// scripts can call the binding too, so the shell decodes what it says before using it.
pub(crate) fn media_said(id: i64, said: &str, main_frame: Option<bool>) {
    if said.len() > MEDIA_REPORT_LIMIT {
        return;
    }
    let Ok(said) = serde_json::from_str::<Value>(said) else {
        return;
    };
    match said.get("channel").and_then(Value::as_str) {
        Some("media") if main_frame != Some(false) => {
            if let Some(report) = said.get("payload").filter(|report| report.is_object()) {
                emit(
                    "Message",
                    id,
                    json!({ "channel": "bark:media", "payload": report }),
                )
            }
        }
        // A frame inside the page: whether it plays something a player is for (`media-page.ts`).
        Some("frameMedia") if main_frame != Some(true) => {
            if let Some(report) = said.get("payload").filter(|report| report.is_object()) {
                emit(
                    "Message",
                    id,
                    json!({ "channel": "bark:frame-media", "payload": report }),
                )
            }
        }
        Some("backToTab") => emit(
            "Message",
            id,
            json!({ "channel": "bark:back-to-tab", "payload": null }),
        ),
        // Whether a frame is heard (`sound.rs`).
        Some("sound") => sound::said(id, said.get("payload")),
        // Widevine failing in a frame (`widevine-page.ts`), for the shell to move the site to WebKit.
        Some("widevine") => {
            if let Some(failure) = said.get("payload").filter(|failure| failure.is_object()) {
                emit(
                    "Message",
                    id,
                    json!({ "channel": "bark:widevine", "payload": failure }),
                )
            }
        }
        _ => {}
    }
}

/// Runs the media player's `call` with `argument` through its script in the page, as a person's press:
/// a page's handler may play, which Chromium lets only a gesture do.
pub(crate) fn media_call(id: i64, call: &str, argument: Value) {
    let expression = format!(
        "(() => {{ const run = window[Symbol.for({})]; if (typeof run === 'function') run({argument}) }})()",
        json!(format!("bark.{call}")),
    );
    devtools(
        id,
        "Runtime.evaluate",
        json!({ "expression": expression, "userGesture": true }),
        Box::new(|_, _| {}),
    );
}

fn finish_session_install(id: i64, cancel_result: Result<Value, String>) {
    let cancels = with(|state| {
        let page = state.pages.get_mut(&id)?;
        page.session_script_installing = false;
        Some(std::mem::take(&mut page.session_script_cancels))
    })
    .flatten()
    .unwrap_or_default();
    for cancel in cancels {
        cancel.answer(cancel_result.clone());
    }
}

/// Installed before the shell sends the switched tab its first address. The
/// script checks both the top-level window and the live origin in its world.
pub(crate) fn prepare_session(id: i64, pending: Pending, source: String) {
    let Some(token) = with(|state| {
        let page = state.pages.get_mut(&id)?;
        page.session_script_gen = page.session_script_gen.wrapping_add(1);
        page.session_script_installing = true;
        Some(page.session_script_gen)
    })
    .flatten() else {
        return pending.answer(Err("Page closed".into()));
    };
    devtools(
        id,
        "Page.enable",
        json!({}),
        Box::new(move |id, result| {
            if result.is_err() {
                finish_session_install(id, Ok(Value::Null));
                return pending.answer(Err("Page scripts unavailable".into()));
            }
            let current = with(|state| state.pages.get(&id).map(|page| page.session_script_gen)).flatten();
            if current != Some(token) {
                finish_session_install(id, Ok(Value::Null));
                return pending.answer(Err("Session script cancelled".into()));
            }
            install_session(id, source, pending, token);
        }),
    );
}

fn install_session(id: i64, source: String, pending: Pending, token: u64) {
    let Some(commits) = with(|state| state.pages.get(&id).map(|page| page.commits)).flatten() else {
        finish_session_install(id, Ok(Value::Null));
        return pending.answer(Err("Page closed".into()));
    };
    add_scripts(
        id,
        vec![(source, Some("bark-tab-storage"))],
        false,
        Box::new(move |id, mut scripts| {
            let Some(script) = scripts.pop() else {
                finish_session_install(id, Ok(Value::Null));
                return pending.answer(Err("Could not prepare tab storage".into()));
            };
            enum Outcome {
                Installed,
                Cancelled,
                Stale,
            }
            let outcome = with(|state| {
                let Some(page) = state.pages.get_mut(&id) else {
                    return Outcome::Stale;
                };
                if page.session_script_gen != token {
                    return Outcome::Cancelled;
                }
                if page.commits != commits || page.session_script.is_some() {
                    return Outcome::Stale;
                }
                page.session_script = Some(script.clone());
                page.session_script_installing = false;
                Outcome::Installed
            })
            .unwrap_or(Outcome::Stale);
            match outcome {
                Outcome::Installed => {
                    finish_session_install(id, Ok(Value::Null));
                    pending.answer(Ok(Value::Null));
                }
                Outcome::Cancelled | Outcome::Stale => {
                    pending.answer(Err(match outcome {
                        Outcome::Cancelled => "Session script cancelled".into(),
                        _ => "Page already navigated".into(),
                    }));
                    let script_for_retry = script.clone();
                    devtools(
                        id,
                        "Page.removeScriptToEvaluateOnNewDocument",
                        json!({ "identifier": script }),
                        Box::new(move |id, result| {
                            if result.is_ok() {
                                finish_session_install(id, Ok(Value::Null));
                            } else {
                                with(|state| {
                                    if let Some(page) = state.pages.get_mut(&id)
                                        && page.session_script.is_none()
                                        && page.commits == commits
                                    {
                                        page.session_script = Some(script_for_retry);
                                    }
                                });
                                finish_session_install(id, Err("Could not cancel tab storage".into()));
                            }
                        }),
                    );
                }
            }
        }),
    );
}

fn finish_session_removal(id: i64, cancel_result: Result<Value, String>) {
    let cancels = with(|state| {
        let page = state.pages.get_mut(&id)?;
        page.session_script_removing = false;
        Some(std::mem::take(&mut page.session_script_cancels))
    })
    .flatten()
    .unwrap_or_default();
    for cancel in cancels {
        cancel.answer(cancel_result.clone());
    }
}

fn remove_session_script(id: i64, script: String) {
    let script_for_retry = script.clone();
    devtools(
        id,
        "Page.removeScriptToEvaluateOnNewDocument",
        json!({ "identifier": script }),
        Box::new(move |id, result| {
            if result.is_ok() {
                finish_session_removal(id, Ok(Value::Null));
            } else {
                with(|state| {
                    if let Some(page) = state.pages.get_mut(&id)
                        && page.session_script.is_none()
                    {
                        page.session_script = Some(script_for_retry);
                    }
                });
                finish_session_removal(id, Err("Could not cancel tab storage".into()));
            }
        }),
    );
}

/// Cancels any pending, in-flight, or installed one-shot session script and acknowledges `pending`
/// only once removal has completed over DevTools (failing if removal fails). Concurrent cancellations
/// share the exact outcome of an in-flight installation or removal.
pub(crate) fn cancel_session_script(id: i64, pending: Pending) {
    enum Action {
        Done,
        Wait,
        Remove(String),
    }
    let mut pending = Some(pending);
    let action = with(|state| {
        let Some(page) = state.pages.get_mut(&id) else {
            return Action::Done;
        };
        page.session_script_gen = page.session_script_gen.wrapping_add(1);
        if let Some((_, abandoned)) = page.preparing_session.take() {
            abandoned.answer(Err("Session script cancelled".into()));
        }
        if let Some(script) = page.session_script.take() {
            page.session_script_removing = true;
            if let Some(waiter) = pending.take() {
                page.session_script_cancels.push(waiter);
            }
            return Action::Remove(script);
        }
        if page.session_script_installing || page.session_script_removing {
            if let Some(waiter) = pending.take() {
                page.session_script_cancels.push(waiter);
            }
            return Action::Wait;
        }
        Action::Done
    })
    .unwrap_or(Action::Done);
    match action {
        Action::Done => {
            if let Some(pending) = pending {
                pending.answer(Ok(Value::Null));
            }
        }
        Action::Wait => {}
        Action::Remove(script) => remove_session_script(id, script),
    }
}

pub(crate) fn discard_session_script(id: i64) {
    let target = with(|state| {
        let page = state.pages.get_mut(&id)?;
        page.session_script_gen = page.session_script_gen.wrapping_add(1);
        let script = page.session_script.take()?;
        page.session_script_removing = true;
        Some(script)
    })
    .flatten();
    if let Some(script) = target {
        remove_session_script(id, script);
    }
}
