/**
 * The hidden sidebar's floating panel, as Arc has it: with the sidebar hidden (⌘S), the pointer resting at
 * the window's edge brings it out over the page, and moving well past it sends it away. The geometry, the
 * waits and the motion are Arc's, measured from its frames, and `stepFloatingEdge` decides
 * from where the pointer goes. It holds no clock: a wait it asks for comes back as `Waited` from whoever runs
 * the timer, the UI's `Effect.sleep` (`App.ts`) or a test.
 */
import { Match, Schema } from "effect"

/** How wide the strip inside the window's edge is that brings the sidebar out: Arc's 5 pt. */
export const FLOATING_EDGE = 5
/** How far inside the window the floating sidebar rests, on every side: Arc's 5 pt. */
export const FLOATING_MARGIN = 5
/** The floating sidebar's corner radius, Arc's. */
export const FLOATING_RADIUS = 12
/**
 * How far past the floating sidebar's edge the pointer may go before it leaves: Arc keeps a 264 pt sidebar
 * out until x ≈ 345, 81 pt past its width, which is the 5 pt margin and this.
 */
const FLOATING_SLACK = 76
/**
 * How long the pointer rests in the strip before the sidebar comes out. Arc starts ~145 ms after the pointer
 * arrives, ~35 ms of that its own reaction, and an edge brushed for ~80 ms shows nothing.
 */
export const FLOATING_REVEAL_WAIT_MS = 120
/**
 * How long a pointer thrown out past the window's edge rests out there before the sidebar comes out. Arc
 * starts 135–160 ms after the pointer stops there. The window hears nothing of the pointer once it is out,
 * so the wait starts as it leaves.
 */
export const FLOATING_OFF_EDGE_WAIT_MS = 120
/** How long the floating sidebar stays after what held it out ends with the pointer away (`Releasing`). */
export const FLOATING_RELEASE_WAIT_MS = 300
/**
 * How long the floating sidebar stays with the pointer beside the window (`Beside`). Arc keeps it out while
 * the pointer is within ~256 pt of the window's edge, but the window hears nothing of a pointer out of it, so
 * Bark's own wait stands for that zone: long enough to throw the pointer past the edge and come back, short
 * enough that one gone to another app, or another screen, doesn't leave the sidebar out over the page.
 */
export const FLOATING_BESIDE_WAIT_MS = 1500

/**
 * How near the window's edge the pointer was last seen for its leaving to count as through that edge. A
 * pointer thrown at 1,500 pt/s moves 12.5 pt between two frames at 120 Hz, so this catches up to twice that.
 */
const FLOATING_EXIT_REACH = 24
/**
 * How far under the window's top a pointer leaving through its edge brings the sidebar out: Arc's zone beside
 * the window starts ~32 pt under the top, so one leaving by the traffic lights brings nothing.
 */
const FLOATING_OFF_EDGE_TOP = 32
/** The floating sidebar's edge: a soft shadow only, with no rim (Arc's, fitted on the sidebar grown 5 pt). */
export const FLOATING_SHADOW = { opacity: 0.07, radius: 3 } as const

/** The spring the sidebar comes out on (mass 1), fitted to Arc's frames at 120 fps. */
const FLOATING_SPRING = { stiffness: 759, damping: 46.3, velocity: 23.3 } as const
/** How long the reveal's spring takes to come within a third of a point of rest on the widest sidebar. */
export const FLOATING_REVEAL_MS = 320
/** The hide: a bezier over 102 ms, within 3 pt of Arc's frames. */
export const FLOATING_HIDE_CURVE = [0.14, 0, 0.53, 1] as const
export const FLOATING_HIDE_MS = 102

/**
 * Where the reveal's spring is `t` seconds in: 0 where it starts, 1 at rest, a little past 1 at its swing
 * (Arc's ~2 %). Under-damped, as Arc's is (ζ 0.84).
 */
