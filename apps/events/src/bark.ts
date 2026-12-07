/**
 * What Bark sends, so the proxy forwards nothing else under Bark's key. Anyone can post to the proxy, so
 * this cannot prove a batch came from a Bark; it makes sure a batch reads as one, and keeps only what Bark
 * itself would say.
 *
 * Events are checked one by one: an event Bark sends (`apps/shell/src/usage.ts` and `telemetry.ts`), from
 * an install's random id, with only the attributes that event has, each a short word, a number or a
 * yes/no. What is not Bark's is left out of the batch, attributes included, so an event a newer Bark adds
 * is lost until it is named here, never let through. Spans and logs have to be the `bark` service's.
 */
import { Option, Schema } from "effect"

/** The most events one batch has: Bark keeps at most this many waiting (`MapleEvents`). */
const MAX_EVENTS = 1000
/** The most spans or log records one OTLP batch has; Bark sends a few hundred at most. */
const MAX_RECORDS = 5000
/** The most resources one OTLP batch has; Bark has one. */
const MAX_RESOURCES = 4

const INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** An attribute's value: one of Bark's own words (a command, a zone, a version), a count or a yes/no. */
const Value = Schema.Union([
	Schema.String.check(Schema.isMaxLength(64), Schema.isPattern(/^[\w.+-]*$/)),
	Schema.Finite,
	Schema.Boolean,
])

/** Attributes with only these keys: any other is left out. */
const attributes = (keys: ReadonlyArray<string>) =>
	Schema.Struct(Object.fromEntries(keys.map((key) => [key, Schema.optionalKey(Value)])))

/** Each event Bark sends, with the attributes it can carry. */
const EVENTS = {
	app_installed: ["version"],
	app_updated: ["from", "to"],
	app_launched: [
		"profiles",
		"favorites",
		"pinned",
		"today",
		"folders",
		"live_folders",
		"extensions",
		"themes",
		"address_bar",
		"sidebar_visible",
		"default_browser",
		"agent_control",
	],
	command_used: [
		"command",
		"zone",
		"mode",
		"permission",
		"setting",
		"answer",
		"action",
		"direction",
		"after",
		"side",
		"engine",
		"range",
	],
	action_used: ["action", "from"],
	agent_connected: [],
	// Sent whether or not the user shares usage, under a new id each time (`apps/shell/src/active.ts`).
	app_active: ["new_week", "new_month"],
	process_gone: ["process", "reason"],
} satisfies Record<string, ReadonlyArray<string>>

/** What every event has; Bark never sends a page, a visitor, a group or a session. */
const base = {
	timestamp: Schema.String.check(Schema.isMaxLength(32)),
	source: Schema.Literal("server"),
	service_name: Schema.Literal("bark"),
	user_id: Schema.String.check(Schema.isPattern(INSTALL_ID)),
	visitor_id: Schema.Literal(""),
	group_id: Schema.Literal(""),
	session_id: Schema.Literal(""),
	url: Schema.Literal(""),
	page_path: Schema.Literal(""),
}

/** The install's person in Maple: what it runs on (`telemetry.ts`). */
const Identify = Schema.Struct({
	...base,
	name: Schema.Literal("$identify"),
	attributes: attributes([]),
	set: attributes(["version", "platform", "arch", "os_version", "electron", "chromium"]),
	set_once: Schema.optionalKey(attributes(["first_version"])),
})

const Event = Schema.Union([
	Identify,
	...Object.entries(EVENTS).map(([name, keys]) =>
		Schema.Struct({ ...base, name: Schema.Literal(name), attributes: attributes(keys) }),
	),
])

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(Event))
const encodeEvent = Schema.encodeSync(Schema.fromJsonString(Event))

/**
 * BOUNDARY: a batch of events as NDJSON, from anyone. The batch with only Bark's events in it, each with
 * only what Bark sends, or nothing when none are.
 */
export const barkEvents = (text: string): Option.Option<string> => {
	const lines = text.split("\n").filter((line) => line.trim() !== "")
	if (lines.length > MAX_EVENTS) return Option.none()
	const kept = lines.flatMap((line) =>
		Option.match(decodeEvent(line), { onNone: () => [], onSome: (event) => [encodeEvent(event)] }),
	)
	return kept.length === 0 ? Option.none() : Option.some(`${kept.join("\n")}\n`)
}

const Attribute = Schema.Struct({
	key: Schema.String,
	value: Schema.Struct({ stringValue: Schema.optionalKey(Schema.String) }),
})
const Resource = Schema.Struct({ attributes: Schema.Array(Attribute) })

const Traces = Schema.Struct({
	resourceSpans: Schema.Array(
		Schema.Struct({
			resource: Resource,
			scopeSpans: Schema.Array(Schema.Struct({ spans: Schema.Array(Schema.Unknown) })),
		}),
	),
})
const Logs = Schema.Struct({
	resourceLogs: Schema.Array(
		Schema.Struct({
			resource: Resource,
			scopeLogs: Schema.Array(Schema.Struct({ logRecords: Schema.Array(Schema.Unknown) })),
		}),
	),
})
const decodeTraces = Schema.decodeUnknownOption(Schema.fromJsonString(Traces))
const decodeLogs = Schema.decodeUnknownOption(Schema.fromJsonString(Logs))

type Resource = typeof Resource.Type

const stringAttribute = (resource: Resource, key: string) =>
	resource.attributes.find((attribute) => attribute.key === key)?.value.stringValue

/** Bark's resource: the `bark` service, and an install's random id if it names one. */
const isBark = (resource: Resource) => {
	const user = stringAttribute(resource, "user.id")
	return (
		stringAttribute(resource, "service.name") === "bark" && (user === undefined || INSTALL_ID.test(user))
	)
}

const isBarkBatch = (resources: ReadonlyArray<{ resource: Resource; records: number }>) =>
	resources.length > 0 &&
	resources.length <= MAX_RESOURCES &&
	resources.every(({ resource }) => isBark(resource)) &&
	resources.reduce((total, { records }) => total + records, 0) <= MAX_RECORDS

/** BOUNDARY: an OTLP JSON batch of spans, from anyone. Whether it is Bark's, and not too many. */
export const isBarkTraces = (text: string) =>
	Option.match(decodeTraces(text), {
		onNone: () => false,
		onSome: ({ resourceSpans }) =>
			isBarkBatch(
				resourceSpans.map(({ resource, scopeSpans }) => ({
					resource,
					records: scopeSpans.reduce((total, scope) => total + scope.spans.length, 0),
				})),
			),
	})

/** BOUNDARY: an OTLP JSON batch of log records, from anyone. Whether it is Bark's, and not too many. */
export const isBarkLogs = (text: string) =>
	Option.match(decodeLogs(text), {
		onNone: () => false,
		onSome: ({ resourceLogs }) =>
			isBarkBatch(
				resourceLogs.map(({ resource, scopeLogs }) => ({
					resource,
					records: scopeLogs.reduce((total, scope) => total + scope.logRecords.length, 0),
				})),
			),
	})
