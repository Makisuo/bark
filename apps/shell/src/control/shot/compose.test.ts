import { Result } from "effect"
import { describe, expect, it } from "vitest"
import { isPaint } from "./backgrounds.ts"
import type { Palette } from "./color.ts"
import { composeShot, type ShotStyle } from "./compose.ts"
import { dataUrlOf } from "./render.ts"
import { styleOf } from "./style.ts"

const palette: Palette = {
	dark: false,
	average: { r: 250, g: 250, b: 250 },
	top: { r: 255, g: 255, b: 255 },
	topUniform: true,
	accent: { hue: 262, chroma: 0.2 },
}
const measured = { width: 1440, height: 900, palette }
const pictures = { shot: "data:image/png;base64,AAAA", backdrop: null }

const styled = (look: Parameters<typeof styleOf>[0]): ShotStyle =>
	Result.getOrThrow(styleOf(look, { kind: "page", url: "https://example.com/" })).style

/** The page as it is pictured, a staged one with a stand-in for its face. */
const pageOf = (style: ShotStyle, shot = measured) => {
	const composed = composeShot(style, shot, pictures, 2)
	return composed.kind === "flat" ? composed.html : composed.page("data:image/png;base64,FACE")
}
const stagedOf = (style: ShotStyle, shot = measured) => {
	const composed = composeShot(style, shot, pictures, 2)
	if (composed.kind !== "staged") throw new Error("the shot was not staged")
	return composed
}

