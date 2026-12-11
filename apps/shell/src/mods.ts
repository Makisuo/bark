import {
	InstalledMod,
	MOD_FIELD,
	modLink,
	type ModManifest,
	type ModSurface,
	modProblem,
	type ModView,
} from "@bark/protocol"
import { Effect, type Fiber, Option, Predicate, Schedule, Schema } from "effect"
import { listOf } from "./recovery.ts"
import { readModFeed } from "./mod-feed.ts"

const decode = Schema.decodeUnknownOption(InstalledMod, { onExcessProperty: "error" })
const entries = listOf((entry) => Option.filter(decode(entry), (mod) => modProblem(mod.manifest) === null))
export const savedMods = {
	name: "mods.json",
	readable: entries.readable,
	read: (text: string | undefined) => [
		...new Map(entries.read(text).map((mod) => [mod.manifest.id, mod])).values(),
	],
	write: Schema.encodeSync(Schema.fromJsonString(Schema.Array(InstalledMod))),
}

/** BOUNDARY: JSON from a public feed. Walk only the requested own keys, without recursively validating unrelated data. */
const decodeFeed = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** BOUNDARY: a feed field can be any JSON value. Only a primitive can appear in the sidebar. */
const field = (json: unknown, path: string): string => {
	let value = json
	for (const key of path.split(".")) {
		if (Array.isArray(value)) {
			if (!/^\d+$/.test(key) || !Object.hasOwn(value, key)) return ""
			value = value[Number(key)]
		} else {
			if (!Predicate.isObject(value) || !Object.hasOwn(value, key)) return ""
			value = value[key]
		}
	}
	return Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value)
		? String(value).slice(0, 2048)
		: ""
}

/** BOUNDARY: expand fields from an untrusted feed once. Omit a row with missing data, or just its link if that is missing. */
export const modRows = (manifest: ModManifest, json: unknown = null): ModView["rows"] => {
	const fill = (text: string) => {
		if (!manifest.sidebar?.source) return text
		let missing = false
		const result = text.replace(MOD_FIELD, (_, path: string) => {
			const value = field(json, path)
			if (!value) missing = true
			return value
		})
		return missing ? "" : result
	}
	return (
		manifest.sidebar?.rows?.flatMap((row) => {
			const text = fill(row.text)
				.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
				.trim()
				.slice(0, 240)
			return text === "" ? [] : [{ text, url: row.url ? modLink(fill(row.url)) : null }]
		}) ?? []
	)
}

const viewOf = (mod: InstalledMod): ModView => {
	const loading = mod.enabled && mod.manifest.sidebar?.source !== undefined
	const view: ModView = {
		...mod,
		rows: loading || !mod.enabled ? [] : modRows(mod.manifest),
		status: loading ? "Loading" : "Ready",
	}
	return mod.enabled && mod.manifest.ui ? { ...view, instance: crypto.randomUUID() } : view
}

interface Options {
	readonly initial: ReadonlyArray<InstalledMod>
	readonly publish: () => void
	readonly changed: (before: ReadonlyArray<InstalledMod>, after: ReadonlyArray<InstalledMod>) => void
	readonly read?: (url: string) => Effect.Effect<string, Error>
}

/** One host per profile. Replacing a manifest stops its old clock and in-flight request. */
export const makeModHost = Effect.fnUntraced(function* ({
	initial,
	publish,
	changed,
	read = readModFeed,
}: Options) {
	const runFork = Effect.runForkWith(yield* Effect.context<never>())
	let views = initial.map(viewOf)
	const tasks = new Map<string, Fiber.Fiber<void>>()
	const stop = (id: string) => {
		tasks.get(id)?.interruptUnsafe()
		tasks.delete(id)
	}
	yield* Effect.addFinalizer(() =>
		Effect.sync(() => {
			for (const id of tasks.keys()) stop(id)
		}),
	)
	const start = ({ enabled, manifest }: InstalledMod) => {
		const source = manifest.sidebar?.source
		if (!enabled || !source) return
		const finish = (rows: ModView["rows"]) => {
			if (!views.some((view) => view.enabled && view.manifest === manifest)) return
			views = views.map((view) =>
				view.manifest !== manifest
					? view
					: rows.length
						? { ...view, status: "Ready", rows }
						: { ...view, status: "Failed" },
			)
			publish()
		}
		const refresh = read(source.url).pipe(
			Effect.match({
				onFailure: () => finish([]),
				onSuccess: (body) =>
					finish(
						Option.match(decodeFeed(body), {
							onNone: () => [],
							onSome: (json) => modRows(manifest, json),
						}),
					),
			}),
		)
		tasks.set(
			manifest.id,
			runFork(refresh.pipe(Effect.repeat(Schedule.spaced(source.minutes * 60_000)), Effect.asVoid)),
		)
	}
	const find = (id: string) => views.find((view) => view.manifest.id === id)
	const replace = (id: string, mod?: InstalledMod) => {
		stop(id)
		const before = views
		const index = views.findIndex((view) => view.manifest.id === id)
		const hidden = before[index]?.hidden?.filter((surface) => mod?.manifest.ui?.[surface])
		const installed = mod && hidden?.length ? { ...mod, hidden } : mod
		views = views.toSpliced(
			index < 0 ? views.length : index,
			1,
			...(installed ? [viewOf(installed)] : []),
		)
		changed(before, views)
		if (mod) start(mod)
		publish()
	}
	return {
		start: () => views.forEach(start),
		views: () => views,
		show: (id: string, surface: ModSurface, visible: boolean) => {
			const mod = find(id)
			if (!mod?.manifest.ui?.[surface] || (mod.hidden?.includes(surface) ?? false) === !visible) return
			const before = views
			const hidden = visible
				? (mod.hidden?.filter((each) => each !== surface) ?? [])
				: [...(mod.hidden ?? []), surface]
			views = views.map((each) => (each === mod ? { ...mod, hidden } : each))
			changed(before, views)
			publish()
		},
		share: (id: string, instance: string, value: string) => {
			const mod = find(id)
			if (
				!mod?.enabled ||
				mod.instance !== instance ||
				mod.shared === value ||
				value.length > 4096 ||
				Option.isNone(decodeFeed(value))
			)
				return
			views = views.map((each) => (each === mod ? { ...mod, shared: value } : each))
			publish()
		},
		find,
		save: (manifest: ModManifest, enabled = find(manifest.id)?.enabled ?? true) => {
			if (modProblem(manifest) !== null) return
			replace(manifest.id, { manifest, enabled })
		},
		enable: (id: string, enabled: boolean) => {
			const mod = find(id)
			if (mod && mod.enabled !== enabled) replace(id, { manifest: mod.manifest, enabled })
		},
		remove: (id: string) => {
			if (find(id)) replace(id)
		},
		refresh: (id: string) => {
			const mod = find(id)
			if (!mod?.enabled || !mod.manifest.sidebar?.source || mod.status === "Loading") return
			stop(id)
			views = views.map((each) => (each === mod ? { ...each, status: "Loading" } : each))
			start(mod)
			publish()
		},
	}
})
export type ModHost = Effect.Success<ReturnType<typeof makeModHost>>
