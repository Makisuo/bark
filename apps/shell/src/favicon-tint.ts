/**
 * Fetching a favicon and working out its main colour (`favicon-color.ts`), which a Favorite's ring is
 * drawn in. The icon is fetched in its tab's session, so a site that serves its icon only to signed-in
 * visitors still gives it.
 */
import type { ThemeColor } from "@bark/protocol"
import { Effect, Option } from "effect"
import type { Session } from "./engine/Engine.ts"
import { largestIcoImage, mainColorOf, svgColorOf } from "./favicon-color.ts"

/** Small enough to be quick, big enough that a thin glyph's colour still counts. */
const SAMPLE = 32

const colorOfBytes = (
	pixelsOf: (image: Uint8Array) => Option.Option<Uint8Array>,
	bytes: Uint8Array,
	type: string,
): ThemeColor | null => {
	const head = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart()
	if (type.includes("svg") || head.startsWith("<")) return svgColorOf(new TextDecoder().decode(bytes))
	const pixels = pixelsOf(bytes)
	if (Option.isSome(pixels)) return mainColorOf(pixels.value, "bgra")
	// The desktop decodes PNG and JPEG; an `.ico` on macOS is read here.
	const ico = largestIcoImage(bytes)
	if (ico === null) return null
	if (ico._tag === "Pixels") return mainColorOf(ico.rgba, "rgba")
	const png = pixelsOf(ico.bytes)
	return Option.isSome(png) ? mainColorOf(png.value, "bgra") : null
}

/** The main colour of the icon at `src` (a web or `data:` URL), or `null` when it cannot be read. */
export const tintOfIcon = (
	session: Session,
	src: string,
	/** The desktop's decoding of an image to BGRA pixels (`Desktop.pixels`). */
	pixels: (image: Uint8Array, size: number) => Option.Option<Uint8Array>,
) =>
	Effect.gen(function* () {
		const response = src.startsWith("data:")
			? yield* Effect.tryPromise(() => fetch(src))
			: yield* session.fetch(src)
		if (!response.ok) return null
		const bytes = new Uint8Array(yield* Effect.tryPromise(() => response.arrayBuffer()))
		return colorOfBytes(
			(image) => pixels(image, SAMPLE),
			bytes,
			response.headers.get("content-type") ?? "",
		)
	}).pipe(
		// Offline, or an icon gone since: the ring keeps the theme's accent.
		Effect.orElseSucceed(() => null),
	)
