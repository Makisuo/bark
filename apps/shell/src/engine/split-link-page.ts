/**
 * A link dragged onto a tab's page from outside it and let go within `band` of the page's edge opens in
 * Split View there (Bark's own; Arc takes no link over the page). Anywhere else the page keeps it, so a link
 * still drops into a text field, a link dragged within the page (a sloppy click on a nav link, a draggable
 * card) stays the page's, and a dragged file is never taken. An ⌥-clicked link is the link script's
 * (`link-page.ts`).
 *
 * The script runs in Bark's isolated world (`isolated-page.ts`), in the main frame only: the page's own
 * scripts can neither call its line to the shell nor make the trusted drops it takes, so a drop it reports
 * is a person's. BOUNDARY: what it says still crosses to the shell as a message, which the shell decodes
 * with `SplitLink` from `@bark/protocol`, opening only web addresses, at most one pane a second in the
 * window, and only ever panes in the page's own split, never tabs of its own.
 */

/**
 * The events the shell dispatches on the page's window to say whether its tab can take a pane now
 * (`splitLinksAllowed`). An event is the one thing the shell's script and this world both see. Until the
 * shell says so, as in a new document or a page that is no tab (Little Arc, Peek, a side panel), the page
 * keeps every drop, so no link is lost to a split there is no room for. A page that sends the event itself
 * only gives up its own drops: the shell still decides whether a pane opens.
 */
const SPLIT_LINKS_ON = "bark-split-links-on"
const SPLIT_LINKS_OFF = "bark-split-links-off"

/** What the page tells the shell: a link to open in Split View (`SplitLink`). */
type Post = (channel: "splitLink", payload: unknown) => void

/**
 * `isolated-page.ts` installs this function by source at document start, with `LINK_EDGE_BAND` as `band`
 * and the names of the shell's events. Keep it self-contained.
 */
const installSplitLinks =
	() =>
	(post: Post, band: number, on: string, off: string): void => {
		// A drop's place is the page's: a frame's would be its own, not the pane's.
		if (window.top !== window) return
		const web = (url: string) => /^https?:\/\//i.test(url)
		let allowed = false
		addEventListener(on, () => (allowed = true), true)
		addEventListener(off, () => (allowed = false), true)
		// A drag that began in this document is the page's own: only a link from outside it is taken.
		let fromPage = false
		addEventListener("dragstart", (event) => (fromPage = fromPage || event.isTrusted), true)
		addEventListener("dragend", () => (fromPage = false), true)
		const isLink = (data: DataTransfer | null): data is DataTransfer =>
			allowed &&
			!fromPage &&
			data !== null &&
			data.types.includes("text/uri-list") &&
			!data.types.includes("Files")
		// A text field, or any editable part of the page, takes a link dropped on it as it would anyway.
		const editable = (event: DragEvent) =>
			event
				.composedPath()
				.some(
					(each) =>
						each instanceof HTMLElement &&
						(each.isContentEditable || each.matches("input, textarea, select")),
				)
		// A drop within a second of the last one taken is the page's: the shell takes at most one a second.
		let lastDrop = -Infinity
		const nearEdge = (event: DragEvent) =>
			!editable(event) &&
			event.timeStamp - lastDrop >= 1200 &&
			(event.clientX <= band ||
				event.clientY <= band ||
				innerWidth - event.clientX <= band ||
				innerHeight - event.clientY <= band)
		addEventListener(
			"dragover",
			(event) => {
				if (!(event instanceof DragEvent) || !event.isTrusted) return
				if (!isLink(event.dataTransfer) || !nearEdge(event)) return
				event.preventDefault()
				event.dataTransfer.dropEffect = "link"
			},
			true,
		)
		addEventListener(
			"drop",
			(event) => {
				if (!(event instanceof DragEvent) || !event.isTrusted) return
				const data = event.dataTransfer
				if (!isLink(data) || !nearEdge(event)) return
				const url = data
					.getData("text/uri-list")
					.split(/\r?\n/)
					.find((line) => line !== "" && !line.startsWith("#"))
				if (url === undefined || !web(url)) return
				event.preventDefault()
				event.stopImmediatePropagation()
				lastDrop = event.timeStamp
				post("splitLink", {
					_tag: "Drop",
					url,
					x: event.clientX,
					y: event.clientY,
					width: innerWidth,
					height: innerHeight,
				})
			},
			true,
		)
	}

/** What the shell runs in a tab's page to say whether it can take a pane now. */
export const splitLinksAllowed = (allowed: boolean) =>
	`(()=>{dispatchEvent(new Event(${JSON.stringify(allowed ? SPLIT_LINKS_ON : SPLIT_LINKS_OFF)}));return true})()`

/** The script as `isolated-page.ts` runs it, with `post` its own way of telling the shell. */
export const splitLinkScript = (post: string, band: number) =>
	`(${installSplitLinks.toString()})()(${post}, ${band}, ${JSON.stringify(SPLIT_LINKS_ON)}, ${JSON.stringify(SPLIT_LINKS_OFF)})`
