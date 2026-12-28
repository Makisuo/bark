import { annotation } from "@mapletechlabs/tessera"
import { Schema } from "effect"

/**
 * Covering waits for Rune's first frame. Building runs the welcome or the shorter replay.
 * A completed welcome waits at Invitation. A skip goes directly to Onboarding.
 * Returning brings the mark back to the middle before Opening reveals the browser.
 * Replay goes straight from Built to Opening.
 */
export const IntroPhase = Schema.Literals([
	"Starting",
	"Idle",
	"Covering",
	"Building",
	"Built",
	"Invitation",
	"Onboarding",
	"Returning",
	"Opening",
])

export const isStepping = (phase: typeof IntroPhase.Type) => phase === "Onboarding" || phase === "Returning"

const Cover = Schema.Struct({
	phase: IntroPhase,
	dark: Schema.Boolean,
	replay: Schema.Boolean,
	onboarding: Schema.Boolean,
})
const Layout = Schema.Literals(["sidebar", "strip"])
export const IntroCover = annotation("bark.introCover", ["dialog"], Cover)
export const TabLayout = annotation("bark.tabLayout", ["tabBar"], Layout)
/** The command's visible frame height. Zero leaves just the header. Omitted on ordinary sheets. */
export const CommandHeight = annotation("bark.commandHeight", ["sheet"], Schema.Finite)

// Hosts receive encoded maps. Ignore unrecognised keys and reset a missing hint on the next patch.
const isMap = Schema.is(Schema.Record(Schema.String, Schema.Unknown))
const reader = <A>(key: string, schema: Schema.Schema<A>) => {
	const matches = Schema.is(schema)
	return (annotations: unknown) => {
		if (!isMap(annotations) || !Object.hasOwn(annotations, key)) return undefined
		const value = annotations[key]
		return matches(value) ? value : undefined
	}
}
export const introCover = reader(IntroCover.key, Cover)
export const tabLayout = reader(TabLayout.key, Layout)
export const commandHeight = reader(CommandHeight.key, Schema.Finite)
