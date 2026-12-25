//! Agent control of a page: watching it, its dialogs, and the protocol messages agents send it.

use super::*;

/// A page's dialog that waits for the agent driving it, unshown (`agent_dialog`).
// Only the macOS dialog handler (`BarkDialogs`) uses it: Chromium shows its own dialogs elsewhere.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) struct AgentDialog {
    pub(crate) kind: String,
    pub(crate) origin: String,
    pub(crate) message: String,
    pub(crate) fill: String,
    pub(crate) callback: JsdialogCallback,
}

thread_local! {
    /// The pages an agent drives (`watch`), each with the dialogs that wait for it.
    static DRIVEN: RefCell<HashMap<i64, Vec<AgentDialog>>> = RefCell::new(HashMap::new());
}

pub(crate) fn driven(id: i64) -> bool {
    DRIVEN.with(|driven| driven.borrow().contains_key(&id))
}

pub(crate) fn forget(id: i64) {
    DRIVEN.with(|driven| {
        driven.borrow_mut().remove(&id);
    });
}

/// Agent control's requests of a page (`engine/chromium/devtools.ts`), which speak the page's own DevTools
/// protocol: `protocol` sends a command, in a session of the page's or its own, and answers what Chromium
/// answered; `watch` starts or stops the page's events coming back on the line (`Protocol`), and its
/// dialogs waiting for the agent.
/// Agent control's request `action` of the page `id`, with its fields in `cmd`, as the agent gave them.
pub(crate) fn agent(id: i64, serial: Option<i64>, action: &str, cmd: &Value) {
    match action {
        "watch" => {
            watch(id, cmd.get("value").and_then(Value::as_bool) == Some(true));
            if let Some(serial) = serial {
                reply(serial, Ok(Value::Null))
            }
        }
        "protocol" => {
            let Some(serial) = serial else { return };
            let pending = Pending::new(serial);
            let Some(method) = string(cmd, "method") else {
                return pending.answer(Err("A protocol command names its method".into()));
            };
            let params = string(cmd, "params")
                .and_then(|params| serde_json::from_str::<Value>(&params).ok())
                .filter(Value::is_object)
                .unwrap_or_else(|| json!({}));
            // The page's dialog is answered where it waits (`agent_dialog`), in whichever frame's session.
            let waiting = (method == "Page.handleJavaScriptDialog")
                .then(|| answer_agent_dialog(id))
                .flatten();
            if let Some(waiting) = waiting {
                let accept = params.get("accept").and_then(Value::as_bool) == Some(true);
                let text = params
                    .get("promptText")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                waiting
                    .callback
                    .cont(accept.into(), Some(&CefString::from(text)));
                return pending.answer(Ok(json!({})));
            }
            let session = string(cmd, "session");
            devtools_in(
                id,
                session.as_deref(),
                &method,
                params,
                Box::new(move |_, result| pending.answer(result)),
            );
        }
        action => {
            if let Some(serial) = serial {
                reply(
                    serial,
                    Err(format!("Chromium pages do not do {action} for agents")),
                )
            }
        }
    }
}

/// An agent starts or stops driving the page. Letting go undoes what agent control turned on in the
/// page's session, which the shell's own requests share (its frames' sessions, focus emulation), and shows
/// the dialogs that waited for it.
pub(crate) fn watch(id: i64, on: bool) {
    // SAFETY: called on the main thread, as every command is, with the page's id by value.
    #[cfg(target_os = "macos")]
    unsafe {
        bark_chromium_driven(id, on)
    };
    if on {
        DRIVEN.with(|driven| {
            driven.borrow_mut().entry(id).or_default();
        });
        // Frames Bark attached already would not be announced to the agent, whose own
        // `Target.setAutoAttach` follows: turned off, Chromium detaches them, and announces each again then.
        let attached = with(|state| state.pages.get(&id).is_some_and(|page| page.attaching))
            .unwrap_or(false);
        if attached {
            fire_devtools(id, "Target.setAutoAttach", no_auto_attach());
        }
        return;
    }
    let Some(waiting) = DRIVEN.with(|driven| driven.borrow_mut().remove(&id)) else {
        return;
    };
    // A force-darkened page keeps its frames attached, which it draws dark too (`frame_event`).
    let dark = with(|state| {
        let page = state.pages.get_mut(&id)?;
        let effective = should_dark_override(page.dark, page.native_dark);
        page.attaching = effective;
        Some(effective)
    })
    .flatten()
    .unwrap_or(false);
    let attach = if dark {
        frames_auto_attach()
    } else {
        no_auto_attach()
    };
    fire_devtools(id, "Target.setAutoAttach", attach);
    fire_devtools(
        id,
        "Emulation.setFocusEmulationEnabled",
        json!({ "enabled": false }),
    );
    for each in waiting {
        // Chromium shows its own dialogs there, and none waits for an agent: one that did is dismissed.
        #[cfg(not(target_os = "macos"))]
        each.callback.cont(0, None);
        #[cfg(target_os = "macos")]
        dialog(
            id,
            &each.kind,
            &each.origin,
            &each.message,
            &each.fill,
            each.callback,
        );
    }
}

