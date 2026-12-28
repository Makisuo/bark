/** Ahead-of-time lowering. Rune only reads constants and supplies measured geometry. */
import {
	afterFlightMs,
	bob,
	easeOutCurve,
	glideRatio,
	glides,
	lift,
	pulse,
	raised,
	sequences,
	spinnerMs,
	springs,
	surfaces,
	sweepMs,
	tweens,
	type Beat,
	type RestPose,
} from "./sheets/Motion.ts"

const name = (key: string) => key.replaceAll(/([a-z])([A-Z])/g, "$1_$2").toUpperCase()
const num = (n: number) => {
	if (!Number.isFinite(n)) throw new Error("Non-finite motion constant")
	// Emit the shortest significant precision that round-trips through Rune's f32.
	const value = Math.fround(n)
	if (!Number.isFinite(value)) throw new Error("Motion constant exceeds f32")
	for (let digits = 1; digits <= 9; digits++) {
		const candidate = Number(value.toPrecision(digits))
		if (Math.fround(candidate) !== value) continue
		const text = String(candidate)
		return /[.e]/.test(text) ? text : text + "."
	}
	throw new Error("Cannot encode motion constant")
}
const seconds = (ms: number) => num(ms / 1000)
const spring = ({ k, c }: { k: number; c: number }) => {
	const omega = Math.sqrt(k)
	const ratio = c / (2 * omega)
	// Rune's bounce parameter uses reciprocal damping for overdamped springs.
	const bounce = ratio <= 1 ? 1 - ratio : 1 / ratio - 1
	return `Spring::new(${num((2 * Math.PI) / omega)}, ${num(bounce)})`
}
const pose = (value: RestPose) =>
	`Pose { opacity: ${num(value.opacity ?? 1)}, scale: ${num(value.scale ?? 1)}, y: ${num(value.y ?? 0)} }`

function sequence(key: string, beats: readonly Beat[]) {
	let previous = -1
	const lines = beats.map(([ms, scale, opacity]) => {
		if (ms <= previous) throw new Error(`Unordered ${key} motion`)
		previous = ms
		return `        Beat::new(${seconds(ms)})${scale === undefined ? "" : `.scale(${num(scale)})`}${opacity === undefined ? "" : `.opacity(${num(opacity)})`},`
	})
	return [`    pub const ${name(key)}: &[Beat] = &[`, ...lines, "    ];"]
}

export const rustMotion = () => [
	"/// Linked from sheets/Motion.ts. Times use seconds.",
	"pub mod motion {",
	"    use rune::{Beat, Curve, Easing, LoopSpec, Spring, SpringPair};",
	"    #[derive(Clone, Copy)]",
	"    pub struct Pose { pub opacity: f32, pub scale: f32, pub y: f32 }",
	"    #[derive(Clone, Copy)]",
	"    pub struct Surface {",
	"        pub at: (f32, f32), pub offset: (f32, f32), pub pivot: bool, pub rise: bool,",
	"        pub from: Pose, pub to: Pose, pub enter: Spring, pub exit: Spring,",
	"    }",
	...Object.entries(surfaces).flatMap(([key, { anchor, enter, exit }]) => [
		`    pub const ${name(key)}: Surface = Surface {`,
		`        at: (${(anchor.at ?? [0.5, 0.5]).map(num).join(", ")}), offset: (${(anchor.offset ?? [0, 0]).map(num).join(", ")}), pivot: ${!!anchor.pivot}, rise: ${!!anchor.rise},`,
		`        from: ${pose(enter.pose)}, to: ${pose(exit.pose)},`,
		`        enter: ${spring(enter.curve)}, exit: ${spring(exit.curve)},`,
		"    };",
	]),
	...Object.entries(springs).map(
		([key, value]) => `    pub const ${name(key)}: Spring = ${spring(value)};`,
	),
	...Object.entries(tweens).map(
		([key, value]) =>
			`    pub const ${name(key)}: Curve = Curve::tween(${seconds(value.ms)}, Easing::cubic(${value.bezier.map(num).join(", ")}));`,
	),
	`    pub const EASE_OUT: Easing = Easing::cubic(${easeOutCurve.map(num).join(", ")});`,
	"    pub const FOLDS: SpringPair = SpringPair::new(UNFOLD, FOLD);",
	`    pub const ROW_GLIDE: f64 = ${seconds(glides.row)};`,
	`    pub const KNOB_GLIDE: f64 = ${seconds(glides.knob)};`,
	`    pub const RAISED_SCALE: f32 = ${num(raised.scale)};`,
	`    pub const RAISED_TURN: f32 = ${num(raised.turn)};`,
	`    pub const RESIZE: f32 = ${num(glideRatio / 1000)};`,
	`    pub const LIFT_ROW: f32 = ${num(lift.row)};`,
	`    pub const LIFT_TILE: f32 = ${num(lift.tile)};`,
	`    pub const FLIGHT_DELAY: f32 = ${seconds(afterFlightMs)};`,
	`    pub const PULSE: LoopSpec = LoopSpec::opacity(${seconds(pulse.ms)}, 0., 1., ${num(pulse.low)});`,
	`    pub const SPINNER: LoopSpec = LoopSpec::rotation(${seconds(spinnerMs)});`,
	`    pub const SWEEP: LoopSpec = LoopSpec::slide(${seconds(sweepMs)}, [-1., 0.], [2.5, 0.]);`,
	`    pub const BOB_DURATION: f64 = ${seconds(bob.ms)};`,
	`    pub const BOB_DELAY: f64 = ${seconds(bob.delayMs)};`,
	"    pub const BOB: &[[f32; 2]] = &[",
	...bob.stops.map(([offset, value]) => `        [${num(offset)}, ${num(value)}],`),
	"    ];",
	...Object.entries(sequences).flatMap(([key, beats]) => sequence(key, beats)),
	"}",
	"",
]
