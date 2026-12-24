import { Context, Effect, Layer } from "effect"
import { isAbsolute } from "node:path"
import { createInterface } from "node:readline"
import type { Readable } from "node:stream"
import { pathToFileURL } from "node:url"
import { isWebLink } from "./link-sites.ts"

/**
 * Takes a link from outside. `from` is the app in front as it came, as the host names it, where the host can
 * say and it is not Bark: the one to give the focus back to (`HostWindow.giveFocusBack`).
 */
type TakeLink = (url: string, from?: string) => void

/** The links from outside, kept until the browser takes them, then handed to it as they come. */
export interface LinkInbox {
	/**
	 * Gives every link that came so far to `handle`, and each one after it, until the function it returns is
	 * called: links then wait for the next to take them, as while Bark's window starts again.
	 */
	readonly take: (handle: TakeLink) => () => void
}

/** The links from outside, for the browser. */
export class IncomingLinks extends Context.Service<IncomingLinks, LinkInbox>()("bark/IncomingLinks") {
	static readonly layer = (inbox: LinkInbox) => Layer.effect(this, Effect.succeed(inbox))
}

/**
 * An inbox a host fills as links arrive (`deliver`), which may be before the browser exists: macOS sends
 * the link that launched the app as it finishes launching. They wait until the browser takes them.
 */
export const linkInbox = (): LinkInbox & { readonly deliver: TakeLink } => {
	const waiting: Array<Parameters<TakeLink>> = []
	let handler: TakeLink | null = null
	return {
		deliver: (...link) => {
			if (handler === null) waiting.push(link)
			else handler(...link)
		},
		take: (handle) => {
			handler = handle
			for (const link of waiting.splice(0)) handle(...link)
			return () => {
				if (handler === handle) handler = null
			}
		},
	}
}

/** A native host's line for a link: the app it came from, where the host says, then what opens it. */
const LINK_LINE = /^(?:from (\S+) )?open-(url|file) (.*)$/s

/** Whether a native host's line hands over a link, one that is taken (`linkFromOtherApp`) or not. */
export const isLinkLine = (line: string) => LINK_LINE.test(line)

/**
 * The link another app handed a native host, from the line it says so with: `open-url` and an address,
 * when Bark is the default browser (only a web link is taken), or `open-file` and a path, a web page on
 * disk the system opens with the browser. Before either, `from` and the app that was in front, when it was
 * not Bark (`SourceApp.swift`). `undefined` for any other line, or a link that is neither.
 */
export const linkFromOtherApp = (
	line: string,
): { readonly url: string; readonly from: string | undefined } | undefined => {
	const [, from, kind, value = ""] = LINK_LINE.exec(line) ?? []
	if (kind === "url") return isWebLink(value) ? { url: value, from } : undefined
	if (kind === "file") return isAbsolute(value) ? { url: pathToFileURL(value).href, from } : undefined
	return undefined
}

/**
 * Hands on each link `input` gives, one `open-url` or `open-file` line each as `linkFromOtherApp` reads
 * them, until it ends: the app's launcher's, which heard them after the shell had started
 * (`native/launcher.swift`).
 */
export const followLaunchLinks = (input: Readable, deliver: TakeLink) =>
	createInterface({ input }).on("line", (line) => {
		const link = linkFromOtherApp(line)
		if (link !== undefined) deliver(link.url, link.from)
	})
