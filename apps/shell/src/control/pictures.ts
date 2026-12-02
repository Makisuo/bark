/**
 * What a `run_code` script returned, made ready to send: pictures in it (a screenshot's bytes, a device
 * shot's `image`) come out as images of their own, labelled and left in the value as `"[image N]"`, and
 * the rest is JSON. A script that returns twenty screenshots gives twenty images, not megabytes of
 * numbers.
 */
import type { CodeResult, ImageFormat } from "@bark/control"

/** The most JSON a script's value may come to; past it, the value is cut. */
const MAX_VALUE_CHARS = 60_000

type Image = CodeResult["images"][number]

const isBytes = (value: unknown): value is Uint8Array =>
	value instanceof Uint8Array || ArrayBuffer.isView(value)

/** PNG starts with 0x89 "PNG", JPEG with 0xFF 0xD8, WebP with "RIFF"; a screenshot is PNG otherwise. */
const formatOf = (bytes: Uint8Array): ImageFormat =>
	bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpeg" : bytes[0] === 0x52 && bytes[1] === 0x49 ? "webp" : "png"

const labelOf = (path: string, holder: unknown) => {
	if (
		holder !== null &&
		typeof holder === "object" &&
		"device" in holder &&
		"width" in holder &&
		"height" in holder
	)
		return `${String(holder.device)} ${String(holder.width)}×${String(holder.height)}`
	return path === "" ? "the returned picture" : path
}

/** BOUNDARY: `value` is whatever the script returned, structured-cloned out of its page. */
export const pictureOut = (value: unknown, logs: ReadonlyArray<string>, ms: number): CodeResult => {
	const images: Array<Image> = []
	const strip = (node: unknown, path: string, holder: unknown): unknown => {
		if (isBytes(node)) {
			const bytes = new Uint8Array(node.buffer, node.byteOffset, node.byteLength)
			images.push({ label: labelOf(path, holder), format: formatOf(bytes), image: bytes })
			return `[image ${images.length}]`
		}
		if (Array.isArray(node)) return node.map((each, index) => strip(each, `${path}[${index}]`, node))
		if (node !== null && typeof node === "object")
			return Object.fromEntries(
				Object.entries(node).map(([key, each]) => [
					key,
					strip(each, path === "" ? key : `${path}.${key}`, node),
				]),
			)
		return node
	}
	const stripped = strip(value, "", null)
	const json = stripped === undefined ? "undefined" : JSON.stringify(stripped, null, 1)
	return {
		value:
			json.length > MAX_VALUE_CHARS ? `${json.slice(0, MAX_VALUE_CHARS)}\n… (cut: return less)` : json,
		images,
		logs,
		ms,
	}
}
