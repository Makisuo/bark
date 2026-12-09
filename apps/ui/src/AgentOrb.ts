/**
 * The orb that shows an agent at work: a glass ball with a crackling rim and glowing dust, after React
 * Bits' Crystalized Ball (https://reactbits.dev/c/animations/crystalized-ball), whose shaders these are,
 * tuned to be read at 16 to 20 pixels and stripped of its pointer play.
 *
 * Every orb on screen is drawn by one WebGL context: a frame is rendered once for each look in use and
 * copied into each orb's own 2D canvas, so an agent driving many tabs never runs into the browser's limit
 * on WebGL contexts.
 */
import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { Geometry, Mesh, Program, RenderTarget, Renderer, Texture, Triangle } from "ogl"
import { reducedMotion } from "./motion.ts"

/** How an orb is coloured: the theme's accent, and whether it is drawn for a light sidebar. */
export interface OrbLook {
	readonly color: string
	readonly light: boolean
}

/** An orb drawing into its canvas, until it is let go. */
interface Orb {
	readonly restyle: (look: OrbLook) => void
	readonly release: () => void
}

type Rgb = readonly [number, number, number]

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const smooth = (edge0: number, edge1: number, value: number) => {
	const t = clamp((value - edge0) / (edge1 - edge0), 0, 1)
	return t * t * (3 - 2 * t)
}
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)

// The look, as the published ball's settings at small sizes: a calm rim at least 1.2px wide with coarse
// noise, a few dozen dim specks that rise in the lower half, and enough haze to read as a lit orb.
const SIZE = 0.5
const STRANDS = 2
const CRACKLE = 0.25
const FLARES = 0.35
const GLOW = 1.3
const SPARKS = 0.15
const HAZE = 1.1
const FILL = 0.65
const PARTICLES = 60
const DUST_GAIN = 0.4
const POINT_SCALE = 1.8
const TWINKLE = 0.25
const DEPTH = 0.3
const SWAY = 0.3
const MIN_LINE = 1.2
const MIN_BINS = 48
const SPEED = 0.6
const DUST_SPEED = 1.2

const MAX_STRANDS = 8
const MAX_ARCS = 4
const STATE_WIDTH = 256
const INTRO_SECONDS = 2.2
/** The sparks' seed, so they come in the same order every time. */
const SPARK_SEED = 913
/** How much of the sparks' budget runs down before the first one (`nextArc`). */
const FIRST_SPARK = 0.3
/**
 * The most a frame steps the orb on, in seconds, so it takes one short step rather than a leap after the
 * window comes back from hiding; and the least, a frame at 240 Hz.
 */
const MAX_FRAME_SECONDS = 0.05
const MIN_FRAME_SECONDS = 1 / 240
const WHITE: Rgb = [1, 1, 1]
const BLACK: Rgb = [0, 0, 0]

const mixColor = (a: Rgb, b: Rgb, t: number): Rgb => [
	a[0] + (b[0] - a[0]) * t,
	a[1] + (b[1] - a[1]) * t,
	a[2] + (b[2] - a[2]) * t,
]

const rgbOfHex = (hex: string): Rgb => {
	const n = Number.parseInt(hex.replace("#", "").slice(0, 6), 16)
	return Number.isNaN(n)
		? [0.58, 0.47, 1]
		: [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
const toGamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)

const toOklab = (rgb: Rgb): Rgb => {
	const [r, g, b] = [toLinear(rgb[0]), toLinear(rgb[1]), toLinear(rgb[2])]
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	]
}

const fromOklab = ([L, a, b]: Rgb): Rgb => {
	const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3)
	const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3)
	const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3)
	const gamma = (v: number) => clamp(toGamma(clamp(v, 0, 1)), 0, 1)
	return [
		gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
		gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
		gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
	]
}

const blend = (a: Rgb, b: Rgb, t: number) => fromOklab(mixColor(toOklab(a), toOklab(b), t))

/** The colour turned round the hue wheel by `hue` degrees, its lightness moved and its chroma scaled. */
const shift = (rgb: Rgb, hue: number, lightness: number, chroma: number) => {
	const [L, a, b] = toOklab(rgb)
	const c = Math.hypot(a, b) * chroma
	const h = Math.atan2(b, a) + (hue * Math.PI) / 180
	return fromOklab([clamp(L + lightness, 0, 1), c * Math.cos(h), c * Math.sin(h)])
}

/** The colour's hue at `lightness`, with at least a little chroma so a grey theme keeps a tint. */
const withLightness = (rgb: Rgb, hue: number, lightness: number, chroma: number) => {
	const [, a, b] = toOklab(rgb)
	const c = Math.max(Math.hypot(a, b) * chroma, 0.02)
	const h = Math.atan2(b, a) + (hue * Math.PI) / 180
	return fromOklab([clamp(lightness, 0, 1), c * Math.cos(h), c * Math.sin(h)])
}

interface Palette {
	readonly rim: Rgb
	readonly rimHot: Rgb
	readonly rimMid: Rgb
	readonly rimDeep: Rgb
	readonly spark: Rgb
	readonly sparkGlow: Rgb
	readonly haze: Rgb
	readonly edge: Rgb
	readonly tones: ReadonlyArray<Rgb>
}

