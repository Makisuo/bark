//! The shell's commands and requests to Chromium's pages, decoded strictly (`transport.ts` has them as
//! schemas). A command is read once, into `Envelope`: every field it needs is there and of its kind, or it
//! is no command, and `DecodeError` says why, which the caller says back to the shell. Nothing is read as
//! a default for a field that is missing: a page 0, an empty address.
//!
//! What the shell sends is `native/chromium/tests/commands.ndjson`, written by `commands.test.ts` from
//! the schemas: the tests below decode every line of it, so a field renamed on one side fails here.
//!
//! This decodes `serde_json`'s `Value` by hand, rather than with `serde`'s derive: the Rune host builds this
//! crate with `--locked` against its own `Cargo.lock`, which a new dependency would change.

use serde_json::{Map, Value};
use std::fmt;

/// A command as the shell sent it: who it is for, the request it answers when it is one, and what it asks.
/// `raw` is the whole line, for what goes on as it came: an agent's protocol message, an extensions request
/// Bark's build of CEF reads itself, the rules of blocking.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Envelope {
    pub(crate) id: i64,
    pub(crate) serial: Option<i64>,
    /// The folder Chromium keeps its data in, which every command names (`fields` in `engine.ts`).
    pub(crate) root: String,
    pub(crate) command: Command,
    pub(crate) raw: Value,
}

/// A profile and its store: `None` for one kept in memory.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Profile {
    pub(crate) profile: String,
    pub(crate) store: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Command {
    /// A page to make, with the scripts it runs in every document and whether it is an extension's popup,
    /// which is no tab.
    Create {
        profile: Profile,
        media_script: Option<String>,
        isolated_script: Option<String>,
        popup: bool,
    },
    /// What Swift (or the desktop host) does itself for a page (its frame, whether it shows, its corners,
    /// its background) and a smoke run's presses: nothing of Chromium's.
    Host,
    Navigate {
        url: String,
        offset: Option<i64>,
    },
    Reload {
        from_origin: bool,
    },
    Stop,
    Focus,
    Print,
    DevTools {
        inspect: Option<(i32, i32)>,
    },
    TryClose,
    Dispose {
        unload: bool,
    },
    Hang {
        kill: bool,
    },
    Zoom {
        factor: f64,
    },
    Mute {
        muted: bool,
    },
    AutoDark {
        dark: bool,
    },
    MayFreeze {
        may: bool,
    },
    Find {
        text: String,
        backwards: bool,
        request: i64,
    },
    StopFind {
        clear: bool,
    },
    Popup {
        url: String,
    },
    MediaAction {
        action: String,
    },
    MediaSeek {
        seconds: f64,
    },
    /// Agent control's request: its `action`, and the rest of its fields in `raw`.
    Agent {
        action: String,
    },
    Retire {
        profile: String,
    },
    /// The shell's answer to a question a page asked (`serial` is the question's).
    Answer(Answer),
    Download {
        profile: Profile,
        url: String,
    },
    DownloadTo {
        download: i64,
        path: String,
    },
    DownloadPause {
        download: i64,
    },
    DownloadResume {
        download: i64,
    },
    DownloadCancel {
        download: i64,
    },
    /// Blocking's rules, in `raw` (`blocking.rs` reads them).
    Blocking,
    BlockingPaused,
    Script {
        code: String,
        world: Option<i64>,
        gesture: bool,
        await_promise: bool,
        next_document: bool,
        frames: bool,
    },
    Cookies {
        profile: Profile,
    },
    /// The cookies to set are in `raw` (`cookie_of` reads each).
    SetCookies {
        profile: Profile,
        count: usize,
    },
    Clear {
        profile: Profile,
        origin: Option<String>,
        cache: bool,
    },
    Capture {
        max_width: Option<f64>,
    },
    Extensions {
        profile: Profile,
        action: Extensions,
    },
    /// The sites that may show notifications in a profile, and those that may not (`notices.rs`).
    NotificationSites {
        profile: String,
        allowed: Vec<String>,
        blocked: Vec<String>,
    },
    /// What the menus of the profile's pages add, under a submenu named `label`.
    PageMenu {
        profile: String,
        label: String,
        items: Vec<MenuEntry>,
    },
    /// What the shell may send any engine's pages that Chromium's do not do: answered as not done when it
    /// is a request, as before.
    Unsupported {
        op: String,
    },
}

