/**
 * Fetching a favicon and working out its main colour (`favicon-color.ts`), which a Favorite's ring is
 * drawn in. The icon is fetched in its tab's session, so a site that serves its icon only to signed-in
 * visitors still gives it.
 */
import type { ThemeColor } from "@bark/protocol"
import { nativeImage, type NativeImage, type Session } from "electron"
import { largestIcoImage, mainColorOf, svgColorOf } from "./favicon-color.ts"

/** Small enough to be quick, big enough that a thin glyph's colour still counts. */
const SAMPLE = 32

const pixelsOf = (image: NativeImage) =>
	image.resize({ width: SAMPLE, height: SAMPLE, quality: "good" }).toBitmap()

const colorOfBytes = (bytes: Uint8Array, type: string): ThemeColor | null => {
	const head = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart()
	if (type.includes("svg") || head.startsWith("<")) return svgColorOf(new TextDecoder().decode(bytes))
	const image = nativeImage.createFromBuffer(Buffer.from(bytes))
	if (!image.isEmpty()) return mainColorOf(pixelsOf(image), "bgra")
	// Electron decodes PNG and JPEG; an `.ico` on macOS is read here.
	const ico = largestIcoImage(bytes)
	if (ico === null) return null
	if (ico._tag === "Pixels") return mainColorOf(ico.rgba, "rgba")
	const png = nativeImage.createFromBuffer(Buffer.from(ico.bytes))
	return png.isEmpty() ? null : mainColorOf(pixelsOf(png), "bgra")
}

/** The main colour of the icon at `src` (a web or `data:` URL), or `null` when it cannot be read. */
export const tintOfIcon = async (session: Session, src: string): Promise<ThemeColor | null> => {
	try {
		const response = src.startsWith("data:") ? await fetch(src) : await session.fetch(src)
		if (!response.ok) return null
		const bytes = new Uint8Array(await response.arrayBuffer())
		return colorOfBytes(bytes, response.headers.get("content-type") ?? "")
	} catch {
		// Offline, or an icon gone since: the ring keeps the theme's accent.
		return null
	}
}
