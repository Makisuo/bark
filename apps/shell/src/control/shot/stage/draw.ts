/**
 * Draws the stage's scene onto its canvas as a camera would take it. The scene is drawn many times, each
 * through one pinhole of the lens (`camera.ts`) and moved by a part of a pixel, and the drawings are
 * averaged: that is the blur of what is out of focus, and the smoothness of every edge, at once and with
 * nothing approximated. What is bright then glows a little, and the result is put on the canvas over
 * whatever the page has behind it.
 *
 * Colours are added up as light and only turned into the canvas's own at the end, so the shot on a
 * screen in focus comes out pixel for pixel the colours it went in.
 */
import * as THREE from "three"
import { blurAt, pinholesOf, sightOf } from "./camera.ts"
import type { StageSpec } from "./spec.ts"

/** The most image pixels the stage draws: past it the canvas is drawn smaller and stretched. */
const MOST_PIXELS = 9_000_000
/** The drawings a picture is made of with everything in focus: enough to smooth its edges. */
const FEWEST_PASSES = 20
const MOST_PASSES = 360
/** How many image pixels apart two pinholes' drawings of the most blurred thing may land. */
const PASS_STEP = 2.1
/** The glow is drawn at a quarter of the picture's size, and at each of these halvings of that. */
const GLOW_LEVELS = 4
/** How much of what is bright the strongest glow adds back around it. */
const GLOW = 0.08
/** How far apart the strongest lens pulls red and blue at the picture's corners, as a share of its width. */
const FRINGE = 0.0034

const VERTEX = `
varying vec2 at;
void main() {
	at = uv;
	gl_Position = vec4(position.xy, 0.0, 1.0);
}`

/** Adds one drawing's share to the sum of those before it. */
const ADD = `
uniform sampler2D sum;
uniform sampler2D drawn;
uniform float share;
varying vec2 at;
void main() {
	gl_FragColor = texture2D(sum, at) + texture2D(drawn, at) * share;
}`

/** One drawing's share alone, for a card that adds it onto the sum itself. */
const ADD_ONTO = `
uniform sampler2D drawn;
uniform float share;
varying vec2 at;
void main() {
	gl_FragColor = texture2D(drawn, at) * share;
}`

/** What of the picture is bright enough to glow. */
const BRIGHT = `
uniform sampler2D picture;
varying vec2 at;
void main() {
	vec4 light = texture2D(picture, at);
	float most = max(light.r, max(light.g, light.b));
	gl_FragColor = vec4(light.rgb * smoothstep(0.72, 1.0, most), 1.0);
}`

/** A blur along one direction: nine taps of a bell curve. */
const BLUR = `
uniform sampler2D picture;
uniform vec2 step;
varying vec2 at;
void main() {
	vec3 sum = texture2D(picture, at).rgb * 0.2270270270;
	sum += (texture2D(picture, at + step * 1.3846153846).rgb + texture2D(picture, at - step * 1.3846153846).rgb) * 0.3162162162;
	sum += (texture2D(picture, at + step * 3.2307692308).rgb + texture2D(picture, at - step * 3.2307692308).rgb) * 0.0702702703;
	gl_FragColor = vec4(sum, 1.0);
}`

/** The summed drawings as the canvas's colours, with the glow over them. */
const PRESENT = `
uniform sampler2D sum;
uniform sampler2D glow0;
uniform sampler2D glow1;
uniform sampler2D glow2;
uniform sampler2D glow3;
uniform float glow;
uniform vec2 fringe;
varying vec2 at;
vec3 encoded(vec3 light) {
	vec3 held = clamp(light, 0.0, 1.0);
	return mix(held * 12.92, 1.055 * pow(held, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, held));
}
float grain(vec2 seed) {
	return fract(sin(dot(seed, vec2(12.9898, 78.233))) * 43758.5453);
}
void main() {
	vec4 light = texture2D(sum, at);
	// A lens bends red a little less than blue, and by more the further from its middle: toward the
	// corners the two are a pixel or so apart.
	vec2 off = at - 0.5;
	vec2 apart = off * dot(off, off) * fringe;
	light.r = texture2D(sum, at - apart).r;
	light.b = texture2D(sum, at + apart).b;
	float cover = clamp(light.a, 0.0, 1.0);
	vec3 own = cover > 0.0 ? light.rgb / cover : vec3(0.0);
	vec3 halo = texture2D(glow0, at).rgb * 0.4 + texture2D(glow1, at).rgb * 0.3 + texture2D(glow2, at).rgb * 0.2 + texture2D(glow3, at).rgb * 0.1;
	// The glow is light over whatever is behind it. Over the thing itself it is held back, so a bright
	// screen keeps its contrast.
	vec3 colour = encoded(own) * cover + encoded(halo * glow) * (1.0 - cover * 0.75);
	// A grain finer than the eye sees keeps the glow's slow falloff from showing as bands.
	colour += (grain(gl_FragCoord.xy) - 0.5) / 255.0 * step(0.0001, cover + halo.r + halo.g + halo.b);
	colour = clamp(colour, 0.0, 1.0);
	// Light with no cover of its own cannot be kept in a picture: the glow covers as much as it is bright.
	gl_FragColor = vec4(colour, max(cover, max(colour.r, max(colour.g, colour.b))));
}`

