//! The questions a page waits on for the shell's answer, and what the answers need of addresses.

use super::*;

/// Asks the shell `tag` for the page `id`, which waits on `question` until it answers.
pub(crate) fn ask(tag: &str, id: i64, question: Question, mut fields: Value) {
    let Some(serial) = with(|state| {
        state.last_question += 1;
        state.questions.insert(state.last_question, (id, question));
        state.last_question
    }) else {
        return;
    };
    fields["serial"] = serial.into();
    emit(tag, id, fields);
}

/// The shell's answer to a question the page `id` asked. An answer for another page, or for a question
/// that is gone (the page closed, or Chromium took the prompt away), settles nothing.
pub(crate) fn answer(answered: &command::Answer, id: i64) {
    use command::{Allowing, Answer};
    let serial = match answered {
        Answer::Credentials { serial, .. }
        | Answer::Certificate { serial, .. }
        | Answer::Allow { serial, .. } => *serial,
    };
    let Some(question) = with(|state| {
        let (page, _) = state.questions.get(&serial)?;
        if *page != id {
            return None;
        }
        state
            .questions
            .remove(&serial)
            .map(|(_, question)| question)
    })
    .flatten() else {
        return;
    };
    let allowed = matches!(answered, Answer::Allow { value: true, .. });
    let op = match answered {
        Answer::Credentials { .. } | Answer::Certificate { .. } => None,
        Answer::Allow { op, .. } => Some(*op),
    };
    match (op, question) {
        (None, Question::SignIn(callback)) if matches!(answered, Answer::Credentials { .. }) => {
            match answered {
                Answer::Credentials {
                    username: Some(name),
                    password: Some(password),
                    ..
                } => callback.cont(
                    Some(&CefString::from(name.as_str())),
                    Some(&CefString::from(password.as_str())),
                ),
                // Nobody signs in: the load goes on to the server's own page for that.
                _ => callback.cancel(),
            }
        }
        (None, Question::ClientCertificate(callback, mut offered))
            if matches!(answered, Answer::Certificate { .. }) =>
        {
            let chosen = match answered {
                Answer::Certificate {
                    index: Some(index), ..
                } => usize::try_from(*index).ok(),
                _ => None,
            };
            callback.select(chosen.and_then(|index| offered.get_mut(index)))
        }
        (Some(Allowing::Leave), Question::Leave(callback)) => {
            // Stay: the page is the shell's again, and a later close asks afresh.
            if !allowed {
                with(|state| state.pages.get_mut(&id).map(|page| page.trying_close = false));
            }
            callback.cont(allowed.into(), Some(&CefString::from("")))
        }
        (Some(Allowing::Trust), Question::Trust(callback)) => {
            if allowed {
                callback.cont()
            } else {
                callback.cancel()
            }
        }
        (Some(Allowing::Permission), Question::Media(callback, asked)) => {
            if allowed {
                callback.cont(asked)
            } else {
                callback.cancel()
            }
        }
        (Some(Allowing::Permission), Question::Prompt(prompt)) => settle(prompt, allowed),
        (Some(Allowing::External), Question::External(url)) => {
            #[cfg(not(target_os = "macos"))]
            if allowed && app_for(&url).is_some() {
                bark_desktop::open_link(&url)
            }
            with(|state| {
                state
                    .pages
                    .get_mut(&id)
                    .map(|page| page.external_answered = Some(Instant::now()))
            });
            #[cfg(target_os = "macos")]
            if allowed && let Ok(url) = CString::new(url) {
                // SAFETY: a C string that lives through the call, on the main thread.
                #[cfg(target_os = "macos")]
                unsafe {
                    bark_chromium_open(url.as_ptr())
                }
            }
        }
        // An answer of another kind than the question: it stays asked.
        (_, question) => {
            with(|state| state.questions.insert(serial, (id, question)));
        }
    }
}

/// Answers a prompt. The answer is Bark's to keep: Chromium is to ask again next time,
/// but for a site let show notifications, which shows them without asking.
fn settle(prompt: Prompt, allowed: bool) {
    prompt.callback.cont(if allowed {
        PermissionRequestResult::ACCEPT
    } else {
        PermissionRequestResult::DENY
    });
    let Some(context) = prompt.context else { return };
    forget_chromium_answers(&context);
    if let (false, Some((profile, origin))) = (allowed, prompt.notifies) {
        notices::refused(&context, &profile, &origin);
    }
}

