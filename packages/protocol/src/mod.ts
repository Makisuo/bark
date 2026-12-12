/** Bark mods describe UI contributions, site changes or a built-in engine provider. */
import { Schema } from "effect"
import { isBoostableHost } from "./boost.ts"

export const WIDGET_URL = "bark-widget://runtime/"

const label = Schema.String.check(
	Schema.isBetweenLength(1, 80),
	Schema.isPattern(/^[^\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]+$/u),
	Schema.isTrimmed(),
)
const compact = Schema.Struct({ width: Schema.Int.check(Schema.isBetween({ minimum: 28, maximum: 112 })) })
const height = Schema.Int.check(Schema.isBetween({ minimum: 48, maximum: 360 }))
const bundle = Schema.String.check(Schema.isBetweenLength(1, 32768)).annotate({
	description: "Bundled Effect UI JavaScript. Runs inside an isolated frame with the Bark UI kit.",
})
const address = Schema.String.check(Schema.isBetweenLength(1, 2048))
const code = Schema.String.check(Schema.isBetweenLength(1, 3000))
const row = Schema.Struct({
	text: Schema.String.check(Schema.isBetweenLength(1, 240)).annotate({
		description:
			"Plain text. With a source, use {current.temperature_2m} or {hits.0.title} for JSON fields.",
	}),
	url: Schema.optionalKey(
		address.annotate({ description: "HTTPS link or a single JSON field such as {hits.0.url}" }),
	),
})

/** An engine provides the implementation. A mod can only request its built-in, user-activated controls. */
export const ModProvider = Schema.Literal("1password")
export type ModProvider = typeof ModProvider.Type

export const ModManifest = Schema.Struct({
	manifestVersion: Schema.Literal(1),
	id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9.-]{0,63}$/u)).annotate({
		description:
			"Stable lowercase id, up to 64 letters, digits, dots and hyphens, beginning with a letter",
	}),
	name: label,
	provider: Schema.optionalKey(
		ModProvider.annotate({
			description: "Use only with id onepassword, name 1Password, and no other contributions.",
		}),
	),
	ui: Schema.optionalKey(
		Schema.Struct({
			source: bundle,
			state: Schema.optionalKey(
				Schema.Literals(["session", "profile"]).annotate({
					description:
						"Session by default. Profile keeps shared UI state across restarts and same-ID updates.",
				}),
			),
			sidebar: Schema.optionalKey(Schema.Struct({ height })),
			toolbar: Schema.optionalKey(compact),
			newTab: Schema.optionalKey(Schema.Struct({ height })),
			littleArc: Schema.optionalKey(compact),
			commands: Schema.optionalKey(
				Schema.Array(
					Schema.Struct({
						id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9.-]{0,47}$/u)),
						title: label,
						contextMenu: Schema.optionalKey(
							Schema.Literals(["page", "link", "image", "selection"]),
						),
						keywords: Schema.optionalKey(Schema.Array(label).check(Schema.isBetweenLength(1, 8))),
						height,
					}),
				).check(Schema.isBetweenLength(1, 6)),
			),
		}),
	),
	sidebar: Schema.optionalKey(
		Schema.Struct({
			position: Schema.optionalKey(Schema.Literals(["abovePins", "belowPins"])),
			rows: Schema.optionalKey(Schema.Array(row).check(Schema.isBetweenLength(1, 6))),
			widget: Schema.optionalKey(
				Schema.Struct({
					height,
					source: bundle,
				}),
			),
			source: Schema.optionalKey(
				Schema.Struct({
					url: address.annotate({
						description: "Fixed public HTTPS JSON endpoint, no credentials or redirects",
					}),
					minutes: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 1440 })),
				}),
			),
		}),
	),
	commands: Schema.optionalKey(
		Schema.Array(Schema.Struct({ title: label, url: address })).check(Schema.isBetweenLength(1, 6)),
	),
	content: Schema.optionalKey(
		Schema.Struct({
			host: Schema.String.check(Schema.isBetweenLength(1, 253)).annotate({
				description: "One site and its subdomains, like a site boost",
			}),
			css: Schema.optionalKey(code),
			js: Schema.optionalKey(
				code.annotate({
					description: "Runs in the site's page world once per document. No extension APIs.",
				}),
			),
		}),
	),
})
export type ModManifest = typeof ModManifest.Type

export const ONE_PASSWORD_MOD: ModManifest = {
	manifestVersion: 1,
	id: "onepassword",
	name: "1Password",
	provider: "1password",
}

export const ModSurface = Schema.Literals(["sidebar", "toolbar", "littleArc", "newTab", "commands"])
export type ModSurface = typeof ModSurface.Type

/** URL shortcuts and interactive commands share the Commands switch. */
export const hasModSurface = (manifest: ModManifest, surface: ModSurface) =>
	Boolean(manifest.ui?.[surface] || (surface === "commands" && manifest.commands))