describe("composeShot", () => {
	it("draws on the canvas asked for", () => {
		const composed = composeShot(styled({ canvas: "instagram" }), measured, pictures, 2)
		expect([composed.width, composed.height]).toEqual([1080, 1080])
	})

	it("does not let a page's title write markup, on the page or on a thing's face", () => {
		const title = `</div><script>alert(1)</script>"`
		for (const html of [pageOf(styled({ title })), stagedOf(styled({ title, tilt: "left" })).face.html]) {
			expect(html).not.toContain("<script>")
			expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;&quot;")
		}
	})

	it("allows every page its own styles and data images, and nothing else", () => {
		const policy = `default-src 'none'; img-src data:; style-src 'unsafe-inline'`
		expect(pageOf(styled({}))).toContain(policy)
		const staged = stagedOf(styled({ frame: "phone" }))
		expect(staged.face.html).toContain(policy)
		expect(staged.page("data:,")).toContain(policy)
	})

	it("leaves a window facing the eye to the page, and stages what is turned, a device, or seen through a lens", () => {
		const kind = (look: Parameters<typeof styleOf>[0]) =>
			composeShot(styled(look), measured, pictures, 2).kind
		expect(kind({})).toBe("flat")
		expect(kind({ rotate: 8 })).toBe("flat")
		expect(kind({ tilt: "left" })).toBe("staged")
		expect(kind({ frame: "phone" })).toBe("staged")
		expect(kind({ lens: "portrait" })).toBe("staged")
	})

	it("gives a device no band: it has an edge of its own", () => {
		const glass = (frame: "browser" | "phone") =>
			pageOf(styled({ frame, border: "glass" })).includes("backdrop-filter")
		expect(glass("browser")).toBe(true)
		expect(glass("phone")).toBe(false)
	})

	it("keeps a turned window's band on the page, under the stage's canvas", () => {
		const html = pageOf(styled({ border: "glass", tilt: "left" }))
		expect(html.indexOf(`<div class="band">`)).toBeGreaterThan(-1)
		expect(html.indexOf(`<div class="band">`)).toBeLessThan(html.indexOf(`<canvas id="stage">`))
	})

	it("asks the stage for the thing each frame is", () => {
		const model = (frame: "browser" | "phone" | "tablet" | "laptop", shot = measured) =>
			stagedOf(styled({ frame, tilt: "iso-left" }), shot).spec.model
		expect(model("browser").kind).toBe("sheet")
		const phone = model("phone", { ...measured, width: 393, height: 852 })
		expect(phone.kind === "slab" && phone.buttons.length).toBe(4)
		const tablet = model("tablet")
		expect(tablet.kind === "slab" && tablet.camera !== null && tablet.island === null).toBe(true)
		expect(model("laptop").kind).toBe("laptop")
	})

	it("puts the screen inside the body, at the size the body has on the canvas", () => {
		const { model } = stagedOf(styled({ frame: "phone" }), { ...measured, width: 393, height: 852 }).spec
		if (model.kind !== "slab") throw new Error("a phone is a slab")
		expect(model.screen.left).toBeGreaterThan(0)
		expect(model.screen.left + model.screen.width).toBeCloseTo(model.width - model.screen.left, 6)
		expect(model.height).toBeLessThanOrEqual(900)
	})

	it("pictures the face no finer than a card takes, and finer the larger it will be seen", () => {
		const scale = (zoom: number) => stagedOf(styled({ tilt: "left", zoom })).face.scale
		expect(scale(200)).toBeGreaterThan(scale(100))
		const huge = stagedOf(styled({ tilt: "left", zoom: 400 }), { ...measured, width: 5000, height: 3000 })
		expect(huge.face.width * huge.face.scale).toBeLessThanOrEqual(8192)
		expect(huge.face.width * huge.face.height * huge.face.scale ** 2).toBeLessThanOrEqual(16_000_001)
	})

	it("casts a thing's shadow from its back, on the page", () => {
		const html = (shadow: "soft" | "none") => pageOf(styled({ frame: "phone", tilt: "iso-left", shadow }))
		expect(html("soft")).toContain(`<div class="ground">`)
		expect(html("soft")).toMatch(/\.ground\{[^}]*translateZ\(-/)
		expect(html("none")).not.toContain(`<div class="ground">`)
	})

	it("casts a laptop's shadow from under its deck, and leaves room for the deck below the lid", () => {
		const staged = stagedOf(styled({ frame: "laptop" }))
		const html = staged.page("data:,")
		expect(html).toContain(`<div class="deckground">`)
		expect(html).not.toContain(`<div class="ground">`)
		expect(staged.spec.origin.y + staged.spec.model.height / 2).toBeLessThan(900 * 0.8)
	})

	it("opens the lens for a turned shot and shuts it for one asked to be sharp", () => {
		const aperture = (look: Parameters<typeof styleOf>[0]) => stagedOf(styled(look)).spec.aperture
		expect(aperture({ tilt: "left" })).toBeGreaterThan(0)
		expect(aperture({ tilt: "left", lens: "none" })).toBe(0)
		expect(aperture({ tilt: "left", lensStrength: 200 })).toBeCloseTo(aperture({ tilt: "left" }) * 2, 6)
	})

	it("focuses where it is asked to along a turned shot", () => {
		const depth = (focus: number) => stagedOf(styled({ tilt: "up", focus })).spec.focus
		expect(depth(50)).toBeCloseTo(0, 6)
		expect(depth(0)).toBeGreaterThan(0)
		expect(depth(100)).toBeCloseTo(-depth(0), 6)
	})

	it("lays the lens's corners and grain over the page, and not over a clear one", () => {
		const finished = (background: string) =>
			pageOf(styled({ tilt: "left", background })).includes(`id="sensor"`)
		expect(finished("aurora")).toBe(true)
		expect(finished("transparent")).toBe(false)
		expect(pageOf(styled({ tilt: "left", lens: "none" }))).not.toContain(`id="sensor"`)
	})

	it("shows a page on a phone under a status bar, and a picture of a screen as it is", () => {
		const phone = { ...measured, width: 393, height: 852 }
		const bar = `<div class="status">`
		expect(stagedOf(styled({ frame: "phone" }), phone).face.html).toContain(bar)
		const picture = Result.getOrThrow(styleOf({ frame: "phone" }, { kind: "piece", url: "" })).style
		expect(stagedOf(picture, phone).face.html).not.toContain(bar)
	})

	it("leaves grain off a clear background, where there is nothing to grain", () => {
		const grain = (background: string) =>
			pageOf(styled({ background, noise: 50 })).includes("feTurbulence")
		expect(grain("aurora")).toBe(true)
		expect(grain("transparent")).toBe(false)
	})
})

describe("isPaint", () => {
	it("takes colours and gradients", () => {
		expect(isPaint("#0f172a")).toBe(true)
		expect(isPaint("burlywood")).toBe(true)
		expect(isPaint("oklch(0.7 0.15 250 / 80%)")).toBe(true)
		expect(isPaint("linear-gradient(135deg, #0f172a 0%, rgb(124 58 237) 60%, hotpink)")).toBe(true)
	})

	it("refuses what could load something or end its declaration", () => {
		expect(isPaint("url(https://example.com/a.png)")).toBe(false)
		expect(isPaint("red; } body { display: none")).toBe(false)
		expect(isPaint("red</style>")).toBe(false)
		expect(isPaint("var(--x)")).toBe(false)
		expect(isPaint("image-set(a 1x)")).toBe(false)
	})

	it("refuses a gradient left open, which would swallow the rules after it", () => {
		expect(isPaint("linear-gradient(red, blue")).toBe(false)
		expect(isPaint("red) body (")).toBe(false)
		expect(isPaint("")).toBe(false)
	})
})

describe("dataUrlOf", () => {
	it("names a picture by its first bytes, and refuses anything else", () => {
		expect(dataUrlOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]))).toMatch(/^data:image\/png;base64,/)
		expect(dataUrlOf(new Uint8Array([0xff, 0xd8, 0xff]))).toMatch(/^data:image\/jpeg;base64,/)
		expect(dataUrlOf(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull()
		expect(dataUrlOf(new TextEncoder().encode("GIF89a"))).toBeNull()
	})
})