/// Keeps the dialog of a page an agent drives from showing: Chromium tells the agent of it
/// (`Page.javascriptDialogOpening`), which answers it (`Page.handleJavaScriptDialog`), and it shows as any
/// other once the agent lets go first. `false` when no agent drives the page.
// Only the macOS dialog handler (`BarkDialogs`) uses it: Chromium shows its own dialogs elsewhere.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn agent_dialog(
    id: i64,
    kind: &str,
    origin: &str,
    message: &str,
    fill: &str,
    callback: &JsdialogCallback,
) -> bool {
    DRIVEN.with(|driven| {
        let mut driven = driven.borrow_mut();
        let Some(waiting) = driven.get_mut(&id) else {
            return false;
        };
        waiting.push(AgentDialog {
            kind: kind.to_owned(),
            origin: origin.to_owned(),
            message: message.to_owned(),
            fill: fill.to_owned(),
            callback: callback.clone(),
        });
        true
    })
}

/// The dialog that has waited longest for the agent driving page `id`, taken to be answered. The agent
/// answers it here rather than through Chromium's own `Page.handleJavaScriptDialog`, which would answer
/// the page apart from the callback CEF holds, and leave that to answer it twice.
pub(crate) fn answer_agent_dialog(id: i64) -> Option<AgentDialog> {
    DRIVEN.with(|driven| {
        let mut driven = driven.borrow_mut();
        let waiting = driven.get_mut(&id)?;
        (!waiting.is_empty()).then(|| waiting.remove(0))
    })
}

/// The dialogs that waited for the agent driving page `id` are over: Chromium took them away with the
/// page's.
// Only the macOS dialog handler (`BarkDialogs`) uses it: Chromium shows its own dialogs elsewhere.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn forget_agent_dialogs(id: i64) {
    DRIVEN.with(|driven| {
        if let Some(waiting) = driven.borrow_mut().get_mut(&id) {
            waiting.clear()
        }
    });
}

/// What a driven page's DevTools agent said that the observer's parsed calls leave out (`protocol_message`).
#[derive(Debug, PartialEq)]
pub(crate) enum Said {
    /// An event, as the shell hears it (`Protocol` in `transport.ts`): its method, its parameters and the
    /// session it is from.
    Event(Value),
    /// The answer to a message sent in a session of the page's (a frame's, a popup's), which CEF passes
    /// on only whole.
    Answer(i32, Result<Value, String>),
}

/// What a message from a driven page's DevTools agent is to the shell: an event, the answer to a message
/// sent in a session, or nothing (an answer in the page's own session, which CEF gives parsed, and what
/// agent control never reads and a page says often: its console, the media player's binding).
pub(crate) fn protocol_message(message: &[u8]) -> Option<Said> {
    let message = serde_json::from_slice::<Value>(message).ok()?;
    let session = message.get("sessionId").and_then(Value::as_str);
    if let Some(id) = message.get("id").and_then(Value::as_i64) {
        session?;
        let answer = match message.get("error") {
            Some(error) => Err(failure(error)),
            None => Ok(message.get("result").cloned().unwrap_or_else(|| json!({}))),
        };
        return Some(Said::Answer(i32::try_from(id).ok()?, answer));
    }
    let method = message.get("method").and_then(Value::as_str)?;
    if QUIET_EVENTS.contains(&method) {
        return None;
    }
    let mut event = json!({
        "method": method,
        "params": message.get("params").cloned().unwrap_or_else(|| json!({})),
    });
    if let Some(session) = session {
        event["sessionId"] = session.into();
    }
    Some(Said::Event(event))
}

/// What the DevTools protocol said of a message that failed.
pub(crate) fn failure(error: &Value) -> String {
    error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("DevTools method failed")
        .to_owned()
}

/// Gives the answer to DevTools message `message` to what waits for it, when it came from the browser
/// `key` the message went to.
pub(crate) fn settle(key: i32, message: i32, answer: Result<Value, String>) {
    // An answer counts only from the browser its message went to.
    let then = with(|state| match state.answers.get(&message) {
        Some((at, _, _)) if *at == key => state.answers.remove(&message),
        _ => None,
    })
    .flatten();
    let Some((_, id, then)) = then else { return };
    // Answered outside CEF's call, so what follows may send the page another message.
    later(0, Box::new(move || then(id, answer)));
}

/// The events of a driven page that never reach the shell.
pub(crate) const QUIET_EVENTS: [&str; 3] = [
    "Runtime.consoleAPICalled",
    "Runtime.bindingCalled",
    "Runtime.exceptionThrown",
];