export const InstalledMod = Schema.Struct({
	manifest: ModManifest,
	enabled: Schema.Boolean,
	hidden: Schema.optionalKey(Schema.Array(ModSurface)),
})
export type InstalledMod = typeof InstalledMod.Type

/** Only rendered text and validated links come back from a feed. Never persist its response. */
export const ModView = Schema.Struct({
	...InstalledMod.fields,
	/** Fresh for each activation. A previous frame cannot write to its successor. */
	instance: Schema.optionalKey(Schema.String),
	shared: Schema.optionalKey(Schema.String),
	providerState: Schema.optionalKey(
		Schema.Literals(["Unsupported", "Missing", "Installing", "Installed", "Failed"]),
	),
	providerVersion: Schema.optionalKey(Schema.String),
	rows: Schema.Array(Schema.Struct({ text: Schema.String, url: Schema.NullOr(Schema.String) })),
	status: Schema.Literals(["Ready", "Loading", "Failed"]),
})
export type ModView = typeof ModView.Type

export const modCommand = (mod: ModView | undefined, command: string) =>
	mod?.enabled && !mod.hidden?.includes("commands")
		? mod.manifest.ui?.commands?.find((entry) => entry.id === command)
		: undefined

export const providerControl = (mod: ModView) => {
	if (!mod.enabled || !mod.manifest.provider) return null
	const title = mod.manifest.name
	if (mod.providerState === "Installed") return { title: `Open ${title}`, action: "Open" as const }
	if (mod.providerState === "Missing") return { title: `Install ${title}`, action: "Install" as const }
	if (mod.providerState === "Failed")
		return { title: `Retry installing ${title}`, action: "Install" as const }
	return {
		title: mod.providerState === "Installing" ? `Installing ${title}…` : `${title} unavailable`,
		action: null,
	}
}

/** DNS names only. No userinfo, IP literals, nonstandard ports or backslashes. */
const httpsAddress =
	/^https:\/\/((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62})(?:[/?#][^\s\\\p{Cc}\p{Cf}]*)?$/iu

export const modLink = (value: string): string | null =>
	value.length <= 2048 && httpsAddress.test(value) ? value : null

export const MOD_FIELD = /\{([\w-]+(?:\.[\w-]+)*)\}/g

/** Also checked on disk reads, so a broken manifest cannot start a background request. */
export const modProblem = ({
	id,
	name,
	provider,
	ui,
	sidebar,
	commands,
	content,
}: ModManifest): string | null => {
	if (provider || id === ONE_PASSWORD_MOD.id || name.toLowerCase() === "1password") {
		if (
			provider !== ONE_PASSWORD_MOD.provider ||
			id !== ONE_PASSWORD_MOD.id ||
			name !== ONE_PASSWORD_MOD.name ||
			ui ||
			sidebar ||
			commands ||
			content
		)
			return "Use the built-in 1Password mod without custom links, feeds or scripts."
		return null
	}
	if (!ui && !sidebar && !commands && !content) return "Add a sidebar, commands or content."
	if (ui) {
		if (!ui.source.trim()) return "Add the UI bundle."
		if (!ui.sidebar && !ui.toolbar && !ui.littleArc && !ui.newTab && !ui.commands)
			return "Choose a surface for the mod."
		if (sidebar?.widget) return "Use one UI bundle per mod."
		if (ui.commands && new Set(ui.commands.map((entry) => entry.id)).size !== ui.commands.length)
			return "Use a unique ID for each command."
	}
	if (content) {
		if (
			content.host.length > 253 ||
			!isBoostableHost(content.host) ||
			content.host !== content.host.toLowerCase() ||
			content.host.startsWith("www.")
		)
			return "Use a site like example.com without www."
		if (!content.css?.trim() && !content.js?.trim()) return "Add CSS or JavaScript for the site."
	}
	if (commands?.some(({ url }) => !modLink(url))) return "Commands need HTTPS links."
	if (sidebar && !sidebar.rows && !sidebar.widget && !ui?.sidebar) return "Add sidebar rows or a widget."
	if (sidebar?.widget && !sidebar.widget.source.trim()) return "Add widget code."
	if (sidebar?.source && !sidebar.rows) return "Choose the feed fields to pass to the widget using rows."
	const source = sidebar?.source
	if (source) {
		if (!modLink(source.url)) return "Use a public HTTPS feed without credentials."
		const host = httpsAddress.exec(source.url)?.[1] ?? ""
		if (source.url.includes("#") || /\.(localhost|local|internal)$/i.test(host))
			return "Use a public DNS name on the default HTTPS port."
	}
	for (const { text, url } of sidebar?.rows ?? []) {
		if (!text.trim()) return "Sidebar rows need text."
		if (url !== undefined && !modLink(url) && !(source && url.match(MOD_FIELD)?.[0] === url))
			return "Use an HTTPS link or a single feed field."
	}
	return null
}

export const parseMod = Schema.decodeUnknownResult(Schema.fromJsonString(ModManifest), {
	onExcessProperty: "error",
})