/// An item of a page's menu that is the shell's: it hears `key` once it is picked.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct MenuEntry {
    pub(crate) key: i64,
    pub(crate) label: String,
    pub(crate) context: MenuContext,
}

/// What is under the pointer where an item shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MenuContext {
    Page,
    Link,
    Selection,
    Image,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Answer {
    Credentials {
        serial: i64,
        username: Option<String>,
        password: Option<String>,
    },
    /// The place of the certificate to send in the list the page was asked with, or none.
    Certificate { serial: i64, index: Option<i64> },
    /// `trust`, `external`, `permission` and `leave`: whether the page may.
    Allow {
        op: Allowing,
        serial: i64,
        value: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Allowing {
    Trust,
    External,
    Permission,
    Leave,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Extensions {
    Reconcile,
    List,
    Load { path: String },
    Remove { extension: String },
    Enable { extension: String, enabled: bool },
    Run { extension: String, page: i64 },
    State { extension: String, page: i64 },
}

/// Why a line is no command, as the shell is told.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DecodeError {
    /// The command's `op`, where it had one.
    pub(crate) op: Option<String>,
    pub(crate) id: Option<i64>,
    pub(crate) serial: Option<i64>,
    pub(crate) reason: String,
}

impl fmt::Display for DecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.op {
            Some(op) => write!(
                f,
                "Chromium could not read the shell's {op} command: {}",
                self.reason
            ),
            None => write!(
                f,
                "Chromium could not read the shell's command: {}",
                self.reason
            ),
        }
    }
}

/// The fields of a command, read strictly: a field that is required is there, and every field there is
/// of its kind. `null` is a field that is not there, as JSON from the shell writes `undefined` as nothing.
struct Fields<'a> {
    map: &'a Map<String, Value>,
}

type Read<T> = Result<T, String>;

impl<'a> Fields<'a> {
    fn get(&self, key: &str) -> Option<&'a Value> {
        self.map.get(key).filter(|value| !value.is_null())
    }

    fn required<T>(&self, key: &str, kind: &str, read: impl Fn(&'a Value) -> Option<T>) -> Read<T> {
        let value = self.get(key).ok_or_else(|| format!("`{key}` is missing"))?;
        read(value).ok_or_else(|| format!("`{key}` is not {kind}"))
    }

    fn optional<T>(
        &self,
        key: &str,
        kind: &str,
        read: impl Fn(&'a Value) -> Option<T>,
    ) -> Read<Option<T>> {
        self.get(key)
            .map(|value| read(value).ok_or_else(|| format!("`{key}` is not {kind}")))
            .transpose()
    }

    fn string(&self, key: &str) -> Read<String> {
        self.required(key, "a string", |value| value.as_str().map(str::to_owned))
    }
    fn opt_string(&self, key: &str) -> Read<Option<String>> {
        self.optional(key, "a string", |value| value.as_str().map(str::to_owned))
    }
    fn int(&self, key: &str) -> Read<i64> {
        self.required(key, "an integer", Value::as_i64)
    }
    fn opt_int(&self, key: &str) -> Read<Option<i64>> {
        self.optional(key, "an integer", Value::as_i64)
    }
    fn number(&self, key: &str) -> Read<f64> {
        self.required(key, "a number", Value::as_f64)
    }
    fn opt_number(&self, key: &str) -> Read<Option<f64>> {
        self.optional(key, "a number", Value::as_f64)
    }
    fn boolean(&self, key: &str) -> Read<bool> {
        self.required(key, "a boolean", Value::as_bool)
    }
    /// A flag the shell leaves out when it is off.
    fn flag(&self, key: &str) -> Read<bool> {
        Ok(self
            .optional(key, "a boolean", Value::as_bool)?
            .unwrap_or(false))
    }
    fn array(&self, key: &str) -> Read<&'a Vec<Value>> {
        self.required(key, "an array", Value::as_array)
    }
    fn object(&self, key: &str) -> Read<&'a Map<String, Value>> {
        self.required(key, "an object", Value::as_object)
    }
    fn names(&self, key: &str) -> Read<Vec<String>> {
        self.required(key, "a list of strings", |value| {
            let names = value.as_array()?.iter();
            names.map(|name| name.as_str().map(str::to_owned)).collect()
        })
    }
    fn strings(&self, key: &str) -> Read<()> {
        self.optional(key, "a list of strings", |value| {
            value.as_array()?.iter().all(Value::is_string).then_some(())
        })
        .map(|_| ())
    }
    /// The profile and its store, which the shell always names, `null` for a store kept in memory.
    fn profile(&self) -> Read<Profile> {
        if !self.map.contains_key("store") {
            return Err("`store` is missing".into());
        }
        Ok(Profile {
            profile: self.string("profile")?,
            store: self.opt_string("store")?,
        })
    }
}