/** On a dark sidebar the orb glows in the colour; on a light one it is drawn as ink in it. */
const paletteOf = ({ color, light }: OrbLook): Palette => {
	const rgb = rgbOfHex(color)
	if (light) {
		const ink = withLightness(rgb, 0, Math.min(toOklab(rgb)[0], 0.62), 1.15)
		return {
			rim: ink,
			rimHot: ink,
			rimMid: ink,
			rimDeep: withLightness(rgb, 0, 0.72, 0.8),
			spark: withLightness(rgb, 0, 0.6, 1.2),
			sparkGlow: withLightness(rgb, 0, 0.78, 0.8),
			haze: withLightness(rgb, 0, 0.8, 0.6),
			edge: withLightness(rgb, 0, 0.72, 0.8),
			tones: [
				withLightness(rgb, 0, 0.56, 1.1),
				withLightness(rgb, 16, 0.6, 1.05),
				withLightness(rgb, -16, 0.5, 1.1),
				withLightness(rgb, 0, 0.66, 0.9),
				withLightness(rgb, 0, 0.74, 0.7),
			],
		}
	}
	return {
		rim: rgb,
		rimHot: mixColor(rgb, WHITE, 0.72),
		rimMid: mixColor(rgb, BLACK, 0.15),
		rimDeep: mixColor(rgb, BLACK, 0.45),
		spark: mixColor(rgb, WHITE, 0.45),
		sparkGlow: shift(rgb, 0, -0.15, 1),
		haze: mixColor(rgb, BLACK, 0.6),
		edge: shift(rgb, 0, -0.3, 0.9),
		tones: [
			shift(rgb, 0, -0.06, 1),
			shift(rgb, 16, -0.02, 1),
			shift(rgb, -16, -0.12, 1.05),
			shift(blend(rgb, WHITE, 0.25), 0, 0.04, 1),
			blend(rgb, WHITE, 0.7),
		],
	}
}

