/**
 * Links from outside Bark: another app opening a link while Bark is the default browser (`open-url` on
 * macOS), a web page on disk macOS opens with Bark (`open-file`: an HTML file, which it hands to the default
 * browser, whether it is opened by path or by its `file:` URL), a link on the command line at launch, or one
 * passed to a second launch, which hands it to the running Bark (`second-instance`). Each opens in a Little
 * Arc window (`browser.ts`).
 *
 * macOS sends `open-url` and `open-file` for what launched Bark before the app is ready, long before the
 * browser exists, so the listening starts as the main process starts (`listenForLinks`), and the links wait
 * until the browser takes them.
 */
import { Context, Effect, Layer } from "effect"
import { app } from "electron"
import { pathToFileURL } from "node:url"
import { isWebLink, linksIn } from "./link-sites.ts"

/** The links from outside, kept until the browser takes them, then handed to it as they come. */
export interface LinkInbox {
	/** Gives every link that came so far to `handle`, and each one after it. */
	readonly take: (handle: (url: string) => void) => void
}

/**
 * Starts listening for links from outside. Call it as the main process starts, before the app is
 * ready, so the link that launched Bark is not missed.
 */
export const listenForLinks = (argv: ReadonlyArray<string>): LinkInbox => {
	const waiting = linksIn(argv)
	let handler: ((url: string) => void) | null = null
	const deliver = (url: string) => {
		if (handler === null) waiting.push(url)
		else handler(url)
	}
	const arrive = (url: string) => {
		if (isWebLink(url)) deliver(url)
	}
	app.on("open-url", (event, url) => {
		event.preventDefault()
		arrive(url)
	})
	// A file is not a web link, but macOS only hands Bark the files it opens as a browser: web pages.
	app.on("open-file", (event, path) => {
		event.preventDefault()
		deliver(pathToFileURL(path).href)
	})
	app.on("second-instance", (_event, secondArgv) => {
		for (const url of linksIn(secondArgv)) arrive(url)
	})
	return {
		take: (handle) => {
			handler = handle
			for (const url of waiting.splice(0)) handle(url)
		},
	}
}

/** The links from outside, for the browser. */
export class IncomingLinks extends Context.Service<IncomingLinks, LinkInbox>()("bark/IncomingLinks") {
	static readonly layer = (inbox: LinkInbox) => Layer.effect(this, Effect.succeed(inbox))
}
