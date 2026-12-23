/**
 * Bark's own world in each frame of a page: its scripts see the page's DOM and its events, but not the
 * page's JavaScript, and they alone have the line to the shell that this world is given (WebKit's
 * `barkIsolated` handler in the content world `bark-isolated`, Chromium's `__barkIsolated` binding in the
 * world of that name). A page's own script can neither call that line nor make the events these scripts
 * trust (`isTrusted`), so what they say is what a person did on the page.
 *
 * The native hosts take only the `link` channel from this world (said on as the shell's `bark:link`) and,
 * from the main frame, `splitLink` (`bark:split-link`), and none of the world's channels from the page's
 * own world (`media-page.ts`'s line). Another script of this
 * world adds itself to `installers` and its channel to both hosts' list. A script for this world is
 * installed by source: keep it self-contained, as `installLinks` is.
 */
import { LINK_EDGE_BAND } from "@bark/protocol"
import { installLinks } from "./link-page.ts"
import { splitLinkScript } from "./split-link-page.ts"

/** Each script of this world, as a call with `post(channel, payload)` in scope. */
const installers = [
	`(${installLinks.toString()})(${process.platform === "darwin"})(post)`,
	splitLinkScript("post", LINK_EDGE_BAND),
]

/** The world's scripts, saying what they say through `line`, a function of `(channel, payload)`. */
export const isolatedScript = (line: string, extra: ReadonlyArray<string> = []) =>
	`(() => { const ran = Symbol.for("bark.isolatedScript"); if (window[ran]) return; const line = ${line}; if (typeof line !== "function") return; window[ran] = true; const post = (channel, payload) => line(channel, payload); ${[...installers, ...extra].join("; ")} })()`