/// The page is gone: what it waited on is refused, since Chromium must hear an answer.
pub(crate) fn forget_questions(id: i64) {
    let asked = with(|state| {
        let serials: Vec<i64> = state
            .questions
            .iter()
            .filter(|(_, (page, _))| *page == id)
            .map(|(serial, _)| *serial)
            .collect();
        serials
            .into_iter()
            .filter_map(|serial| state.questions.remove(&serial))
            .map(|(_, question)| question)
            .collect::<Vec<_>>()
    })
    .unwrap_or_default();
    for question in asked {
        match question {
            Question::SignIn(callback) => callback.cancel(),
            Question::Trust(callback) => callback.cancel(),
            Question::ClientCertificate(callback, _) => callback.select(None),
            Question::Media(callback, _) => callback.cancel(),
            Question::Prompt(prompt) => settle(prompt, false),
            Question::External(_) => {}
            // The page goes anyway.
            Question::Leave(callback) => callback.cont(1, Some(&CefString::from(""))),
        }
    }
}

/// The scheme, host and port of `url`, lowercased, with the port of a scheme that has its own filled in.
pub(crate) fn parts(url: &str) -> Option<(String, String, Option<u16>)> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next()?;
    if authority.is_empty() {
        return None;
    }
    let (host, port) = match authority.strip_prefix('[') {
        Some(v6) => {
            let (host, after) = v6.split_once(']')?;
            (format!("[{host}]"), after.strip_prefix(':'))
        }
        None => match authority.rsplit_once(':') {
            Some((host, port)) => (host.to_owned(), Some(port)),
            None => (authority.to_owned(), None),
        },
    };
    let port = match port.filter(|port| !port.is_empty()) {
        Some(port) => Some(port.parse::<u16>().ok()?),
        None => default_port(&scheme),
    };
    Some((scheme, host.to_ascii_lowercase(), port))
}

pub(crate) fn default_port(scheme: &str) -> Option<u16> {
    match scheme {
        "https" | "wss" => Some(443),
        "http" | "ws" => Some(80),
        _ => None,
    }
}

/// The origin of `url` as the site controls name a site, `scheme://host[:port]`, or none for an address
/// that has no host.
pub(crate) fn origin_of(url: &str) -> Option<String> {
    let (scheme, host, port) = parts(url)?;
    Some(
        match port.filter(|port| Some(*port) != default_port(&scheme)) {
            Some(port) => format!("{scheme}://{host}:{port}"),
            None => format!("{scheme}://{host}"),
        },
    )
}

/// The host of `url`, lowercased.
pub(crate) fn host_of(url: &str) -> Option<String> {
    parts(url).map(|(_, host, _)| host)
}

/// Whether two addresses are of one site, `host:port`, as WebKit's pages tell a page's own site from one
/// it loads something of (`siteKey` in `PageEngine.swift`).
pub(crate) fn same_site(a: &str, b: &str) -> bool {
    let site = |url: &str| parts(url).map(|(_, host, port)| (host, port));
    site(a).is_some_and(|a| Some(a) == site(b))
}

/// Whether a cookie of `domain` is sent to `host`: a host's own cookie to that host alone, and a
/// domain's (a dot first) to it and every host under it.
pub(crate) fn sent_to(domain: &str, host: &str) -> bool {
    let (domain, host) = (domain.to_ascii_lowercase(), host.to_ascii_lowercase());
    match domain.strip_prefix('.') {
        Some(shared) => host == shared || host.ends_with(&format!(".{shared}")),
        None => host == domain,
    }
}

/// Whether `origin` is the page's own, rather than that of a frame in it.
pub(crate) fn own_origin(id: i64, origin: &str) -> bool {
    with(|state| {
        state
            .pages
            .get(&id)
            .is_some_and(|page| origin_of(&page.url).as_deref() == Some(origin))
    })
    .unwrap_or(false)
}