const target = (width: number, height: number, type: THREE.TextureDataType, depth: boolean) =>
	new THREE.WebGLRenderTarget(width, height, {
		type,
		format: THREE.RGBAFormat,
		minFilter: THREE.LinearFilter,
		magFilter: THREE.LinearFilter,
		depthBuffer: depth,
		stencilBuffer: false,
		generateMipmaps: false,
	})

/** A step of the drawing that fills its whole target from other pictures. */
const passOf = <Uniforms extends { readonly [name: string]: THREE.IUniform }>(
	fragment: string,
	uniforms: Uniforms,
) => {
	const material = new THREE.ShaderMaterial({
		vertexShader: VERTEX,
		fragmentShader: fragment,
		uniforms,
		depthTest: false,
		depthWrite: false,
		blending: THREE.NoBlending,
	})
	const scene = new THREE.Scene()
	scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material))
	return { scene, uniforms, material }
}

/** A place in the unit square from a sequence that covers it evenly however many are taken. */
const scattered = (index: number, base: number) => {
	let [share, at, left] = [1, 0, index]
	while (left > 0) {
		share /= base
		at += share * (left % base)
		left = Math.floor(left / base)
	}
	return at
}

/** How many image pixels the stage draws per canvas pixel: what was asked, or what fits. */
export const ratioOf = (spec: Pick<StageSpec, "width" | "height" | "ratio">) =>
	Math.min(spec.ratio, Math.sqrt(MOST_PIXELS / (spec.width * spec.height)))

/**
 * How many drawings make the picture: enough that the most blurred thing in it, between `nearest` and
 * `furthest` in front of the canvas, is a smooth smear and not a row of copies.
 */
export const passesOf = (spec: StageSpec, nearest: number, furthest: number) => {
	const most = Math.max(blurAt(spec, nearest), blurAt(spec, furthest)) * ratioOf(spec)
	return Math.round(Math.min(MOST_PASSES, Math.max(FEWEST_PASSES, ((most * 2) / PASS_STEP) ** 2 * 0.8)))
}