const seeded = (start: number) => {
	let state = start >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** Each rim strand's waves, from slow wide ones to fast fine ones, and the flares that lift off it. */
const buildStrands = () => {
	const random = seeded(99)
	const bands = [
		[6, 12, 0.6, 1.6],
		[18, 34, 1.5, 3.5],
		[40, 70, 3, 7],
		[80, 130, 6, 12],
	] as const
	const data = {
		harmonics: new Array<number>(),
		rates: new Array<number>(),
		phases: new Array<number>(),
		flareHarmonics: new Array<number>(),
		flareRates: new Array<number>(),
		flarePhases: new Array<number>(),
	}
	for (let s = 0; s < MAX_STRANDS; s++) {
		for (const [low, high, slow, fast] of bands) {
			data.harmonics.push(Math.round(low + random() * (high - low)))
			data.rates.push((slow + random() * (fast - slow)) * (random() < 0.5 ? -1 : 1))
			data.phases.push(random() * Math.PI * 2)
		}
		for (let j = 0; j < 3; j++) {
			data.flareHarmonics.push(4 + Math.floor(random() * 6))
			data.flareRates.push((0.4 + random() * 0.8) * (random() < 0.5 ? -1 : 1))
			data.flarePhases.push(random() * Math.PI * 2)
		}
		const lead = s === 0
		data.flareHarmonics.push(lead ? 0.75 : 0.95 + random() * 0.3)
		data.flareRates.push(lead ? 1.15 : 0.8 + random() * 0.2)
		data.flarePhases.push(lead ? 1 : 0.7 + random() * 0.25)
	}
	return data
}

/** Where each speck of dust rests, mostly in the bowl and along the lower rim, and how it moves. */
const buildDust = (count: number) => {
	const random = seeded(1337)
	const rows = Math.max(1, Math.ceil(count / STATE_WIDTH))
	const home = new Float32Array(STATE_WIDTH * rows * 4)
	const seed = new Float32Array(STATE_WIDTH * rows * 4)
	let k = 0
	let guard = 0
	while (k < count && guard < count * 80) {
		guard++
		let x: number
		let y: number
		let tone: number
		if (random() < 0.28) {
			const angle = random() * Math.PI * 2
			const radius = 0.87 + Math.sqrt(random()) * 0.105
			x = Math.cos(angle) * radius
			y = Math.sin(angle) * radius
			if (random() > smooth(-0.6, 0.3, -y)) continue
			const q = random()
			tone = q < 0.5 ? 3 : q < 0.8 ? 2 : 1
		} else {
			x = random() * 2 - 1
			y = random() * 2 - 1
			const radius = Math.hypot(x, y)
			if (radius > 0.975) continue
			const bowl = Math.pow(smooth(-0.25, 0.85, -y), 1.3)
			const band = smooth(0.66, 0.96, radius) * smooth(-0.7, 0.3, -y)
			const weight = Math.max(bowl, band * 0.9)
			if (random() > 0.012 + 0.988 * weight) continue
			if (weight < 0.12) tone = 4
			else {
				const q = random()
				tone = q < 0.32 ? 0 : q < 0.52 ? 1 : q < 0.8 ? 2 : 3
			}
		}
		const chord = Math.sqrt(Math.max(0, 0.95 - x * x - y * y))
		home[k * 4] = x
		home[k * 4 + 1] = y
		home[k * 4 + 2] = (random() * 2 - 1) * chord
		home[k * 4 + 3] = tone
		seed[k * 4] = tone === 4 ? 1.8 : random() < 0.22 ? 2.1 : 1.3
		seed[k * 4 + 1] = random()
		seed[k * 4 + 2] = 2.5 + random() * 3.5
		seed[k * 4 + 3] = 0.16 + random() * 0.26
		k++
	}
	return { home, seed, count: k, rows }
}

const passVertex = /* glsl */ `#version 300 es
in vec2 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 0.0, 1.0);
}
`

const hashChunk = /* glsl */ `
uint scramble(uint v) {
  v = v * 747796405u + 2891336453u;
  uint w = ((v >> ((v >> 28u) + 4u)) ^ v) * 277803737u;
  return (w >> 22u) ^ w;
}

float random(uint v) {
  return float(scramble(v)) * (1.0 / 4294967295.0);
}
`

const dustChunk = /* glsl */ `
uniform float uDustTime;
uniform vec2 uTurn;
uniform float uFill;

vec3 settle(vec3 p, out float spread) {
  float bend = exp2((0.5 - uFill) * 1.8);
  float h = clamp((p.y + 1.0) * 0.5, 0.0, 1.0);
  float y = 2.0 * pow(h, bend) - 1.0;
  float from = sqrt(max(1.0 - p.y * p.y, 1e-4));
  float to = sqrt(max(1.0 - y * y, 0.0));
  spread = clamp(bend * pow(max(h, 1e-3), bend - 1.0) * to / from, 0.25, 1.0);
  return vec3(p.xz * (to / from), y).xzy;
}

vec3 drift(vec4 home, vec4 seed, uint id, out float life, out float spread) {
  vec3 p = settle(home.xyz, spread);
  float t = uDustTime;
  float u = fract(t / seed.z + seed.y);
  life = sin(3.14159265 * u);
  p.y += seed.w * (u - 0.5);
  float wobble = 0.002 + 0.006 * random(id * 7u + 1u);
  float w1 = 0.8 + 2.4 * random(id * 7u + 2u);
  float w2 = 0.8 + 2.4 * random(id * 7u + 4u);
  p += wobble * vec3(sin(t * w1 + seed.y * 40.0), cos(t * w2 + seed.z * 30.0), sin(t * (w1 + w2) * 0.5 + seed.w * 20.0));
  float cy = cos(uTurn.x);
  float sy = sin(uTurn.x);
  p.xz = mat2(cy, -sy, sy, cy) * p.xz;
  float cx = cos(uTurn.y);
  float sx = sin(uTurn.y);
  p.yz = mat2(cx, -sx, sx, cx) * p.yz;
  return p;
}
`

const fieldFragment = /* glsl */ `#version 300 es
precision highp float;

uniform vec2 uCenter;
uniform float uRadius;
uniform float uDpr;
uniform float uLine;
uniform float uTime;
uniform float uFrame;
uniform float uBins;
uniform float uStrands;
uniform float uCrackle;
uniform float uFlares;
uniform float uGlow;
uniform float uHaze;
uniform float uFill;
uniform float uPresence;
uniform float uUnfold;
uniform float uBloom;
uniform float uInside;
uniform float uEncode;
uniform vec3 uRim;
uniform vec3 uRimHot;
uniform vec3 uRimMid;
uniform vec3 uRimDeep;
uniform vec3 uSpark;
uniform vec3 uSparkGlow;
uniform vec3 uHazeColor;
uniform vec3 uEdgeColor;
uniform vec4 uHarmonics[8];
uniform vec4 uRates[8];
uniform vec4 uPhases[8];
uniform vec4 uFlareHarmonics[8];
uniform vec4 uFlareRates[8];
uniform vec4 uFlarePhases[8];
uniform vec4 uArcs[4];

out vec4 fragColor;
${hashChunk}
const float PI = 3.14159265;
const float TAU = 6.28318531;
const vec4 AMPS = vec4(0.35, 0.3, 0.22, 0.13);

float bell(float d, float w) {
  float x = d / w;
  return exp(-x * x);
}

float pool(vec2 q) {
  float t = length(q - vec2(0.0, mix(-1.0, -0.66, uFill))) / mix(0.8, 1.35, uFill);
  return t < 0.6 ? mix(0.5, 0.22, t / 0.6) : mix(0.22, 0.0, clamp((t - 0.6) / 0.4, 0.0, 1.0));
}

void main() {
  vec2 p = gl_FragCoord.xy / uDpr - uCenter;
  float r = length(p);
  float R = uRadius;
  float theta = atan(p.y, p.x);
  float lift = p.y / max(r, 1e-3);
  float topDim = 1.0 - 0.35 * pow(max(lift, 0.0), 1.5);
  vec3 col = vec3(0.0);
  float hot = 0.0;
  uint frame = uint(uFrame);

  if (r < R) {
    vec2 q = p / R;
    float chord = sqrt(max(1.0 - dot(q, q), 0.0));
    float haze = pool(q) * (0.55 + 0.45 * chord);
    col += uHazeColor * haze * uHaze * uInside;
    float e = length(q - vec2(0.0, 0.2)) / 1.2;
    float edge = 0.5 * pow(smoothstep(0.62, 1.0, e), 1.4);
    col += uEdgeColor * edge * uInside * (0.5 + 0.5 * uHaze);
  }

  float dr = r - R;
  float halo = 1.0 - smoothstep(R * 0.05, R * 0.105, abs(dr - R * 0.0213));
  col += uRimDeep * 0.18 * halo * topDim * uGlow * uBloom;
  col += uRim * 0.12 * bell(dr + R * 0.0383, R * 0.032) * uGlow * uBloom;
  col += uRim * 0.32 * bell(dr, max(R * 0.0117, uLine)) * uPresence * uUnfold;

  float crackle = uCrackle;
  float amp = R * 0.016 * (0.3 + 1.4 * crackle) * uUnfold;
  float jitterAmp = R * 0.0048 * (0.3 + 1.4 * uCrackle) * uUnfold;
  float flareAmp = R * 0.064 * (0.4 + 1.2 * crackle) * uFlares * 1.6 * uUnfold;

  if (abs(dr) < amp * 2.0 + flareAmp + R * 0.3) {
    float step = TAU / uBins;
    float binPos = (theta + PI) / step;
    float bin0 = floor(binPos);
    float binF = binPos - bin0;
    float th0 = bin0 * step - PI;
    float th1 = th0 + step;
    uint b0 = uint(mod(bin0, uBins));
    uint b1 = uint(mod(bin0 + 1.0, uBins));
    float gain = min(1.0, 2.4 / max(uStrands, 1.0));
    for (int k = 0; k < 8; k++) {
      if (float(k) >= uStrands) break;
      vec4 m = uHarmonics[k];
      vec4 lead = uRates[k] * uTime + uPhases[k];
      float wave0 = dot(AMPS, sin(m * th0 + lead));
      float wave1 = dot(AMPS, sin(m * th1 + lead));
      uint salt = uint(k) * 1013u + frame * 7919u;
      vec4 shape = uFlareHarmonics[k];
      vec4 look = uFlareRates[k];
      vec4 tone = uFlarePhases[k];
      float a = amp * shape.w;
      float off0 = a * wave0 + jitterAmp * (random(b0 + salt) - 0.5);
      float off1 = a * wave1 + jitterAmp * (random(b1 + salt) - 0.5);
      float rc = R + mix(off0, off1, binF);
      float grade = (off1 - off0) / (step * max(r, 1.0));
      float d = abs(r - rc) * inversesqrt(1.0 + grade * grade);
      float swell = 0.8 + 0.4 * (0.5 + 0.5 * sin(3.0 * theta + uTime * 0.7 + tone.x * 1.7));
      float width = uLine * look.w * swell;
      float core = exp(-d * d / (width * width));
      float sheath = exp(-d * d / (width * width * 3.0));
      float bright = tone.w * uPresence;
      col += (uRimHot * core * 0.8 + uRim * sheath * 0.32) * bright;
      hot += core * bright;
      vec3 fargs = shape.xyz * theta + look.xyz * uTime + tone.xyz;
      float flare = max(0.0, (sin(fargs.x) + sin(fargs.y) + sin(fargs.z)) / 3.0);
      flare = flare * flare * flareAmp;
      float dw = abs(r - rc - flare);
      float dm = abs(r - rc - flare * 0.6);
      float dn = abs(r - rc - flare * 0.25);
      vec3 glow = uRimDeep * (0.07 * bell(dw, R * 0.09) + 0.16 * bell(dw, R * 0.05));
      glow += uRimMid * 0.28 * bell(dm, R * 0.027) + uRim * 0.38 * bell(dn, R * 0.013);
      col += glow * gain * topDim * uGlow * uBloom;
    }
  }

  for (int i = 0; i < 4; i++) {
    vec4 arc = uArcs[i];
    if (arc.w <= 0.002) continue;
    float mid = arc.x + arc.y * 0.5;
    vec2 center = R * 0.93 * vec2(cos(mid), sin(mid));
    if (distance(p, center) > R * (abs(arc.y) * 0.6 + 0.1) + 12.0) continue;
    float ar = R * 0.955;
    vec2 a0 = ar * vec2(cos(arc.x), sin(arc.x));
    vec2 a2 = ar * vec2(cos(arc.x + arc.y), sin(arc.x + arc.y));
    vec2 a1 = R * (0.955 - arc.z) * vec2(cos(mid), sin(mid));
    float dmin = 1e5;
    float along = 0.0;
    vec2 prev = a0;
    for (int s = 1; s <= 10; s++) {
      float u = float(s) / 10.0;
      vec2 b = mix(mix(a0, a1, u), mix(a1, a2, u), u);
      vec2 pa = p - prev;
      vec2 ba = b - prev;
      float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
      float dist = length(pa - ba * h);
      if (dist < dmin) {
        dmin = dist;
        along = (float(s) - 1.0 + h) / 10.0;
      }
      prev = b;
    }
    float taper = sqrt(max(sin(PI * along), 0.0));
    float arcWidth = uLine * (0.55 + 0.6 * taper);
    float arcCore = exp(-dmin * dmin / (arcWidth * arcWidth));
    float arcGlow = exp(-dmin * dmin / (arcWidth * arcWidth * 12.0));
    col += (uSpark * 0.95 * arcCore + uSparkGlow * 0.4 * arcGlow) * arc.w * taper;
    hot += arcCore * arc.w * taper * 0.6;
  }

  fragColor = vec4(col, hot) * uEncode;
}
`

const dustVertex = /* glsl */ `#version 300 es
precision highp float;

in float aIndex;

uniform sampler2D tHome;
uniform sampler2D tSeed;
uniform vec2 uCenter;
uniform vec2 uViewport;
uniform float uRadius;
uniform float uDpr;
uniform float uDepth;
uniform float uTwinkle;
uniform float uPointScale;
uniform float uReveal;
uniform float uEncode;
uniform float uDustGain;
uniform vec3 uTones[5];
uniform vec3 uRimTone;

out vec3 vColor;
out float vSize;
${hashChunk}
${dustChunk}
void main() {
  ivec2 cell = ivec2(int(mod(aIndex, ${STATE_WIDTH}.0)), int(floor(aIndex / ${STATE_WIDTH}.0)));
  uint id = uint(aIndex);
  vec4 home = texelFetch(tHome, cell, 0);
  vec4 seed = texelFetch(tSeed, cell, 0);
  float life;
  float spread;
  vec3 p = drift(home, seed, id, life, spread);
  float len = length(p);
  float inside = 1.0 - smoothstep(0.955, 0.985, length(p.xy));
  if (len > 0.975) p *= 0.975 / len;

  float front = p.z * 0.5 + 0.5;
  float depthSize = mix(1.0, 0.7 + 0.6 * front, uDepth);
  float depthLight = mix(1.0, 0.35 + 0.8 * front, uDepth);
  float blink = sin(uDustTime * (2.0 + 6.0 * random(id * 7u + 5u)) + random(id * 7u + 6u) * 6.2831853);
  float twinkle = mix(1.0, smoothstep(-0.9, -0.6, blink), uTwinkle);
  float fade = smoothstep(0.04, 0.12, life);
  float order = (home.y + 1.0) * 0.5 * 0.55 + random(id * 7u + 8u) * 0.25;
  float reveal = smoothstep(order, order + 0.2, uReveal);
  float alpha = random(id * 7u + 9u) < 0.5 || home.w > 3.5 ? 1.0 : 0.6;

  float size = seed.x * uPointScale * (0.35 + 0.95 * life) * depthSize * mix(0.5, 1.0, reveal);
  vec2 screen = uCenter + p.xy * uRadius;
  gl_Position = vec4(screen / uViewport * 2.0 - 1.0, 0.0, 1.0);
  float px = size * uDpr;
  gl_PointSize = px + 2.0;
  vSize = px;

  int tone = int(home.w + 0.5);
  float rimLit = smoothstep(0.8, 0.97, length(p.xy));
  vec3 color = uTones[tone] + uRimTone * rimLit * rimLit * 0.12;
  vColor = color * alpha * fade * twinkle * depthLight * reveal * inside * sqrt(spread) * uEncode * uDustGain;
}
`

const dustFragment = /* glsl */ `#version 300 es
precision highp float;

in vec3 vColor;
in float vSize;

out vec4 fragColor;

void main() {
  vec2 q = (gl_PointCoord - 0.5) * (vSize + 2.0);
  float cover = clamp(max(vSize * 0.5, 0.5) - length(q) + 0.5, 0.0, 1.0);
  if (cover <= 0.0) discard;
  fragColor = vec4(vColor * cover, 0.0);
}
`

const compositeFragment = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D tScene;
uniform float uLight;
uniform float uDecode;

in vec2 vUv;
out vec4 fragColor;

vec3 soften(vec3 x) {
  vec3 over = max(x - 0.6, 0.0);
  return min(x, 0.6) + 0.4 * (1.0 - exp(-over / 0.4));
}

void main() {
  vec4 scene = texture(tScene, vUv) * uDecode;
  vec3 light = max(scene.rgb, 0.0);
  float peak = max(light.r, max(light.g, light.b));
  if (uLight > 0.5) {
    vec3 hue = light / max(peak, 1e-4);
    float cover = 1.0 - exp(-peak * 2.4);
    vec3 ink = hue * mix(0.92, 0.72, cover);
    float core = clamp(scene.a * 0.7, 0.0, 1.0) * cover;
    vec3 tint = mix(vec3(1.0), hue, 0.22);
    fragColor = vec4(tint * core + ink * cover * (1.0 - core), core + cover * (1.0 - core));
    return;
  }
  light += vec3(max(peak - 1.8, 0.0) * 0.25);
  vec3 shown = soften(light);
  fragColor = vec4(shown, max(shown.r, max(shown.g, shown.b)));
}
`

interface Arc {
	start: number
	readonly span: number
	readonly curl: number
	life: number
	readonly duration: number
	readonly drift: number
}

interface Subscriber {
	readonly canvas: HTMLCanvasElement
	look: OrbLook
}

const lookKey = ({ color, light }: OrbLook) => `${color}|${light}`

/**
 * The one WebGL context every orb is drawn with, made when the first orb appears and let go with the
 * last. `null` when WebGL2 is unavailable, in which case orbs stay empty.
 */
const makeEngine = () => {
	const renderer = new Renderer({ alpha: true, premultipliedAlpha: true, antialias: false, depth: false })
	const gl = renderer.gl
	if (!(gl instanceof WebGL2RenderingContext)) {
		gl.getExtension("WEBGL_lose_context")?.loseContext()
		return null
	}
	const halfFloat =
		gl.getExtension("EXT_color_buffer_float") !== null ||
		gl.getExtension("EXT_color_buffer_half_float") !== null
	const encode = halfFloat ? 1 : 0.25
	const geometry = new Triangle(gl)
	const strands = buildStrands()
	const sceneTarget = new RenderTarget(gl, {
		width: 1,
		height: 1,
		depth: false,
		type: halfFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE,
		format: gl.RGBA,
		internalFormat: halfFloat ? gl.RGBA16F : gl.RGBA,
		minFilter: gl.NEAREST,
		magFilter: gl.NEAREST,
	})

	const arcData = Array.from({ length: MAX_ARCS * 4 }, () => 0)
	const field = {
		uCenter: { value: [0, 0] },
		uRadius: { value: 1 },
		uDpr: { value: 1 },
		uLine: { value: MIN_LINE },
		uTime: { value: 0 },
		uFrame: { value: 0 },
		uBins: { value: MIN_BINS },
		uStrands: { value: STRANDS },
		uCrackle: { value: CRACKLE },
		uFlares: { value: FLARES },
		uGlow: { value: GLOW },
		uHaze: { value: HAZE },
		uFill: { value: FILL },
		uPresence: { value: 0 },
		uUnfold: { value: 0 },
		uBloom: { value: 0 },
		uInside: { value: 0 },
		uEncode: { value: encode },
		uRim: { value: [1, 1, 1] },
		uRimHot: { value: [1, 1, 1] },
		uRimMid: { value: [1, 1, 1] },
		uRimDeep: { value: [1, 1, 1] },
		uSpark: { value: [1, 1, 1] },
		uSparkGlow: { value: [1, 1, 1] },
		uHazeColor: { value: [0, 0, 0] },
		uEdgeColor: { value: [0, 0, 0] },
		uHarmonics: { value: strands.harmonics },
		uRates: { value: strands.rates },
		uPhases: { value: strands.phases },
		uFlareHarmonics: { value: strands.flareHarmonics },
		uFlareRates: { value: strands.flareRates },
		uFlarePhases: { value: strands.flarePhases },
		uArcs: { value: arcData },
	}

	const dustData = buildDust(PARTICLES)
	const dataTexture = (image: Float32Array) =>
		new Texture(gl, {
			image,
			width: STATE_WIDTH,
			height: dustData.rows,
			type: gl.FLOAT,
			format: gl.RGBA,
			internalFormat: gl.RGBA32F,
			minFilter: gl.NEAREST,
			magFilter: gl.NEAREST,
			generateMipmaps: false,
			flipY: false,
		})
	const home = dataTexture(dustData.home)
	const seed = dataTexture(dustData.seed)
	const dust = {
		uDustTime: { value: 0 },
		uTurn: { value: [0, 0] },
		uFill: field.uFill,
		tHome: { value: home },
		tSeed: { value: seed },
		uCenter: field.uCenter,
		uViewport: { value: [1, 1] },
		uRadius: field.uRadius,
		uDpr: field.uDpr,
		uDepth: { value: DEPTH },
		uTwinkle: { value: TWINKLE },
		uPointScale: { value: POINT_SCALE },
		uReveal: { value: 0 },
		uEncode: { value: encode },
		uDustGain: { value: DUST_GAIN },
		uTones: { value: Array.from({ length: 15 }, () => 1) },
		uRimTone: { value: [1, 1, 1] },
	}
	const composite = {
		tScene: { value: sceneTarget.texture },
		uLight: { value: 0 },
		uDecode: { value: 1 / encode },
	}

	const additive = (program: Program) => {
		program.setBlendFunc(gl.ONE, gl.ONE)
		return program
	}
	const quiet = { transparent: true, depthTest: false, depthWrite: false }
	const fieldMesh = new Mesh(gl, {
		geometry,
		program: additive(
			new Program(gl, { vertex: passVertex, fragment: fieldFragment, uniforms: field, ...quiet }),
		),
	})
	const indices = new Float32Array(dustData.count)
	for (let i = 0; i < dustData.count; i++) indices[i] = i
	const points = new Geometry(gl, { aIndex: { size: 1, data: indices } })
	const dustMesh = new Mesh(gl, {
		mode: gl.POINTS,
		geometry: points,
		program: additive(
			new Program(gl, { vertex: dustVertex, fragment: dustFragment, uniforms: dust, ...quiet }),
		),
	})
	const compositeMesh = new Mesh(gl, {
		geometry,
		program: new Program(gl, {
			vertex: passVertex,
			fragment: compositeFragment,
			uniforms: composite,
			depthTest: false,
			depthWrite: false,
		}),
	})

	const random = seeded(SPARK_SEED)
	const arcs = new Array<Arc>()
	const subscribers = new Set<Subscriber>()
	const palettes = new Map<string, Palette>()
	let width = 0
	let height = 0
	let raf = 0
	let last = performance.now()
	let rimTime = 0
	let dustTime = 0
	let introClock = 0
	let nextArc = FIRST_SPARK

	const paletteFor = (look: OrbLook) => {
		const key = lookKey(look)
		const known = palettes.get(key)
		if (known !== undefined) return known
		const palette = paletteOf(look)
		palettes.set(key, palette)
		return palette
	}

	/** Sizes the shared canvas to the largest orb, at the screen's pixel ratio. */
	const fit = () => {
		let w = 1
		let h = 1
		for (const { canvas } of subscribers) {
			w = Math.max(w, canvas.clientWidth)
			h = Math.max(h, canvas.clientHeight)
		}
		if (w === width && h === height) return
		width = w
		height = h
		renderer.dpr = Math.min(window.devicePixelRatio || 1, 2)
		renderer.setSize(width, height)
		sceneTarget.setSize(gl.canvas.width, gl.canvas.height)
	}

	/** Moves the rim, the dust and the sparks on by `dt` seconds. */
	const advance = (dt: number) => {
		introClock = reducedMotion.matches ? 1 : Math.min(1, introClock + dt / INTRO_SECONDS)
		if (reducedMotion.matches) {
			arcs.length = 0
			return
		}
		const step = dt * SPEED * 2
		rimTime += step
		dustTime += dt * DUST_SPEED
		if (introClock > 0.55) {
			nextArc -= step * SPARKS * 2 * (0.6 + CRACKLE * 0.6)
			if (nextArc <= 0 && arcs.length < MAX_ARCS) {
				arcs.push({
					start: random() < 0.7 ? Math.PI / 2 + (random() - 0.5) * 1.5 : random() * Math.PI * 2,
					span: (0.05 + random() * 0.07) * (random() < 0.5 ? -1 : 1),
					curl: 0.02 + random() * 0.04,
					life: 0,
					duration: 0.2 + random() * 0.2,
					drift: (random() - 0.5) * 0.3,
				})
				nextArc = 0.15 + random() * 0.6
			}
		}
		for (let i = arcs.length - 1; i >= 0; i--) {
			const arc = arcs[i]
			if (arc === undefined) continue
			arc.life += step
			arc.start += arc.drift * step
			if (arc.life >= arc.duration) arcs.splice(i, 1)
		}
	}

	/** Renders the orb in `look` into the shared canvas. */
	const paint = (look: OrbLook) => {
		const palette = paletteFor(look)
		const presence = easeOut(smooth(0, 0.42, introClock))
		const unfold = easeOut(smooth(0, 0.32, introClock))
		const charge = Math.sin(Math.PI * smooth(0.22, 0.78, introClock)) * 0.35
		const radius = Math.max(4, (SIZE * Math.min(width, height)) / 2)
		for (let i = 0; i < MAX_ARCS; i++) {
			const arc = arcs[i]
			arcData[i * 4] = arc?.start ?? 0
			arcData[i * 4 + 1] = arc?.span ?? 0
			arcData[i * 4 + 2] = arc?.curl ?? 0
			arcData[i * 4 + 3] = arc === undefined ? 0 : Math.sin((Math.PI * arc.life) / arc.duration) * 0.8
		}
		field.uCenter.value = [width / 2, height / 2]
		field.uRadius.value = radius
		field.uDpr.value = renderer.dpr
		field.uLine.value = Math.max(MIN_LINE, radius * 0.0035)
		field.uTime.value = rimTime
		field.uFrame.value = Math.floor(rimTime * 24) % 100000
		field.uBins.value = clamp(Math.round((Math.PI * 2 * radius) / 2.6), MIN_BINS, 900)
		field.uCrackle.value = CRACKLE + charge
		field.uGlow.value = GLOW * (1 + charge) * (look.light ? 0.35 : 1)
		field.uHaze.value = HAZE * (look.light ? 0.6 : 1)
		field.uPresence.value = presence
		field.uUnfold.value = unfold
		field.uBloom.value = presence * presence
		field.uInside.value = smooth(0.2, 0.95, introClock)
		field.uRim.value = [...palette.rim]
		field.uRimHot.value = [...palette.rimHot]
		field.uRimMid.value = [...palette.rimMid]
		field.uRimDeep.value = [...palette.rimDeep]
		field.uSpark.value = [...palette.spark]
		field.uSparkGlow.value = [...palette.sparkGlow]
		field.uHazeColor.value = [...palette.haze]
		field.uEdgeColor.value = [...palette.edge]
		dust.uDustTime.value = dustTime
		dust.uTurn.value = [
			SWAY * 0.42 * Math.sin(dustTime * 0.23),
			SWAY * 0.12 * Math.sin(dustTime * 0.17 + 1.3),
		]
		dust.uViewport.value = [width, height]
		dust.uReveal.value = smooth(0.18, 1, introClock)
		dust.uTones.value = palette.tones.flat()
		dust.uRimTone.value = [...palette.rim]
		composite.uLight.value = look.light ? 1 : 0

		gl.clearColor(0, 0, 0, 0)
		renderer.render({ scene: fieldMesh, target: sceneTarget, clear: true })
		renderer.render({ scene: dustMesh, target: sceneTarget, clear: false })
		renderer.render({ scene: compositeMesh, clear: true })
	}

	/** Copies the shared canvas into each orb in `look`, sizing its canvas to its box first. */
	const copy = (look: OrbLook) => {
		const key = lookKey(look)
		const ratio = renderer.dpr
		for (const { canvas, look: own } of subscribers) {
			if (lookKey(own) !== key) continue
			const w = Math.round(canvas.clientWidth * ratio)
			const h = Math.round(canvas.clientHeight * ratio)
			if (w === 0 || h === 0) continue
			if (canvas.width !== w) canvas.width = w
			if (canvas.height !== h) canvas.height = h
			const context = canvas.getContext("2d")
			if (context === null) continue
			context.clearRect(0, 0, w, h)
			context.drawImage(gl.canvas, 0, 0, w, h)
		}
	}

	const draw = () => {
		fit()
		const looks = new Map<string, OrbLook>()
		for (const { look } of subscribers) looks.set(lookKey(look), look)
		for (const look of looks.values()) {
			paint(look)
			copy(look)
		}
	}

	const frame = (now: number) => {
		raf = 0
		const dt = Math.min(MAX_FRAME_SECONDS, Math.max(MIN_FRAME_SECONDS, (now - last) / 1000))
		last = now
		advance(dt)
		draw()
		if (subscribers.size > 0 && !reducedMotion.matches) raf = requestAnimationFrame(frame)
	}

	const wake = () => {
		if (raf !== 0 || subscribers.size === 0) return
		last = performance.now()
		raf = requestAnimationFrame(frame)
	}
	reducedMotion.addEventListener("change", wake)

	return {
		add: (subscriber: Subscriber) => {
			if (subscribers.size === 0) introClock = 0
			subscribers.add(subscriber)
			wake()
		},
		remove: (subscriber: Subscriber) => {
			subscribers.delete(subscriber)
		},
		wake,
		get empty() {
			return subscribers.size === 0
		},
		dispose: () => {
			cancelAnimationFrame(raf)
			reducedMotion.removeEventListener("change", wake)
			points.remove()
			gl.deleteTexture(home.texture)
			gl.deleteTexture(seed.texture)
			gl.deleteFramebuffer(sceneTarget.buffer)
			for (const texture of sceneTarget.textures) gl.deleteTexture(texture.texture)
			gl.getExtension("WEBGL_lose_context")?.loseContext()
		},
	}
}

type Engine = NonNullable<ReturnType<typeof makeEngine>>

let engine: Engine | null = null

/**
 * Draws the orb into `canvas`, in `look`, until released. The canvas sets its own size in CSS; the orb
 * fills half of it, so its glow has the rest to spill into.
 */
const attachOrb = (canvas: HTMLCanvasElement, look: OrbLook): Orb => {
	engine ??= makeEngine()
	const subscriber: Subscriber = { canvas, look }
	engine?.add(subscriber)
	return {
		restyle: (next) => {
			subscriber.look = next
			engine?.wake()
		},
		release: () => {
			if (engine === null) return
			engine.remove(subscriber)
			if (!engine.empty) return
			engine.dispose()
			engine = null
		},
	}
}

/** Keeps an orb drawing in the canvas while it is on the page, recoloured as the theme changes. */
const DrawAgentOrb = Mount.makeStream(
	"DrawAgentOrb",
	{ args: { color: Schema.String, light: Schema.Boolean } },
	(node: HTMLCanvasElement, initial, changes) =>
		Stream.callback<never>(
			Effect.fnUntraced(function* () {
				const orb = yield* Effect.acquireRelease(
					Effect.sync(() => attachOrb(node, initial)),
					(orb) => Effect.sync(orb.release),
				)
				yield* Stream.runForEach(changes, (look) => Effect.sync(() => orb.restyle(look))).pipe(
					Effect.forkScoped,
				)
			}),
		),
)

/**
 * The orb as an element: a box the layout sees (`.agent-orb`, sized in `styles.css`) holding a canvas
 * twice as big, centred on it, so the glow spills past the box without moving anything.
 */
export const AgentOrb = <M>(h: Html.H<M>, look: OrbLook) =>
	h.span
		.class("agent-orb")
		.attr("aria-hidden", "true")
		.children(h.canvas.class("agent-orb-canvas").onMount(DrawAgentOrb(look)))
