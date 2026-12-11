/** The first-party catalog ships with Bark. Opening the store never fetches code or contacts a feed. */
import { type ModManifest, parseMod } from "@bark/protocol"
import { Result } from "effect"
import type { Glyph } from "../Icon.ts"
import weather from "./weather.json"
import news from "./news.json"
import focus from "../../../../packages/mod-ui/examples/focus/bark.focus.bark.json"

interface Listing {
	readonly manifest: ModManifest
	readonly glyph: Glyph
	readonly tint: string
	readonly summary: string
	readonly detail: string
}

const example = (value: typeof weather | typeof news | typeof focus) =>
	Result.getOrThrow(parseMod(JSON.stringify(value)))

// Only build a list. A person chooses a file before any request is made.
const fileLinks = String.raw`if (window !== window.top) return
const files = new Map()
for (const link of document.links) {
  if (!/^https?:$/.test(link.protocol) || !/\.(zip|mp4|pdf|mp3|mov|gz|docx|xlsx)$/i.test(link.pathname)) continue
  files.set(link.href, link.pathname.split("/").pop())
  if (files.size === 100) break
}
if (!files.size) return
const panel = document.createElement("details")
panel.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:1000;background:Canvas;color:CanvasText;box-shadow:0 2px 18px #0003;border:1px solid #8886;border-radius:12px;padding:12px;max-width:70vw;max-height:45vh;overflow:auto;font:14px/1.6 system-ui"
const title = document.createElement("summary")
title.textContent = "File links (" + files.size + ")"
title.style.cursor = "pointer"
panel.append(title)
for (const [url, name] of files) {
  const link = document.createElement("a")
  link.href = url
  link.textContent = name
  link.title = url
  link.style.display = "block"
  panel.append(link)
}
document.body.append(panel)`

const markExternal = `for (const link of document.links) {
  if (!/^https?:$/.test(link.protocol) || link.hostname === location.hostname || !link.textContent.trim()) continue
  const mark = document.createElement("span")
  mark.textContent = " ↗"
  mark.title = link.hostname
  mark.setAttribute("aria-label", "External link to " + link.hostname)
  link.append(mark)
}`

export const catalog: ReadonlyArray<Listing> = [
	{
		manifest: example(weather),
		glyph: "sun",
		tint: "blue",
		summary: "Temperature and wind in your sidebar.",
		detail: "Uses fixed coordinates for Rome. Open the manifest to change the city or units. Your device location stays private.",
	},
	{
		manifest: example(news),
		glyph: "chat",
		tint: "orange",
		summary: "Three top stories, refreshed every 15 minutes.",
		detail: "Read headlines below your pins and open stories in a new tab. Also adds Open Hacker News to the palette.",
	},
	{
		manifest: example(focus),
		glyph: "check",
		tint: "green",
		summary: "Log sessions from any Bark window.",
		detail: "Log a session in the toolbar or Little Arc. Search for Track focus sessions to adjust your goal progress, undo a session or pop the tracker out. Your count lasts until you disable the mod or quit Bark.",
	},
	{
		manifest: {
			manifestVersion: 1,
			id: "bark.sponsors",
			name: "Hide sponsored slots",
			content: {
				host: "example.org",
				css: ".sponsored, .ad-slot, [data-ad-slot], ins.adsbygoogle { display: none !important }",
			},
		},
		glyph: "zap",
		tint: "pink",
		summary: "Hide common ad slots on a site.",
		detail: "Hides elements matching common sponsorship selectors. Ads and tracking requests can still load.",
	},
	{
		manifest: {
			manifestVersion: 1,
			id: "bark.print",
			name: "Clean print",
			content: {
				host: "example.org",
				css: "@media print { nav, aside, footer, [role=banner], [role=navigation] { display: none !important } article, main { width: auto !important; max-width: none !important } }",
			},
		},
		glyph: "archive",
		tint: "indigo",
		summary: "Remove page clutter when saving a PDF.",
		detail: "Hides navigation, sidebars and footers in print layouts. Use Print and choose Save as PDF.",
	},
	{
		manifest: {
			manifestVersion: 1,
			id: "bark.files",
			name: "File links",
			content: { host: "example.org", js: fileLinks },
		},
		glyph: "downloads",
		tint: "cyan",
		summary: "Gather media, archives and documents.",
		detail: "Lists up to 100 unique file links in the corner of the page. Links open only when you choose them.",
	},
	{
		manifest: {
			manifestVersion: 1,
			id: "bark.drive",
			name: "Drive shortcuts",
			commands: [
				{ title: "Open Google Drive", url: "https://drive.google.com/drive/my-drive" },
				{ title: "Recent Drive files", url: "https://drive.google.com/drive/recent" },
				{ title: "Starred Drive files", url: "https://drive.google.com/drive/starred" },
			],
		},
		glyph: "folder",
		tint: "green",
		summary: "Jump to recent and starred files from the palette.",
		detail: "Opens Google Drive in a new tab. Bark does not request access to your files.",
	},
	{
		manifest: {
			manifestVersion: 1,
			id: "bark.external",
			name: "External links",
			content: { host: "example.org", js: markExternal },
		},
		glyph: "link",
		tint: "cedar",
		summary: "See which links leave the current site.",
		detail: "Adds an arrow to external text links. Hover over the arrow to see the destination host. Links are not checked for safety.",
	},
	{
		manifest: {
			manifestVersion: 1,
			id: "bark.read",
			name: "Reading width",
			content: {
				host: "example.org",
				css: "article { max-width: 68ch !important; margin-inline: auto !important } article p { line-height: 1.65 !important }",
			},
		},
		glyph: "brush",
		tint: "graphite",
		summary: "Shorter lines and more space for articles.",
		detail: "Centers article elements at a comfortable reading width and increases paragraph spacing.",
	},
]

export const listingFor = (id: string | null) => catalog.find((entry) => entry.manifest.id === id)

export const searchStore = (query: string) => {
	const words = query.toLowerCase().trim().split(/\s+/)
	return catalog.filter(({ manifest, summary, detail }) => {
		const terms = [
			manifest.name,
			summary,
			detail,
			manifest.content && "site",
			(manifest.sidebar || manifest.ui?.sidebar) && "sidebar",
			manifest.ui?.toolbar && "toolbar",
			manifest.ui?.newTab && "new tab",
			manifest.ui?.commands?.some((entry) => entry.contextMenu) && "context menu",
			manifest.ui?.littleArc && "little arc",
			manifest.ui?.commands && "palette pop out window",
			manifest.commands && "palette",
		]
			.join(" ")
			.toLowerCase()
		return words.every((word) => terms.includes(word))
	})
}

/** Only the host is configurable in the store. A custom manifest takes the separate editor path. */
export const storeManifest = (id: string | null, site: string): ModManifest | undefined => {
	const manifest = listingFor(id)?.manifest
	if (!manifest?.content) return manifest
	const host = site
		.trim()
		.toLowerCase()
		.replace(/^www\./, "")
	return { ...manifest, content: { ...manifest.content, host } }
}