/// Reads a line the shell sent Chromium's pages, as Swift hands it on (`command` in `macos.rs`).
#[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
pub(crate) fn decode(text: &str) -> Result<Envelope, DecodeError> {
    let raw: Value = serde_json::from_str(text).map_err(|error| DecodeError {
        op: None,
        id: None,
        serial: None,
        reason: format!("it is not JSON ({error})"),
    })?;
    decode_value(raw)
}

/// Reads a command the shell sent, already read as JSON.
pub(crate) fn decode_value(raw: Value) -> Result<Envelope, DecodeError> {
    let Some(map) = raw.as_object() else {
        return Err(DecodeError {
            op: None,
            id: None,
            serial: None,
            reason: "it is not an object".into(),
        });
    };
    let fields = Fields { map };
    // What the error can say of the line, read as far as it reads.
    let op = map.get("op").and_then(Value::as_str).map(str::to_owned);
    let id = map.get("id").and_then(Value::as_i64);
    let serial = map.get("serial").and_then(Value::as_i64);
    let failed = |reason: String| DecodeError {
        op: op.clone(),
        id,
        serial,
        reason,
    };
    let envelope = (|| -> Read<(i64, Option<i64>, String, Command)> {
        let op = fields.string("op")?;
        let id = fields.int("id")?;
        let serial = fields.opt_int("serial")?;
        let root = fields.string("root")?;
        let command = command(&op, &fields)?;
        Ok((id, serial, root, command))
    })()
    .map_err(failed)?;
    let (id, serial, root, command) = envelope;
    Ok(Envelope {
        id,
        serial,
        root,
        command,
        raw,
    })
}

