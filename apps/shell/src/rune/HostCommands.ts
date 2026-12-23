/**
 * Host- and renderer-specific commands the Rune shell sends down the native stdin pipe beside
 * `ChromeCommand` (`transport.ts`). Encoding them through schemas keeps host ops aligned with
 * `AppHost.swift`, `Window.swift`, and `Desktop.swift` instead of ad-hoc `JSON.stringify` literals.
 */
import { Exit, Schema } from "effect"
import { ChromeCommand, uiRole } from "../engine/portable/transport.ts"

const id = Schema.Int
const material = Schema.optional(Schema.Literal("glass"))

export const HostCommand = Schema.Union([
	Schema.Struct({
		op: Schema.Literal("sidebarClock"),
		id,
		generation: Schema.Int,
		duration: Schema.Finite,
	}),
	Schema.Struct({ op: Schema.Literal("terminate"), id, value: Schema.Boolean }),
	Schema.Struct({ op: Schema.Literal("scheme"), id, dark: Schema.Boolean }),
	Schema.Struct({ op: Schema.Literal("surface"), id, role: uiRole }),
	Schema.Struct({ op: Schema.Literal("focusShell"), id }),
	Schema.Struct({ op: Schema.Literal("dockIcon"), id: Schema.Literal(0), value: Schema.String }),
	Schema.Struct({ op: Schema.Literal("giveFocusBack"), id: Schema.Literal(0), value: Schema.String }),
	Schema.Struct({
		op: Schema.Literal("linkPreview"),
		material,
		dark: Schema.optional(Schema.Boolean),
		id,
		lead: Schema.optional(Schema.String),
		emphasis: Schema.optional(Schema.String),
		trail: Schema.optional(Schema.String),
		fill: Schema.optional(Schema.String),
		x: Schema.optional(Schema.Finite),
		y: Schema.optional(Schema.Finite),
		width: Schema.optional(Schema.Finite),
		height: Schema.optional(Schema.Finite),
	}),
	Schema.Struct({
		op: Schema.Literal("toast"),
		material,
		id,
		overlay: Schema.Int,
		interrupt: Schema.optional(Schema.Boolean),
		serial: Schema.optional(Schema.Int),
		zoom: Schema.optional(Schema.NullOr(Schema.Finite)),
		text: Schema.optional(Schema.String),
		glyph: Schema.optional(Schema.String),
		dark: Schema.optional(Schema.Boolean),
		failed: Schema.optional(Schema.Boolean),
		ink: Schema.optional(Schema.String),
		muted: Schema.optional(Schema.String),
		accent: Schema.optional(Schema.String),
		palette: Schema.optional(Schema.String),
		top: Schema.optional(Schema.String),
		bottom: Schema.optional(Schema.String),
		rim: Schema.optional(Schema.String),
		edge: Schema.optional(Schema.String),
	}),
])
export type HostCommand = typeof HostCommand.Type

const encodeHost = Schema.encodeExit(HostCommand)
const encodeChrome = Schema.encodeExit(ChromeCommand)

/** Encodes a Rune host command to JSON, logging and returning `undefined` on schema violation. */
export const encodeHostCommand = (command: HostCommand): string | undefined => {
	const encoded = encodeHost(command)
	if (Exit.isFailure(encoded)) {
		console.error(`Bark did not send an invalid ${command.op} host command`, encoded.cause)
		return undefined
	}
	return JSON.stringify(encoded.value)
}

/** Encodes a `ChromeCommand` to JSON, logging and returning `undefined` on schema violation. */
export const encodeChromeCommand = (command: ChromeCommand): string | undefined => {
	const encoded = encodeChrome(command)
	if (Exit.isFailure(encoded)) {
		console.error(`Bark did not send an invalid ${command.op} chrome command`, encoded.cause)
		return undefined
	}
	return JSON.stringify(encoded.value)
}
