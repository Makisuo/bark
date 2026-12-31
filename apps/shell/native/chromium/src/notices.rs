//! Which sites may show notifications. Chromium shows them itself, and asks its own record of the site each
//! time rather than Bark: so it is given Bark's decisions (`permissions.ts`), and none it kept from before.

use super::*;

/// Each site's origin, and whether it may show notifications.
type Sites = HashMap<String, bool>;

thread_local! {
    /// What the shell said of each profile, which may be before Chromium has started or opened it.
    static SITES: RefCell<HashMap<String, Sites>> = RefCell::default();
}

/// The shell's decisions for `profile`, in place of those it gave before.
pub(crate) fn set(profile: &str, allowed: &[String], blocked: &[String]) {
    let blocked = blocked.iter().map(|origin| (origin.clone(), false));
    let next: Sites = blocked
        .chain(allowed.iter().map(|origin| (origin.clone(), true)))
        .collect();
    let before = SITES
        .with_borrow_mut(|sites| sites.insert(profile.to_owned(), next.clone()))
        .unwrap_or_default();
    // A profile Chromium has not opened hears them as it is (`opened`).
    let Some(context) = with(|state| state.contexts.get(profile).cloned()).flatten() else {
        return;
    };
    for (origin, may) in changes(&before, &next) {
        tell(&context, &origin, may);
    }
}

/// `profile`'s request context is up, with nothing kept from before (`STARTUP_EXCEPTIONS`).
pub(crate) fn opened(context: &RequestContext, profile: &str) {
    let sites = SITES
        .with_borrow(|sites| sites.get(profile).cloned())
        .unwrap_or_default();
    for (origin, may) in sites {
        tell(context, &origin, Some(may));
    }
}

/// `origin` was refused. Chromium keeps that as a Block for good, where the person may only have dismissed
/// the prompt: it is given back what Bark decided, which may be nothing.
pub(crate) fn refused(context: &RequestContext, profile: &str, origin: &str) {
    let may = SITES.with_borrow(|sites| sites.get(profile)?.get(origin).copied());
    tell(context, origin, may);
}

/// The profile is gone.
pub(crate) fn forget(profile: &str) {
    SITES.with_borrow_mut(|sites| sites.remove(profile));
}

/// What to tell Chromium for it to go from `before` to `next`: whether a site may, or nothing decided.
fn changes(before: &Sites, next: &Sites) -> Vec<(String, Option<bool>)> {
    let gone = before
        .keys()
        .filter(|origin| !next.contains_key(*origin))
        .map(|origin| (origin.clone(), None));
    let changed = next
        .iter()
        .filter(|(origin, may)| before.get(*origin) != Some(*may))
        .map(|(origin, may)| (origin.clone(), Some(*may)));
    gone.chain(changed).collect()
}

fn tell(context: &RequestContext, origin: &str, may: Option<bool>) {
    let site = CefString::from(origin);
    context.set_content_setting(
        Some(&site),
        Some(&site),
        ContentSettingTypes::NOTIFICATIONS,
        match may {
            Some(true) => ContentSettingValues::ALLOW,
            Some(false) => ContentSettingValues::BLOCK,
            None => ContentSettingValues::DEFAULT,
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_chromium_only_of_the_sites_whose_decision_changed() {
        let sites = |list: &[(&str, bool)]| -> Sites {
            list.iter()
                .map(|(origin, may)| ((*origin).to_owned(), *may))
                .collect()
        };
        let before = sites(&[
            ("https://a", true),
            ("https://b", true),
            ("https://c", false),
        ]);
        let next = sites(&[
            ("https://a", true),
            ("https://b", false),
            ("https://d", true),
        ]);
        let mut told = changes(&before, &next);
        told.sort();
        assert_eq!(
            told,
            vec![
                ("https://b".to_owned(), Some(false)),
                ("https://c".to_owned(), None),
                ("https://d".to_owned(), Some(true)),
            ]
        );
        assert!(changes(&next, &next).is_empty());
    }
}