fn command(op: &str, f: &Fields) -> Read<Command> {
    Ok(match op {
        "create" => {
            f.flag("extensionTab")?;
            Command::Create {
                profile: f.profile()?,
                media_script: f.opt_string("mediaScript")?,
                isolated_script: f.opt_string("isolatedScript")?,
                popup: f.flag("popup")?,
            }
        }
        "bounds" => {
            let rect = f.object("rect")?;
            let rect = Fields { map: rect };
            for key in ["x", "y", "width", "height"] {
                rect.number(key)?;
            }
            Command::Host
        }
        "visible" => {
            f.boolean("value")?;
            Command::Host
        }
        "radius" => {
            f.number("value")?;
            Command::Host
        }
        "background" => {
            f.string("value")?;
            Command::Host
        }
        // A smoke run's press and move, which Swift makes itself (`testClick` in `Pages.swift`).
        "testClick" | "testMove" => Command::Host,
        "navigate" => {
            f.opt_string("state")?;
            Command::Navigate {
                url: f.string("url")?,
                offset: f.opt_int("offset")?,
            }
        }
        "reload" => Command::Reload {
            from_origin: f.flag("fromOrigin")?,
        },
        "stop" => Command::Stop,
        "focus" => Command::Focus,
        "print" => Command::Print,
        "devtools" => Command::DevTools {
            inspect: if f.get("inspect").is_some() {
                let point = Fields {
                    map: f.object("inspect")?,
                };
                Some((
                    point.number("x")?.round() as i32,
                    point.number("y")?.round() as i32,
                ))
            } else {
                None
            },
        },
        "tryClose" => Command::TryClose,
        "dispose" => Command::Dispose {
            unload: f.flag("unload")?,
        },
        "hang" => Command::Hang {
            kill: f.boolean("kill")?,
        },
        "zoom" => Command::Zoom {
            factor: f.number("value")?,
        },
        "mute" => Command::Mute {
            muted: f.boolean("value")?,
        },
        "autoDark" => Command::AutoDark {
            dark: f.boolean("value")?,
        },
        "mayFreeze" => Command::MayFreeze {
            may: f.boolean("value")?,
        },
        "find" => Command::Find {
            text: f.string("text")?,
            backwards: f.boolean("backwards")?,
            request: f.int("request")?,
        },
        "stopFind" => Command::StopFind {
            clear: f.boolean("clear")?,
        },
        "popup" => Command::Popup {
            url: f.string("url")?,
        },
        "mediaAction" => {
            let action = f.string("value")?;
            if !["play", "pause", "previoustrack", "nexttrack"].contains(&action.as_str()) {
                return Err(format!("`value` is no media action: {action}"));
            }
            Command::MediaAction { action }
        }
        "mediaSeek" => Command::MediaSeek {
            seconds: f.number("value")?,
        },
        "agent" => Command::Agent {
            action: f.string("action")?,
        },
        "retire" => Command::Retire {
            profile: f.string("profile")?,
        },
        "credentials" => Command::Answer(Answer::Credentials {
            serial: f.int("serial")?,
            username: f.opt_string("username")?,
            password: f.opt_string("password")?,
        }),
        "clientCertificate" => Command::Answer(Answer::Certificate {
            serial: f.int("serial")?,
            index: f.opt_int("index")?,
        }),
        "trust" | "external" | "permission" | "leave" => Command::Answer(Answer::Allow {
            op: match op {
                "trust" => Allowing::Trust,
                "external" => Allowing::External,
                "permission" => Allowing::Permission,
                _ => Allowing::Leave,
            },
            serial: f.int("serial")?,
            value: f.boolean("value")?,
        }),
        "download" => Command::Download {
            profile: f.profile()?,
            url: f.string("url")?,
        },
        "downloadTo" => Command::DownloadTo {
            download: f.int("download")?,
            path: f.string("path")?,
        },
        "downloadPause" => Command::DownloadPause {
            download: f.int("download")?,
        },
        "downloadResume" => Command::DownloadResume {
            download: f.int("download")?,
        },
        "downloadCancel" => Command::DownloadCancel {
            download: f.int("download")?,
        },
        "blocking" => {
            f.strings("blocked")?;
            f.strings("documents")?;
            f.optional("filters", "a string", Value::as_str)?;
            f.optional("paused", "an object", Value::as_object)?;
            f.opt_string("pageScript")?;
            f.opt_string("isolatedScript")?;
            Command::Blocking
        }
        "blockingPaused" => {
            let paused = f.object("paused")?;
            if !paused.values().all(|sites| {
                sites
                    .as_array()
                    .is_some_and(|sites| sites.iter().all(Value::is_string))
            }) {
                return Err("`paused` is not lists of sites by profile".into());
            }
            Command::BlockingPaused
        }
        "script" => Command::Script {
            code: f.string("code")?,
            world: f.opt_int("world")?,
            gesture: f.flag("gesture")?,
            await_promise: f.flag("awaitPromise")?,
            next_document: f.flag("nextDocument")?,
            frames: f.flag("frames")?,
        },
        "cookies" => Command::Cookies {
            profile: f.profile()?,
        },
        "setCookies" => Command::SetCookies {
            profile: f.profile()?,
            count: f.array("cookies")?.len(),
        },
        "clear" => Command::Clear {
            profile: f.profile()?,
            origin: f.opt_string("origin")?,
            cache: f.boolean("cache")?,
        },
        "capture" => Command::Capture {
            max_width: f.opt_number("maxWidth")?,
        },
        "notificationSites" => Command::NotificationSites {
            profile: f.string("profile")?,
            allowed: f.names("allowed")?,
            blocked: f.names("blocked")?,
        },
        "pageMenu" => Command::PageMenu {
            profile: f.string("profile")?,
            label: f.string("label")?,
            items: f
                .array("items")?
                .iter()
                .map(|item| {
                    menu_entry(&Fields {
                        map: item.as_object().ok_or("an item is not an object")?,
                    })
                })
                .collect::<Read<_>>()?,
        },
        "extensions" => Command::Extensions {
            profile: f.profile()?,
            action: extensions(f)?,
        },
        // What the shell sends every engine's pages that Chromium's do not do, or do nothing with:
        // WebKit's answer to `Navigating`, a picture of a page's top, a file dragged out and the tabs
        // extensions see (Chrome's own in Bark's build of CEF, `tabs.rs`).
        "navigating" | "captureTop" | "dragFile" | "extensionTab" | "message" => {
            Command::Unsupported { op: op.to_owned() }
        }
        _ => return Err("no such command".into()),
    })
}

