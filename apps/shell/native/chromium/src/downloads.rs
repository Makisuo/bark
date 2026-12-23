//! Downloads the shell starts, and its commands for them.

use super::*;

/// Downloads `url` in the profile, as a link to it would, in a page of the profile's (`download` in
/// `transport.ts`). With none open there is nothing to download in: it starts, and is cut off.
pub(crate) fn start_download(envelope: &Envelope) {
    let Command::Download { profile, url } = &envelope.command else {
        return;
    };
    let (profile, url) = (profile.profile.clone(), url.clone());
    let started = start(&envelope.root) || STATE.with(|state| state.borrow().is_some());
    if started && hold(envelope) {
        return;
    }
    let browser = with(|state| {
        let mut pages: Vec<&Page> = state
            .pages
            .values()
            .filter(|page| page.profile == profile)
            .collect();
        pages.sort_by_key(|page| !page.navigated);
        pages.first().map(|page| page.browser.clone())
    })
    .flatten();
    let Some((browser, host)) =
        browser.and_then(|browser| browser.host().map(|host| (browser, host)))
    else {
        let id = with(|state| {
            state.refused += 1;
            state.refused - 1
        })
        .unwrap_or(REFUSED_DOWNLOADS);
        let name = url
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .unwrap_or("download");
        emit(
            "Download",
            id,
            json!({ "profile": profile, "name": name, "url": url }),
        );
        return emit(
            "DownloadDone",
            id,
            json!({ "state": "Interrupted", "message": "No Chromium page of the profile is open." }),
        );
    };
    let key = browser.identifier();
    with(|state| state.starting.push((key, url.clone())));
    host.start_download(Some(&CefString::from(url.as_str())));
}

/// Whether a download's request (`is_download`) is Chrome's installer's, for the Web Store's "Add to
/// Chrome" button: it is the one that comes from the store (`referrer`). A page's referrer is its own
/// address or none, whatever it asks for, so no other site can say so. The download's page cannot tell them
/// apart: it is the one the tab shows by the time the download is heard of, not the one that asked.
pub(crate) fn asks_to_install(url: &str, referrer: &str) -> bool {
    url.starts_with("https://clients2.google.com/service/update2/crx?")
        && referrer.starts_with("https://chromewebstore.google.com/")
}

/// Whether the download of `original` that `browser` starts is one Chrome's installer asked for there, whose
/// request (`State::installing`) is then done with.
pub(crate) fn take_installer(
    installing: &mut Vec<(i32, String)>,
    browser: Option<i32>,
    original: &str,
) -> bool {
    let asked = installing.len();
    installing.retain(|(at, url)| Some(*at) != browser || url != original);
    installing.len() < asked
}

/// Where the ids of downloads that never began start: past every id Chromium gives one, which counts up
/// from 1 for the process.
pub(crate) const REFUSED_DOWNLOADS: i64 = 1 << 31;

/// Cancels the download `key`, as the shell asked or its profile went. One that was never placed, and that
/// Chromium has said nothing of since it waited to hear where it goes, is cancelled by letting that wait
/// go, after which Chromium may say nothing more: it is ended here. One that was placed is writing: it
/// stays, flagged, until Chromium gives what cancels it (`on_download_updated`), which then does.
pub(crate) fn cancel_download(key: u32) {
    let found = with(|state| {
        let download = state.downloads.get_mut(&key)?;
        let steps = download.flow.cancel();
        let unheard = !download.flow.placed && download.flow.item.is_none();
        let announced = download.announced;
        let browser = download.browser;
        if unheard {
            state.downloads.remove(&key);
            state.ended.insert(key);
        }
        Some((steps, unheard && announced, browser.filter(|_| unheard)))
    })
    .flatten();
    let Some((steps, ended, browser)) = found else { return };
    run_steps(steps);
    if let Some(browser) = browser {
        unpark(browser, false);
    }
    if ended {
        emit(
            "DownloadDone",
            i64::from(key),
            json!({ "state": "Cancelled" }),
        );
    }
}

/// What the shell says of a download: where it goes (`to`), or that it pauses or resumes (`pause`).
pub(crate) fn download_command(download: i64, to: Option<String>, pause: Option<bool>) {
    let Ok(key) = u32::try_from(download) else {
        return;
    };
    let steps = with(|state| {
        let found = state.downloads.get_mut(&key)?;
        match (to, pause) {
            (Some(path), _) => Some(found.flow.to(path)),
            (None, Some(pause)) => Some(found.flow.pause(pause)),
            (None, None) => None,
        }
    })
    .flatten()
    .unwrap_or_default();
    run_steps(steps);
}

/// The shell does not want the download.
pub(crate) fn cancel_download_command(download: i64) {
    if let Ok(key) = u32::try_from(download) {
        cancel_download(key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PACKAGE: &str =
        "https://clients2.google.com/service/update2/crx?response=redirect&x=id%3Dabc%26uc";

    #[test]
    fn only_a_package_asked_for_from_the_store_is_an_install() {
        let store = "https://chromewebstore.google.com/";
        assert!(asks_to_install(PACKAGE, store));
        assert!(!asks_to_install(PACKAGE, "https://evil.example/"));
        assert!(!asks_to_install(PACKAGE, ""));
        assert!(!asks_to_install(
            PACKAGE,
            "https://chromewebstore.google.com.evil.example/"
        ));
        assert!(!asks_to_install("https://files.example/a.crx", store));
    }

    #[test]
    fn an_install_is_one_browsers_and_one_downloads() {
        let mut installing = vec![(1, PACKAGE.to_string())];
        assert!(!take_installer(&mut installing, Some(2), PACKAGE));
        assert!(!take_installer(&mut installing, None, PACKAGE));
        assert!(!take_installer(&mut installing, Some(1), "https://files.example/a.crx"));
        assert!(take_installer(&mut installing, Some(1), PACKAGE));
        assert!(!take_installer(&mut installing, Some(1), PACKAGE));
    }
}
