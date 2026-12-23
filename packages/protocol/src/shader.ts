/**
 * A theme's own shader: the WGSL behind the `Custom` texture (`theme.ts`), which a person writes in the
 * theme editor and an agent through `theme_save`. It is one function,
 *
 *     fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f
 *
 * that says for a point of the window how far along the theme's colours it is and how much light falls
 * there. It never says a colour, so the sidebar stays readable on whatever it draws. The native side checks
 * one before it draws it, and draws Mesh in place of one that does not pass (`shader.rs`).
 */
import { Schema } from "effect"

/** `LONGEST` in `shader.rs`. */
export const MAX_SHADER_LENGTH = 6000

export const ThemeShader = Schema.String.check(Schema.isMaxLength(MAX_SHADER_LENGTH))
export type ThemeShader = typeof ThemeShader.Type

/** What is wrong with a shader, and the line of it that says so, counted from 1. */
export const ShaderProblem = Schema.Struct({ line: Schema.NullOr(Schema.Int), message: Schema.String })
export type ShaderProblem = typeof ShaderProblem.Type

/** `Line 3: no definition in scope for identifier` as a person or an agent is told of it. */
export const shaderProblemText = ({ line, message }: ShaderProblem) =>
	line === null ? message : `Line ${line}: ${message}`

/** Sliders a shader has at most (`KNOBS` in `shader.rs`); the editor has room for as many. */
export const MAX_SHADER_SLIDERS = 8

export interface ShaderSlider {
	/** The constant's name, `FOLD_DEPTH`. */
	readonly name: string
	/** The same for a person: `Fold depth`. */
	readonly label: string
	readonly value: number
	readonly min: number
	readonly max: number
}

const NUMBER = String.raw`-?(?:\d+\.?\d*|\.\d+)`
/** An end of a range. `1...5` is from 1 to .5: a dot that ends a number is not read as part of one. */
const END = String.raw`-?(?:\d+(?:\.\d+)?|\.\d+)`
/** `const SCALE = 2.4; // 0.5..6`: a number and the range it may take, on a line of its own. */
const SLIDER = new RegExp(
	String.raw`^(\s*const\s+([A-Za-z]\w*)\s*(?::\s*f32\s*)?=\s*)(${NUMBER})(\s*;\s*//\s*(${END})\.\.(${END})(?:\s[^\n]*)?)$`,
)

