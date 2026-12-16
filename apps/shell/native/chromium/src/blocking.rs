//! Bark's ad and tracker blocking on Chromium's pages (`docs/content-blocking.md`): the shell's rules
//! (`op: "blocking"`), which CEF's resource request handler reads on the network thread before a request
//! leaves and at each redirect, so a blocked request goes nowhere, before any extension sees it. The
//! matcher is the shell's `verdictOf` (`apps/shell/src/blocking/filters.ts`), whose tests say what it does.

use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock, RwLock};

/// An exception a list's authors wrote (`@@`): a request it names, on the sites it names, loads.
struct Exception {
    /// The address pattern, or "" for any address (an exception for whole sites).
    pattern: String,
    /// The pattern as a regular expression, made the first time a request asks.
    regex: OnceLock<Option<Regex>>,
    domains: HashSet<String>,
    not_domains: HashSet<String>,
}

#[derive(Default)]
struct Rules {
    blocked: HashSet<String>,
    allowed: HashSet<String>,
    exceptions: Vec<Exception>,
}

/// The rules in force, read on the network thread and replaced on the main thread.
static RULES: RwLock<Option<Arc<Rules>>> = RwLock::new(None);
/// The sites each profile paused blocking on, by profile, which changes without the rules
/// (`op: "blockingPaused"`).
static PAUSED: RwLock<Option<Arc<Paused>>> = RwLock::new(None);
type Paused = HashMap<String, HashSet<String>>;

fn strings(value: Option<&Value>) -> HashSet<String> {
    value
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_ascii_lowercase)
                .collect()
        })
        .unwrap_or_default()
}

/// Replaces what `held` holds, letting the old value go once the lock is let go, so a reader on the
/// network thread waits no longer than the swap.
fn replace<T>(held: &RwLock<Option<Arc<T>>>, next: Option<Arc<T>>) {
    let old = match held.write() {
        Ok(mut held) => std::mem::replace(&mut *held, next),
        Err(_) => return,
    };
    drop(old);
}

/// Takes the shell's rules; none blocked turns blocking off.
pub fn set(cmd: &Value) {
    let exceptions = cmd
        .get("exceptions")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .map(|each| Exception {
                    pattern: each
                        .get("pattern")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned(),
                    regex: OnceLock::new(),
                    domains: strings(each.get("domains")),
                    not_domains: strings(each.get("notDomains")),
                })
                .collect()
        })
        .unwrap_or_default();
    let rules = Rules {
        blocked: strings(cmd.get("blocked")),
        allowed: strings(cmd.get("allowed")),
        exceptions,
    };
    replace(&RULES, (!rules.blocked.is_empty()).then(|| Arc::new(rules)));
    set_paused(cmd);
}

/// Takes the sites each profile paused blocking on (`paused`, by profile id).
pub fn set_paused(cmd: &Value) {
    let paused: Paused = cmd
        .get("paused")
        .and_then(Value::as_object)
        .map(|profiles| {
            profiles
                .iter()
                .map(|(profile, sites)| (profile.clone(), strings(Some(sites))))
                .collect()
        })
        .unwrap_or_default();
    replace(&PAUSED, Some(Arc::new(paused)));
}

/// Whether any request may be blocked, so a page asks no handler of each request while blocking is off.
pub fn active() -> bool {
    RULES.read().map(|held| held.is_some()).unwrap_or(false)
}

/// Whether the profile paused blocking on the site of `url`, or a site it is under.
pub fn paused(profile: &str, url: &str) -> bool {
    let Some(host) = host_of(url) else { return false };
    let Ok(held) = PAUSED.read() else { return false };
    held.as_ref()
        .and_then(|paused| paused.get(profile))
        .is_some_and(|sites| listed(sites, &host).is_some())
}

/// The sites the profile paused blocking on, in order: what its pages' blocking scripts are made to skip
/// (`lib.rs`, `blocking_scripts`).
pub fn paused_sites(profile: &str) -> Vec<String> {
    let Ok(held) = PAUSED.read() else {
        return Vec::new();
    };
    let mut sites: Vec<String> = held
        .as_ref()
        .and_then(|paused| paused.get(profile))
        .map(|sites| sites.iter().cloned().collect())
        .unwrap_or_default();
    sites.sort();
    sites
}

/// The host of a web address, lower case, or none for any other.
fn host_of(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    if !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https") {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next()?;
    let host = if authority.starts_with('[') {
        authority.split(']').next()?.trim_start_matches('[')
    } else {
        authority.split(':').next()?
    };
    (!host.is_empty()).then(|| host.trim_end_matches('.').to_ascii_lowercase())
}

/// The domain of `domains` that `host` is, or is under.
fn listed<'a>(domains: &'a HashSet<String>, host: &str) -> Option<&'a str> {
    let mut at = host;
    loop {
        if let Some(found) = domains.get(at) {
            return Some(found.as_str());
        }
        at = at.split_once('.')?.1;
    }
}