fn menu_entry(f: &Fields) -> Read<MenuEntry> {
    let context = f.string("context")?;
    Ok(MenuEntry {
        key: f.int("key")?,
        label: f.string("label")?,
        context: match context.as_str() {
            "page" => MenuContext::Page,
            "link" => MenuContext::Link,
            "selection" => MenuContext::Selection,
            "image" => MenuContext::Image,
            _ => return Err(format!("no such menu context: {context}")),
        },
    })
}

fn extensions(f: &Fields) -> Read<Extensions> {
    let action = f.string("action")?;
    Ok(match action.as_str() {
        "reconcile" => {
            f.array("packages")?;
            f.opt_string("removed")?;
            Extensions::Reconcile
        }
        "list" => Extensions::List,
        "load" => Extensions::Load {
            path: f.string("path")?,
        },
        "remove" => Extensions::Remove {
            extension: f.string("extension")?,
        },
        "enable" => Extensions::Enable {
            extension: f.string("extension")?,
            enabled: f.boolean("enabled")?,
        },
        "run" => Extensions::Run {
            extension: f.string("extension")?,
            page: f.int("page")?,
        },
        "state" => Extensions::State {
            extension: f.string("extension")?,
            page: f.int("page")?,
        },
        _ => return Err(format!("no such extensions action: {action}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// What `commands.test.ts` wrote from the shell's schemas: one line of each command and request.
    const CONTRACT: &str = include_str!("../tests/commands.ndjson");

    fn line(value: Value) -> String {
        value.to_string()
    }

    #[test]
    fn decodes_every_command_the_shell_sends() {
        let mut ops = std::collections::BTreeSet::new();
        for text in CONTRACT.lines().filter(|text| !text.trim().is_empty()) {
            let envelope = decode(text).unwrap_or_else(|error| panic!("{error}\n  in {text}"));
            assert_eq!(envelope.root, "/bark/Chromium");
            ops.insert(envelope.raw["op"].as_str().unwrap_or_default().to_owned());
        }
        // Every kind the schemas have, but the UI's messages, which never cross (`native.ts`).
        assert!(
            ops.len() >= 45,
            "only {} kinds of command: {ops:?}",
            ops.len()
        );
    }

    #[test]
    fn reads_what_the_shell_says_of_a_page() {
        let create = decode(&line(json!({
            "op": "create", "id": 3, "profile": "default", "store": null, "root": "/r",
            "mediaScript": "m()", "isolatedScript": "i()", "popup": true, "engine": "chromium",
        })))
        .unwrap();
        assert_eq!(create.id, 3);
        assert_eq!(
            create.command,
            Command::Create {
                profile: Profile {
                    profile: "default".into(),
                    store: None
                },
                media_script: Some("m()".into()),
                isolated_script: Some("i()".into()),
                popup: true,
            }
        );
        let navigate = decode(&line(
            json!({ "op": "navigate", "id": 1, "url": "https://a/", "offset": -1, "root": "/r" }),
        ))
        .unwrap();
        assert_eq!(
            navigate.command,
            Command::Navigate {
                url: "https://a/".into(),
                offset: Some(-1)
            }
        );
        let request = decode(&line(
            json!({ "op": "capture", "id": 1, "serial": 9, "root": "/r" }),
        ))
        .unwrap();
        assert_eq!(request.serial, Some(9));
        assert_eq!(request.command, Command::Capture { max_width: None });
    }

    #[test]
    fn reads_what_a_profile_adds_to_its_pages_menus() {
        let menu = |context: &str| {
            decode(&line(json!({
                "op": "pageMenu", "id": 0, "profile": "default", "label": "Bark mods", "root": "/r",
                "items": [{ "key": 7, "label": "Focus", "context": context }],
            })))
        };
        assert_eq!(
            menu("image").unwrap().command,
            Command::PageMenu {
                profile: "default".into(),
                label: "Bark mods".into(),
                items: vec![MenuEntry {
                    key: 7,
                    label: "Focus".into(),
                    context: MenuContext::Image
                }],
            }
        );
        assert_eq!(
            menu("video").unwrap_err().reason,
            "no such menu context: video"
        );
    }

    #[test]
    fn reads_which_sites_may_show_notifications() {
        let sites = |allowed: Value| {
            decode(&line(json!({
                "op": "notificationSites", "id": 0, "profile": "default", "root": "/r",
                "allowed": allowed, "blocked": ["https://b"],
            })))
        };
        assert_eq!(
            sites(json!(["https://a"])).unwrap().command,
            Command::NotificationSites {
                profile: "default".into(),
                allowed: vec!["https://a".into()],
                blocked: vec!["https://b".into()],
            }
        );
        assert!(sites(json!([1])).is_err());
    }

    #[test]
    fn refuses_a_command_missing_what_it_needs() {
        // Without its id a command was page 0's; without its address a page went to "".
        for (text, op, reason) in [
            (
                json!({ "op": "navigate", "url": "https://a/", "root": "/r" }),
                "navigate",
                "`id` is missing",
            ),
            (
                json!({ "op": "navigate", "id": 1, "root": "/r" }),
                "navigate",
                "`url` is missing",
            ),
            (
                json!({ "op": "zoom", "id": 1, "value": "2", "root": "/r" }),
                "zoom",
                "`value` is not a number",
            ),
            (
                json!({ "op": "create", "id": 1, "profile": "p", "root": "/r" }),
                "create",
                "`store` is missing",
            ),
            (
                json!({ "op": "hang", "id": 1, "root": "/r" }),
                "hang",
                "`kill` is missing",
            ),
            (
                json!({ "op": "focus", "id": 1 }),
                "focus",
                "`root` is missing",
            ),
            (
                json!({ "op": "teleport", "id": 1, "root": "/r" }),
                "teleport",
                "no such command",
            ),
        ] {
            let error = decode(&line(text)).unwrap_err();
            assert_eq!(error.op.as_deref(), Some(op));
            assert_eq!(error.reason, reason);
        }
        let error = decode("{").unwrap_err();
        assert_eq!(error.op, None);
        let error = decode(&line(
            json!({ "op": "script", "id": 2, "serial": 5, "root": "/r" }),
        ))
        .unwrap_err();
        // A request that cannot be read is answered, as failed, on its serial.
        assert_eq!((error.id, error.serial), (Some(2), Some(5)));
        assert_eq!(
            error.to_string(),
            "Chromium could not read the shell's script command: `code` is missing"
        );
    }

    #[test]
    fn reads_null_as_nothing_and_flags_as_off() {
        let reload = decode(&line(
            json!({ "op": "reload", "id": 1, "fromOrigin": null, "root": "/r" }),
        ))
        .unwrap();
        assert_eq!(reload.command, Command::Reload { from_origin: false });
        let error = decode(&line(
            json!({ "op": "reload", "id": 1, "fromOrigin": "yes", "root": "/r" }),
        ))
        .unwrap_err();
        assert_eq!(error.reason, "`fromOrigin` is not a boolean");
    }
}