/** Draws `scene` onto the renderer's canvas for `spec`, and says how many drawings it took. */
export const drawStage = (renderer: THREE.WebGLRenderer, scene: THREE.Scene, spec: StageSpec): number => {
	const ratio = ratioOf(spec)
	const [width, height] = [Math.round(spec.width * ratio), Math.round(spec.height * ratio)]
	renderer.setPixelRatio(1)
	renderer.setSize(width, height, false)

	const reach = new THREE.Box3().setFromObject(scene)
	const passes = passesOf(spec, reach.max.z, reach.min.z)
	const pinholes = pinholesOf(passes, spec.aperture)

	const drawn = target(width, height, THREE.HalfFloatType, true)
	drawn.texture.minFilter = THREE.NearestFilter
	drawn.texture.magFilter = THREE.NearestFilter
	// Where the card can add onto a target of floats the sum is one target; where it cannot, it is two,
	// each drawing's share added to one into the other.
	const blends = renderer.extensions.has("EXT_float_blend")
	const sums = Array.from({ length: blends ? 1 : 2 }, () => target(width, height, THREE.FloatType, false))
	for (const each of sums) {
		each.texture.minFilter = THREE.NearestFilter
		each.texture.magFilter = THREE.NearestFilter
	}
	const first = sums[0]
	if (first === undefined) return 0

	const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
	const camera = new THREE.PerspectiveCamera()
	camera.matrixAutoUpdate = false
	const add = passOf(blends ? ADD_ONTO : ADD, {
		sum: { value: first.texture },
		drawn: { value: drawn.texture },
		share: { value: 1 / passes },
	})
	if (blends) {
		add.material.blending = THREE.CustomBlending
		add.material.blendEquation = THREE.AddEquation
		add.material.blendSrc = THREE.OneFactor
		add.material.blendDst = THREE.OneFactor
		add.material.blendSrcAlpha = THREE.OneFactor
		add.material.blendDstAlpha = THREE.OneFactor
	}

	renderer.setClearColor(0x000000, 0)
	renderer.setRenderTarget(first)
	renderer.clear()
	let sum = first
	for (let pass = 0; pass < passes; pass++) {
		const nudge = [
			(scattered(pass + 1, 2) - 0.5) / ratio,
			(scattered(pass + 1, 3) - 0.5) / ratio,
		] as const
		const sight = sightOf(spec, pinholes[pass], nudge)
		camera.matrix.makeTranslation(sight.position)
		camera.matrixWorld.copy(camera.matrix)
		camera.matrixWorldInverse.copy(camera.matrix).invert()
		camera.projectionMatrix.copy(sight.projection)
		camera.projectionMatrixInverse.copy(sight.projection).invert()
		renderer.setRenderTarget(drawn)
		renderer.clear()
		renderer.render(scene, camera)
		const onto = sums[(pass + 1) % sums.length] ?? first
		if (!blends) add.uniforms.sum.value = sum.texture
		renderer.setRenderTarget(onto)
		renderer.render(add.scene, flat)
		sum = onto
	}
	drawn.dispose()

	// What is bright, blurred wider at each smaller size, is the glow.
	const levels = Array.from({ length: GLOW_LEVELS }, (_, level) => {
		const [across, down] = [
			Math.max(2, Math.round(width / 2 ** (level + 2))),
			Math.max(2, Math.round(height / 2 ** (level + 2))),
		]
		return {
			across,
			down,
			held: target(across, down, THREE.HalfFloatType, false),
			spare: target(across, down, THREE.HalfFloatType, false),
		}
	})
	if (spec.bloom > 0) {
		const bright = passOf(BRIGHT, { picture: { value: sum.texture } })
		const blur = passOf(BLUR, { picture: { value: sum.texture }, step: { value: new THREE.Vector2() } })
		levels.forEach((level, index) => {
			const before = levels[index - 1]
			if (before === undefined) {
				renderer.setRenderTarget(level.held)
				renderer.render(bright.scene, flat)
			} else {
				// The level before, blurred already, drawn at half its size.
				blur.uniforms.picture.value = before.held.texture
				blur.uniforms.step.value.set(0, 0)
				renderer.setRenderTarget(level.held)
				renderer.render(blur.scene, flat)
			}
			for (let round = 0; round < 2; round++) {
				blur.uniforms.picture.value = level.held.texture
				blur.uniforms.step.value.set(1 / level.across, 0)
				renderer.setRenderTarget(level.spare)
				renderer.render(blur.scene, flat)
				blur.uniforms.picture.value = level.spare.texture
				blur.uniforms.step.value.set(0, 1 / level.down)
				renderer.setRenderTarget(level.held)
				renderer.render(blur.scene, flat)
			}
		})
	}
	const present = passOf(PRESENT, {
		sum: { value: sum.texture },
		glow0: { value: levels[0]?.held.texture ?? null },
		glow1: { value: levels[1]?.held.texture ?? null },
		glow2: { value: levels[2]?.held.texture ?? null },
		glow3: { value: levels[3]?.held.texture ?? null },
		glow: { value: spec.bloom * GLOW },
		fringe: { value: new THREE.Vector2(spec.fringe * FRINGE, (spec.fringe * FRINGE * width) / height) },
	})
	// Between two pixels the sum is read as a blend of them, where the card can blend floats.
	if (renderer.extensions.has("OES_texture_float_linear")) {
		sum.texture.minFilter = THREE.LinearFilter
		sum.texture.magFilter = THREE.LinearFilter
		sum.texture.needsUpdate = true
	}
	renderer.setRenderTarget(null)
	renderer.clear()
	renderer.render(present.scene, flat)
	return passes
}
