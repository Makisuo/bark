//! Bark's ad and tracker blocking on Chromium's pages (`docs/content-blocking.md`): the shell's rules
//! (`op: "blocking"`), which CEF's resource request handler reads on the network thread before a request
//! leaves, so a blocked request goes nowhere, before any extension sees it. The matcher is the shell's
//! `verdictOf` (`apps/shell/src/blocking/filters.ts`), whose tests say what it does.

use serde_json::Value;
use std::collections::HashSet;
use std::sync::{Arc, RwLock};

#[derive(Default)]
pub struct Rules {
    blocked: HashSet<String>,
    allowed: HashSet<String>,
    paused: HashSet<String>,
}

/// The rules in force, read on the network thread and replaced on the main thread.
static RULES: RwLock<Option<Arc<Rules>>> = RwLock::new(None);

fn strings(cmd: &Value, key: &str) -> HashSet<String> {
    cmd.get(key)
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_ascii_lowercase)
                .collect()
        })
        .unwrap_or_default()
}

/// Takes the shell's rules; none blocked turns blocking off.
pub fn set(cmd: &Value) {
    let rules = Rules {
        blocked: strings(cmd, "blocked"),
        allowed: strings(cmd, "allowed"),
        paused: strings(cmd, "paused"),
    };
    let next = (!rules.blocked.is_empty()).then(|| Arc::new(rules));
    if let Ok(mut held) = RULES.write() {
        *held = next;
    }
}

/// Whether any request may be blocked, so a page asks no handler of each request while blocking is off.
pub fn active() -> bool {
    RULES.read().map(|held| held.is_some()).unwrap_or(false)
}

/// The host of a web address, lower case, or none for any other.
fn host_of(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    if !matches!(
        scheme.to_ascii_lowercase().as_str(),
        "http" | "https" | "ws" | "wss"
    ) {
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

/// Whether a page at `page` must not load `url`: a listed domain that no exception lets through, from a
/// page on a site that is not paused and is not itself under that domain.
pub fn blocks(url: &str, page: &str) -> bool {
    let Ok(held) = RULES.read() else { return false };
    let Some(rules) = held.as_ref() else { return false };
    let Some(host) = host_of(url) else { return false };
    let Some(domain) = listed(&rules.blocked, &host) else {
        return false;
    };
    if listed(&rules.allowed, &host).is_some() {
        return false;
    }
    let page = host_of(page);
    if let Some(page) = &page {
        if rules.paused.contains(page) {
            return false;
        }
        // The page's own site, under the same listed domain, loads it (no allocation on the IO thread).
        if page
            .strip_suffix(domain)
            .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
        {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn blocks_as_the_shell_does() {
        set(&json!({
            "blocked": ["tracker.test"],
            "allowed": ["safe.tracker.test"],
            "paused": ["paused.example"],
        }));
        let page = "https://news.example/";
        assert!(blocks("https://tracker.test/p.gif", page));
        assert!(blocks("https://a.b.tracker.test:8443/p.js", page));
        assert!(blocks("wss://user@tracker.test/socket", page));
        assert!(!blocks("https://safe.tracker.test/p.js", page));
        assert!(!blocks("https://notatracker.test/p.js", page));
        assert!(!blocks("https://tracker.test.example/p.js", page));
        assert!(!blocks("data:text/plain,tracker.test", page));
        assert!(!blocks("https://tracker.test/p.gif", "https://paused.example/"));
        assert!(!blocks("https://cdn.tracker.test/a.js", "https://www.tracker.test/"));
        set(&json!({ "blocked": [] }));
        assert!(!active());
        assert!(!blocks("https://tracker.test/p.gif", page));
    }
}