/// What a page asks for, as the shell names it (`Permission` in `transport.ts`): none when it asks for
/// anything else, or anything the app cannot have. The local network is the browser's own to give: the
/// system asks nothing of the app for the computer itself, so it needs no usage description. Nor do
/// notifications: the system asks the person itself, the first time the app shows one.
pub(crate) fn permissions_of(asked: &[(bool, &'static str)]) -> Option<Vec<&'static str>> {
    let named: Vec<&'static str> = asked
        .iter()
        .filter(|(wanted, _)| *wanted)
        .map(|(_, name)| *name)
        .collect();
    let allowed = |name: &&str| ["LocalNetwork", "Notifications"].contains(name) || described(name);
    (!named.is_empty() && named.iter().all(allowed)).then_some(named)
}

/// Chromium's names for what is wrong with a certificate (`net/base/net_error_list.h`), which the
/// browser has words for.
pub(crate) fn certificate_error(code: i32) -> &'static str {
    match code {
        -200 => "net::ERR_CERT_COMMON_NAME_INVALID",
        -201 => "net::ERR_CERT_DATE_INVALID",
        -202 => "net::ERR_CERT_AUTHORITY_INVALID",
        -203 => "net::ERR_CERT_CONTAINS_ERRORS",
        -204 => "net::ERR_CERT_NO_REVOCATION_MECHANISM",
        -205 => "net::ERR_CERT_UNABLE_TO_CHECK_REVOCATION",
        -206 => "net::ERR_CERT_REVOKED",
        -208 => "net::ERR_CERT_WEAK_SIGNATURE_ALGORITHM",
        -210 => "net::ERR_CERT_NON_UNIQUE_NAME",
        -211 => "net::ERR_CERT_WEAK_KEY",
        -212 => "net::ERR_CERT_NAME_CONSTRAINT_VIOLATION",
        -213 => "net::ERR_CERT_VALIDITY_TOO_LONG",
        -214 => "net::ERR_CERTIFICATE_TRANSPARENCY_REQUIRED",
        -216 => "net::ERR_CERT_KNOWN_INTERCEPTION_BLOCKED",
        _ => "net::ERR_CERT_INVALID",
    }
}

/// The certificate's fingerprint as WebKit's pages give it: `sha256/` and the base64 of the SHA-256 of
/// its DER bytes.
pub(crate) fn fingerprint(info: &Sslinfo) -> String {
    use base64::Engine as _;
    let Some(der) = info.x509_certificate().and_then(|cert| cert.derencoded()) else {
        return String::new();
    };
    let mut bytes = vec![0; der.size()];
    der.data(Some(&mut bytes), 0);
    let digest = <sha2::Sha256 as sha2::Digest>::digest(&bytes);
    format!(
        "sha256/{}",
        base64::engine::general_purpose::STANDARD.encode(digest)
    )
}

/// The schemes a page goes to itself; any other is a link another app opens.
pub(crate) const WEB_SCHEMES: [&str; 15] = [
    // An extension's own pages: its popup, its options, a page it opens in a tab.
    "chrome-extension",
    "http",
    "https",
    "about",
    "data",
    "blob",
    "file",
    "javascript",
    "ws",
    "wss",
    "filesystem",
    "chrome",
    "chrome-error",
    "devtools",
    "view-source",
];

/// The page went to a link another app opens: it stays where it is, and the shell asks the person,
/// one question at a time, and none for a while after one is answered. A frame asks only when a
/// person pressed something in it.
pub(crate) fn external(id: i64, url: String, source: String, main_frame: bool, gesture: bool) {
    let quiet = with(|state| {
        let asking = state
            .questions
            .values()
            .any(|(page, question)| *page == id && matches!(question, Question::External(_)));
        let answered = state
            .pages
            .get(&id)
            .and_then(|page| page.external_answered)
            .is_some_and(|at| at.elapsed().as_millis() < EXTERNAL_QUIET_MS);
        let gone = !state.pages.contains_key(&id);
        asking || answered || gone
    })
    .unwrap_or(true);
    if quiet || !(main_frame || gesture) {
        return;
    }
    let Some(app) = app_for(&url) else { return };
    ask(
        "External",
        id,
        Question::External(url.clone()),
        json!({ "url": url, "app": app, "source": source, "mainFrame": main_frame }),
    );
}

pub(crate) const EXTERNAL_QUIET_MS: u128 = 3000;