const labelOf = (name: string) => {
	const words = name.replaceAll("_", " ").trim().toLowerCase()
	return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The numbers of a shader a person can slide, which it names with the range each may take. */
export const shaderSliders = (shader: string): ReadonlyArray<ShaderSlider> =>
	shader
		.split("\n")
		.flatMap((line) => {
			const [, , name = "", value, , min, max] = SLIDER.exec(line) ?? []
			const slider = {
				name,
				label: labelOf(name),
				value: Number(value),
				min: Number(min),
				max: Number(max),
			}
			return slider.min < slider.max ? [slider] : []
		})
		.slice(0, MAX_SHADER_SLIDERS)

/** The shader with one of its sliders moved to `value`. */
export const withShaderSlider = (shader: string, name: string, value: number): string =>
	shader
		.split("\n")
		.map((line) => {
			const [, before = "", found, , after = "", min, max] = SLIDER.exec(line) ?? []
			if (found !== name) return line
			const [least, most] = [Number(min), Number(max)]
			// Three figures of the range are as fine as a slider moves.
			const places = Math.max(0, Math.min(6, 2 - Math.floor(Math.log10(most - least))))
			const moved = Math.min(most, Math.max(least, value)).toFixed(places)
			return before + String(Number(moved)) + after
		})
		.join("\n")

/** The functions of Bark's a shader may call, as it is told of them. */
export const SHADER_HELPERS = [
	"hash12(p) -> f32: a random number for a point",
	"value_noise(p) -> f32 and fbm(p) -> f32: smooth noise, plain and layered, 0 to 1",
	"stir(p, t) -> vec2f: folds a point over itself like stirred paint",
	"mesh(p, t), silk(p, t), aurora(p, t), slope(p, t), halo(p, t, sidebar) -> vec2f: Bark's own textures",
] as const

/** What an agent needs to know to write one, in the tool that takes it. */
export const SHADER_GUIDE = `WGSL with one function, fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f. p.y runs 0 to 1 down the window and p.x 0 to aspect; t is seconds, which run for about 3 as the theme comes on and then stop. Return vec2f(how far along the theme's colors, how much white light), both 0 to 1: the colors come from the theme, so text stays readable. The page covers most of the window, so what shows is the sidebar: the left 250 points, centred on the variable sidebar, and a thin edge. Helpers: ${SHADER_HELPERS.join("; ")}. A line like const SCALE = 2.4; // 0.5..6 is a slider the user can move. Only functions, constants and private variables; at most ${MAX_SHADER_LENGTH} characters, and loops stop once a point has taken about 40,000 steps in them. Not to be called: bit functions (countOneBits, extractBits), pack and unpack, modf, frexp, faceForward, dot of integers, fine and coarse derivatives. No sum of over 100 terms and no chain of over 30 else ifs.`

export interface ShaderStarter {
	readonly name: string
	readonly shader: string
}

/** Shaders to begin from, each a different way to make a shape, with its numbers on sliders. */
export const SHADER_STARTERS = [
	{
		name: "Marble",
		shader: `// Noise bent by noise. p.y runs 0 to 1 down the window, p.x to aspect.
// Return how far along the colors a point is, and its light, 0 to 1.
const SCALE = 1.7; // 0.5..5
const WARP = 1.6; // 0..4
const VEINS = 0.5; // 0..1

fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
    let q = p * SCALE;
    let bend = vec2f(fbm(q + t * .16), fbm(q + vec2f(5.2, 1.3) - t * .13));
    let stone = fbm(q + WARP * bend);
    let vein = pow(1. - abs(2. * fbm(q * 1.7 + WARP * bend.yx) - 1.), 12.);
    return vec2f(smoothstep(.25, .75, stone), vein * VEINS);
}
`,
	},
	{
		name: "Dunes",
		shader: `// Ridges one behind another, each lit along its crest.
const RIDGES = 6; // 2..12
const HEIGHT = 0.07; // 0..0.2
const GLOW = 0.6; // 0..1

fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
    var ramp = 0.;
    var light = 0.;
    for (var i = 0.; i < RIDGES; i += 1.) {
        let sway = sin(p.x * (2.6 + i * .55) + i * 2.1 + t * .35) + .4 * sin(p.x * 7. - i + t * .2);
        let below = p.y - (i + .35) / RIDGES - HEIGHT * sway;
        if below > 0. {
            ramp = (i + 1.) / RIDGES - .5 * smoothstep(0., 1.6 / RIDGES, below) / RIDGES;
            light = exp(-below * 24.) * GLOW;
        }
    }
    return vec2f(ramp, light);
}
`,
	},
	{
		name: "Ripples",
		shader: `// Rings that spread from a drop under the sidebar.
const RINGS = 5; // 1..14
const DROP = 0.7; // 0..1
const SOFTNESS = 0.7; // 0..1

fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
    let q = p + .03 * vec2f(sin(p.y * 9. + t), cos(p.x * 8. - t));
    let d = distance(q, vec2f(sidebar, DROP));
    let wave = .5 + .5 * sin(d * RINGS * 6.283 - t * 1.6);
    let ring = mix(smoothstep(.42, .58, wave), wave, SOFTNESS);
    let far = 1. - exp(-d * 1.4);
    return vec2f(mix(ring, far, .45), pow(wave, 10.) * exp(-d * 2.2));
}
`,
	},
	{
		name: "Cells",
		shader: `// Stained glass: each point belongs to the nearest of a scatter of seeds.
const SIZE = 5; // 2..14
const SPREAD = 0.8; // 0..1
const LEAD = 0.35; // 0..1

fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
    let q = p * SIZE;
    var near = vec2f(9.);
    var pane = vec2f(0.);
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let cell = floor(q) + vec2f(f32(x), f32(y));
            let turn = 6.283 * hash12(cell) + t * .5;
            let seed = cell + .5 + .5 * SPREAD * vec2f(cos(turn), sin(turn));
            let d = distance(q, seed);
            let tint = hash12(cell + 31.7);
            if d < near.x {
                near = vec2f(d, near.x);
                pane = vec2f(tint, pane.x);
            } else if d < near.y {
                near.y = d;
                pane.y = tint;
            }
        }
    }
    let edge = smoothstep(.16, 0., near.y - near.x);
    return vec2f(mix(mix(pane.x, pane.y, edge * .5), p.y, .4), edge * LEAD);
}
`,
	},
	{
		name: "Beams",
		shader: `// Light through a haze, from above the sidebar.
const RAYS = 9; // 2..24
const HAZE = 0.5; // 0..1
const REACH = 1.1; // 0.3..2

fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
    let ray = p - vec2f(sidebar * .3, -.22);
    let angle = atan2(ray.x, ray.y);
    let beam = value_noise(vec2f(angle * RAYS, t * .25)) * value_noise(vec2f(angle * RAYS * 2.3 + 7., t * .4));
    let dust = mix(1., fbm(p * 5. + t * .2) * 1.6, HAZE);
    let lit = smoothstep(.08, .55, beam) * exp(-length(ray) / REACH) * dust * 2.;
    return vec2f(clamp(1. - lit, 0., 1.), lit * lit * .35);
}
`,
	},
	{
		name: "Contours",
		shader: `// A map of hills, with a line at every height.
const HILLS = 1.6; // 0.5..5
const LEVELS = 9; // 3..20
const LINES = 0.5; // 0..1

fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
    let height = value_noise(p * HILLS + t * .12) * .72 + value_noise(p * HILLS * 2.3 - t * .1 + 4.) * .28;
    let level = height * LEVELS;
    let line = 1. - smoothstep(0., .14, min(fract(level), 1. - fract(level)));
    return vec2f((floor(level) + .5) / LEVELS, line * LINES);
}
`,
	},
] as const satisfies ReadonlyArray<ShaderStarter>