export const floatingSpringAt = (t: number) => {
	if (t <= 0) return 0
	const { stiffness, damping, velocity } = FLOATING_SPRING
	const natural = Math.sqrt(stiffness)
	const decay = damping / 2
	const ringing = Math.sqrt(stiffness - decay * decay)
	const zeta = decay / natural
	const left = Math.exp(-zeta * natural * t)
	return 1 - left * (Math.cos(ringing * t) + ((decay - velocity) / ringing) * Math.sin(ringing * t))
}

/** The side of the window the sidebar is on. Bark's is always on the left; a right one mirrors everything. */
export type SidebarSide = "Left" | "Right"

export interface FloatingFrame {
	/** The window's content size. */
	readonly width: number
	readonly height: number
	readonly sidebarWidth: number
	readonly side: SidebarSide
}

/**
 * How far `x` in a window `width` wide is from the edge the sidebar is on: what the edge's steps take, so a
 * sidebar on the right sees everything in a mirror.
 */
export const fromSidebarEdge = (side: SidebarSide, width: number, x: number) =>
	side === "Left" ? x : width - x

/** The floating sidebar at rest: its margin in from the window's edges, the window's height less two. */
export const floatingRest = (frame: FloatingFrame) => {
	const height = Math.max(0, frame.height - FLOATING_MARGIN * 2)
	const x = frame.side === "Left" ? FLOATING_MARGIN : frame.width - FLOATING_MARGIN - frame.sidebarWidth
	return { x, y: FLOATING_MARGIN, width: frame.sidebarWidth, height }
}

/**
 * Where the floating sidebar's near edge is at `shown`, 0 out of sight past the window's edge and 1 at rest:
 * the left edge's x for a sidebar on the left, the right edge's distance from the window's for one on the right.
 */
export const floatingOffset = (sidebarWidth: number, shown: number) =>
	-sidebarWidth + (sidebarWidth + FLOATING_MARGIN) * shown

/** How far the pointer may be from the sidebar's edge of the window and still keep the sidebar out. */
export const floatingKeep = (sidebarWidth: number) => FLOATING_MARGIN + sidebarWidth + FLOATING_SLACK

/**
 * Whether the pointer, last seen `edge` from the sidebar's edge of the window and `y` under its top, left the
 * window through that edge. Arc's zone beside the window runs on ~17 pt under the window's foot, so one that
 * leaves by the bottom corner counts.
 */
export const leftThroughEdge = (edge: number, y: number) =>
	edge <= FLOATING_EXIT_REACH && y >= FLOATING_OFF_EDGE_TOP

const FloatingEdgePhase = Schema.Literals([
	/** Hidden, and nothing under way. */
	"Idle",
	/** The pointer is in the strip, waiting out `FLOATING_REVEAL_WAIT_MS`. */
	"Waiting",
	/** The pointer left the window through its edge, waiting out `FLOATING_OFF_EDGE_WAIT_MS`. */
	"OffEdge",
	/** Out, with the pointer in the window. */
	"Shown",
	/**
	 * Out, with the pointer beside the window: it stays out for `FLOATING_BESIDE_WAIT_MS`, unless the pointer
	 * comes back in.
	 */
	"Beside",
	/**
	 * Out, after what held it out ended with the pointer away: it goes after `FLOATING_RELEASE_WAIT_MS`
	 * unless the pointer comes back. A surface over Rune's view (a menu, Downloads) takes the pointer from
	 * it, so the pointer may be over the sidebar again without the UI having heard it yet.
	 */
	"Releasing",
])
type FloatingEdgePhase = typeof FloatingEdgePhase.Type

export const FloatingEdge = Schema.Struct({
	phase: FloatingEdgePhase,
	/**
	 * The pointer went away while a menu, a drag or a name being typed that started in the floating sidebar
	 * held it out: it goes once that is over, unless the pointer is back by then.
	 */
	pendingHide: Schema.Boolean,
})
export type FloatingEdge = typeof FloatingEdge.Type

