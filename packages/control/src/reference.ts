/**
 * The `bark` object code mode gives a script, written as TypeScript signatures: one line per request
 * with what it takes and gives back. It is made from the requests' own schemas, so it cannot drift from
 * what Bark accepts; the MCP server puts it in `run_code`'s description and `bark run --help` prints it.
 */
import { Schema } from "effect"
import { COMMANDS, ControlRpcs, type ControlTag, PageStatus, Snapshot } from "./index.ts"

/** JSON as `Schema.toJsonSchemaDocument` writes it. */
type Json = string | number | boolean | null | ReadonlyArray<Json> | JsonObject
interface JsonObject {
	readonly [field: string]: Json | undefined
}

/** The requests a script cannot make: a stream never ends, and a script does not start scripts. */
export const NOT_IN_CODE: ReadonlySet<ControlTag> = new Set(["watch", "run_code"])

const isObject = (json: Json | undefined): json is JsonObject =>
	json !== null && json !== undefined && typeof json === "object" && !Array.isArray(json)

const arrayOf = (json: Json | undefined): ReadonlyArray<Json> => (Array.isArray(json) ? json : [])

/** How deep a result's shape is spelled out before it is `{…}`. */
const RESULT_DEPTH = 2

/** Results too large to spell out, said in brief: the parts a script reaches for. */
const RESULT_IN_BRIEF = new Map<ControlTag, string>([
	[
		"state",
		"{ tabs: { id: string; url: string; title: string; zone: string; loading: boolean }[]; activeTabId: string | null; groups: { id: string; name: string; color: string; tabs: string[] }[]; downloads: {…}[]; extensions: {…}[]; … }",
	],
])

const typeOf = (json: Json | undefined, definitions: JsonObject, depth: number): string => {
	if (!isObject(json)) return "unknown"
	const ref = json.$ref
	if (typeof ref === "string") return typeOf(definitions[ref.split("/").at(-1) ?? ""], definitions, depth)
	if (json.const !== undefined) return JSON.stringify(json.const)
	const options = arrayOf(json.enum)
	if (options.length > 0) return options.map((each) => JSON.stringify(each)).join(" | ")
	const anyOf = arrayOf(json.anyOf)
	if (anyOf.length > 0) {
		const parts = anyOf.map((each) => typeOf(each, definitions, depth))
		return [...new Set(parts)].join(" | ")
	}
	const type = json.type
	if (type === "string") return json.contentEncoding === "base64" ? "Uint8Array" : "string"
	if (type === "integer" || type === "number") return "number"
	if (type === "boolean") return "boolean"
	if (type === "null") return "null"
	if (type === "array") {
		const item = typeOf(json.items, definitions, depth)
		return item.includes(" ") && !item.startsWith("{") ? `Array<${item}>` : `${item}[]`
	}
	if (type === "object") {
		if (depth <= 0) return "{…}"
		const properties = isObject(json.properties) ? json.properties : {}
		const required = new Set(arrayOf(json.required).filter((each) => typeof each === "string"))
		const fields = Object.entries(properties).map(
			([name, field]) =>
				`${name}${required.has(name) ? "" : "?"}: ${typeOf(field, definitions, depth - 1)}`,
		)
		return fields.length === 0 ? "{}" : `{ ${fields.join("; ")} }`
	}
	return "unknown"
}

/** BOUNDARY: the JSON Schema document is plain JSON, which `Json` describes. */
const signature = (schema: Schema.Top, depth: number): string => {
	const document: { readonly schema: Json; readonly definitions: JsonObject } = JSON.parse(
		JSON.stringify(Schema.toJsonSchemaDocument(schema)),
	)
	return typeOf(document.schema, document.definitions, depth)
}

/** Shapes many requests give back, written once at the top and named after that. */
const NAMED: ReadonlyArray<readonly [string, Schema.Top]> = [
	["PageStatus", PageStatus],
	["Snapshot", Snapshot],
]

/** One `bark.<tag>(payload)` line per request, each after its description, under the shared shapes. */
export const apiReference = (): string => {
	const named = NAMED.map(([name, schema]) => [name, signature(schema, RESULT_DEPTH)] as const)
	const lines = [...ControlRpcs.requests.values()]
		.filter((rpc) => !NOT_IN_CODE.has(rpc._tag))
		.map((rpc) => {
			const payload = signature(rpc.payloadSchema, Number.POSITIVE_INFINITY)
			const spelled = RESULT_IN_BRIEF.get(rpc._tag) ?? signature(rpc.successSchema, RESULT_DEPTH)
			const result =
				spelled === "unknown" || spelled === "null"
					? "void"
					: (named.find(([, type]) => type === spelled)?.[0] ?? spelled)
			const argument = payload === "{}" || payload === "unknown" ? "" : `payload: ${payload}`
			return `// ${COMMANDS[rpc._tag].description}\nbark.${rpc._tag}(${argument}): Promise<${result}>`
		})
	return [...named.map(([name, type]) => `type ${name} = ${type}`), ...lines].join("\n")
}