/// An address pattern as a regular expression, as the shell's `patternOf` makes it: `||` a host or its
/// subdomains, `|` an end, `*` anything and `^` a separator.
fn regex_of(pattern: &str) -> Option<Regex> {
    let mut body = pattern;
    let mut source = String::from("(?i)");
    if let Some(rest) = body.strip_prefix("||") {
        source.push_str("^[a-z][a-z0-9+.-]*://(?:[^/?#]*\\.)?");
        body = rest;
    } else if let Some(rest) = body.strip_prefix('|') {
        source.push('^');
        body = rest;
    }
    let end = body.ends_with('|');
    if end {
        body = &body[..body.len() - 1];
    }
    for char in body.chars() {
        match char {
            '*' => source.push_str(".*"),
            '^' => source.push_str("(?:[^\\w.%-]|$)"),
            _ => source.push_str(&regex::escape(char.encode_utf8(&mut [0; 4]))),
        }
    }
    if end {
        source.push('$');
    }
    Regex::new(&source).ok()
}

impl Exception {
    /// Whether it lets `url` through on a page of `page`'s host.
    fn holds(&self, url: &str, page: Option<&str>) -> bool {
        let on = |sites: &HashSet<String>| page.is_some_and(|page| listed(sites, page).is_some());
        if !self.domains.is_empty() && !on(&self.domains) {
            return false;
        }
        if on(&self.not_domains) {
            return false;
        }
        self.pattern.is_empty()
            || self
                .regex
                .get_or_init(|| regex_of(&self.pattern))
                .as_ref()
                .is_some_and(|regex| regex.is_match(url))
    }
}

/// Whether a page at `page` in `profile` must not load `url`: a listed domain that no exception lets
/// through, from a page on a site the profile did not pause and that is not itself under that domain. A
/// browser extension's own pages load what they ask for.
pub fn blocks(url: &str, page: &str, profile: &str) -> bool {
    if page.starts_with("chrome-extension://") {
        return false;
    }
    let Ok(held) = RULES.read() else { return false };
    let Some(rules) = held.as_ref() else { return false };
    let Some(host) = host_of(url) else { return false };
    let Some(domain) = listed(&rules.blocked, &host) else {
        return false;
    };
    if listed(&rules.allowed, &host).is_some() {
        return false;
    }
    let page_host = host_of(page);
    if rules
        .exceptions
        .iter()
        .any(|exception| exception.holds(url, page_host.as_deref()))
    {
        return false;
    }
    if page_host.is_some() && paused(profile, page) {
        return false;
    }
    // The page's own site, under the same listed domain, loads it.
    !page_host.is_some_and(|page| {
        page.strip_suffix(domain)
            .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
    })
}

/// The rules are the process's: a test that sets them holds this while it does.
#[cfg(test)]
pub static TEST_RULES: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn blocks_as_the_shell_does() {
        let _rules = TEST_RULES.lock().unwrap_or_else(|held| held.into_inner());
        set(&json!({
            "blocked": ["tracker.test", "ads.test"],
            "allowed": ["safe.tracker.test"],
            "exceptions": [
                { "pattern": "||ads.test/player^", "domains": ["video.example"], "notDomains": ["sport.video.example"] },
                { "pattern": "", "domains": ["exempt.example"], "notDomains": [] },
                { "pattern": "|https://ads.test/*/consent.js|", "domains": [], "notDomains": [] },
            ],
            "paused": { "default": ["paused.example"], "private-1": ["other.example"] },
        }));
        let page = "https://news.example/";
        assert!(blocks("https://tracker.test/p.gif", page, "default"));
        assert!(blocks("https://a.b.tracker.test:8443/p.js", page, "default"));
        assert!(!blocks("wss://user@tracker.test/socket", page, "default"));
        assert!(!blocks("https://safe.tracker.test/p.js", page, "default"));
        assert!(!blocks("https://notatracker.test/p.js", page, "default"));
        assert!(!blocks("https://tracker.test.example/p.js", page, "default"));
        assert!(!blocks("data:text/plain,tracker.test", page, "default"));
        assert!(!blocks("https://cdn.tracker.test/a.js", "https://www.tracker.test/", "default"));
        // A pause is the profile's, and covers the site's subdomains.
        assert!(!blocks("https://tracker.test/p.gif", "https://www.paused.example/", "default"));
        assert!(blocks("https://tracker.test/p.gif", "https://paused.example/", "private-1"));
        assert!(!blocks("https://tracker.test/p.gif", "https://other.example/", "private-1"));
        // Exceptions, on the sites they name.
        assert!(!blocks("https://cdn.ads.test/player?v=1", "https://www.video.example/", "default"));
        assert!(blocks("https://cdn.ads.test/player?v=1", "https://sport.video.example/", "default"));
        assert!(blocks("https://cdn.ads.test/player?v=1", page, "default"));
        assert!(blocks("https://cdn.ads.test/players", "https://video.example/", "default"));
        assert!(!blocks("https://tracker.test/p.gif", "https://exempt.example/", "default"));
        assert!(!blocks("https://ads.test/v2/consent.js", page, "default"));
        assert!(blocks("https://ads.test/v2/consent.js?x", page, "default"));
        // An extension's pages, and a Service Worker's (its origin for its page).
        assert!(!blocks("https://tracker.test/p.gif", "chrome-extension://abc/popup.html", "default"));
        assert!(blocks("https://tracker.test/p.gif", "https://news.example", "default"));
        set_paused(&json!({ "paused": { "default": [] } }));
        assert!(blocks("https://tracker.test/p.gif", "https://paused.example/", "default"));
        assert!(!paused("private-1", "https://other.example/"));
        set(&json!({ "blocked": [] }));
        assert!(!active());
        assert!(!blocks("https://tracker.test/p.gif", page, "default"));
    }
}