export const FLOATING_EDGE_IDLE: FloatingEdge = { phase: "Idle", pendingHide: false }

/**
 * What the pointer did, as the UI's hover zones hear it, with where it was when it says so: `edge` from the
 * sidebar's edge of the window (`fromSidebarEdge`), and `y` under the window's top.
 */
export type FloatingEdgeInput =
	| { readonly _tag: "EnteredStrip" }
	| { readonly _tag: "LeftStrip"; readonly edge: number; readonly y: number }
	| { readonly _tag: "EnteredWindow"; readonly edge: number; readonly y: number }
	| { readonly _tag: "LeftWindow"; readonly edge: number; readonly y: number }
	/** Back over the floating sidebar or within its slack. */
	| { readonly _tag: "EnteredKeep" }
	/** Off the floating sidebar and its slack: further into the window, or out of it. */
	| { readonly _tag: "LeftKeep"; readonly edge: number; readonly y: number }
	/** The wait asked for is over. */
	| { readonly _tag: "Waited" }
	/** Nothing holds the sidebar out any more: the menu closed, the drag or the rename ended. */
	| { readonly _tag: "Released" }
	/** The window stopped being key: another app, or another window, was clicked. */
	| { readonly _tag: "Blurred" }
	/** The sidebar was shown beside the page (⌘S), or is no longer hidden: nothing floats. */
	| { readonly _tag: "Docked" }

/** What the step asks of whoever runs it. */
export type FloatingEdgeEffect =
	| { readonly _tag: "Wait"; readonly ms: number }
	/** Bring it out; with `wait`, step `Waited` after that long (`Beside`'s wait). */
	| { readonly _tag: "Show"; readonly wait?: number }
	| { readonly _tag: "Hide" }
	| { readonly _tag: "None" }

export interface FloatingEdgeContext {
	readonly sidebarWidth: number
	/** A menu, a drag or a name being typed that started in the floating sidebar keeps it out. */
	readonly held: boolean
	/**
	 * A surface over the window has the pointer: a menu, the command bar, a sheet or an extension's popup. It
	 * also holds the sidebar out (`held`). Rune's view hears the pointer leave where it was as the surface
	 * takes it, and hears nothing more until the pointer moves after the surface closed.
	 */
	readonly covered: boolean
	/** Whether the window is key: one that isn't brings nothing out. */
	readonly key: boolean
}

export interface FloatingEdgeStep {
	readonly edge: FloatingEdge
	readonly effect: FloatingEdgeEffect
}

const NONE: FloatingEdgeEffect = { _tag: "None" }
const at = (phase: FloatingEdgePhase, effect: FloatingEdgeEffect = NONE): FloatingEdgeStep => ({
	edge: { phase, pendingHide: false },
	effect,
})
const wait = (phase: FloatingEdgePhase, ms: number) => at(phase, { _tag: "Wait", ms })
const stay = (edge: FloatingEdge): FloatingEdgeStep => ({ edge, effect: NONE })

/** Away from the floating sidebar: it goes, or waits on what holds it out. */
const away = (edge: FloatingEdge, context: FloatingEdgeContext): FloatingEdgeStep =>
	context.held ? stay({ ...edge, pendingHide: true }) : at("Idle", { _tag: "Hide" })

/** Whether the floating sidebar is out, or on its way, in `edge`. */
export const floatingEdgeOut = (edge: FloatingEdge) =>
	edge.phase === "Shown" || edge.phase === "Beside" || edge.phase === "Releasing"

const beyondKeep = (context: FloatingEdgeContext, edge: number) => edge >= floatingKeep(context.sidebarWidth)

/** The pointer did `input` with the edge at `edge`: where the edge is now, and what to do about it. */
export const stepFloatingEdge = (
	edge: FloatingEdge,
	input: FloatingEdgeInput,
	context: FloatingEdgeContext,
): FloatingEdgeStep => {
	if (input._tag === "Docked") return at("Idle")
	const out = floatingEdgeOut(edge)
	/** Back over it, or near enough: it stays. */
	const kept = () => (out ? at(edge.phase === "Beside" ? "Beside" : "Shown") : stay(edge))
	// Held with the sidebar hidden, the pointer at the edge brings nothing out: a surface over the window (the
	// command bar, say) takes the pointer from Rune's view, which then hears it leave where it was. Nor does
	// it in a window that isn't key, which Rune's view hears the pointer over all the same.
	const revealing = !out && (context.held || !context.key)
	return Match.value(input).pipe(
		Match.tagsExhaustive({
			EnteredStrip: () =>
				out ? kept() : revealing ? at("Idle") : wait("Waiting", FLOATING_REVEAL_WAIT_MS),
			LeftStrip: ({ edge: x }) =>
				Match.value(edge.phase).pipe(
					Match.when("Waiting", () => at("Idle")),
					// Off the strip and straight past the sidebar, before the sidebar or its slack heard it.
					Match.when("Shown", () => (beyondKeep(context, x) ? away(edge, context) : stay(edge))),
					Match.orElse(() => stay(edge)),
				),
			EnteredWindow: ({ edge: x }) =>
				Match.value(edge.phase).pipe(
					Match.when("OffEdge", () => at("Idle")),
					Match.when("Beside", () =>
						beyondKeep(context, x) ? away({ ...edge, phase: "Shown" }, context) : at("Shown"),
					),
					// Back after a surface had the pointer (`covered`), which went off over the page meanwhile.
					Match.whenOr("Shown", "Releasing", () =>
						beyondKeep(context, x) ? away(edge, context) : stay(edge),
					),
					Match.orElse(() => stay(edge)),
				),
			LeftWindow: ({ edge: x, y }) => {
				const throughEdge = leftThroughEdge(x, y)
				return Match.value(edge.phase).pipe(
					// A surface took the pointer, wherever it was: what it does next is heard once it moves after the
					// surface closed. A drag or a rename that leaves goes once that is over.
					Match.whenOr("Shown", "Releasing", () =>
						context.covered
							? stay(edge)
							: throughEdge && !context.held
								? wait("Beside", FLOATING_BESIDE_WAIT_MS)
								: away(edge, context),
					),
					Match.when("Beside", () => stay(edge)),
					Match.when("OffEdge", () => stay(edge)),
					Match.orElse(() =>
						throughEdge && !revealing ? wait("OffEdge", FLOATING_OFF_EDGE_WAIT_MS) : at("Idle"),
					),
				)
			},
			EnteredKeep: kept,
			LeftKeep: ({ edge: x }) =>
				(edge.phase === "Shown" || edge.phase === "Releasing") && beyondKeep(context, x)
					? away(edge, context)
					: stay(edge),
			Waited: () =>
				Match.value(edge.phase).pipe(
					Match.when("Waiting", () => (context.held ? at("Idle") : at("Shown", { _tag: "Show" }))),
					Match.when("OffEdge", () =>
						context.held || !context.key
							? at("Idle")
							: at("Beside", { _tag: "Show", wait: FLOATING_BESIDE_WAIT_MS }),
					),
					// The pointer stayed away from the window.
					Match.when("Beside", () => away(edge, context)),
					// Held again meanwhile (a rename chosen from the menu that closed): it waits on that instead.
					Match.when("Releasing", () => away({ ...edge, phase: "Shown" }, context)),
					Match.orElse(() => stay(edge)),
				),
			Released: () =>
				!out || context.held
					? stay(edge)
					: // The window stopped being key while it was held: another app was clicked.
						!context.key
						? away(edge, context)
						: edge.pendingHide
							? wait("Releasing", FLOATING_RELEASE_WAIT_MS)
							: stay(edge),
			Blurred: () =>
				out
					? // A surface over it is up: `Released` decides once it closes, with the window key or not.
						context.covered
						? stay(edge)
						: away(edge, context)
					: at("Idle"),
		}),
	)
}
