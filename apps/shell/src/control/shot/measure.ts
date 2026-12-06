/**
 * What a styled shot's page reads off its pictures before it is composed: the shot's size, a small sample
 * of its pixels and its top edge's (the palette is made from them, `color.ts`), whether the background's
 * own picture is one, and whether CSS takes a paint an agent wrote.
 *
 * `measurePage` is turned into source with `toString()` and evaluated in the page, so it must not use
 * anything from outside its own body.
 */

export interface MeasureRequest {
	/** The sample is this many pixels a side. */
	readonly sample: number
	/** How many of the shot's rows of pixels, from the top, count as its top edge. */
	readonly edge: number
	/** A CSS background to try, or `null`. */
	readonly paint: string | null
}

export const measurePage = (request: MeasureRequest) => {
	const picture = (id: string) => {
		const element = document.getElementById(id)
		return element instanceof HTMLImageElement ? element : null
	}
	const shot = picture("shot")
	const backdrop = picture("backdrop")
	const decoded = (image: HTMLImageElement | null) =>
		image === null
			? Promise.resolve(false)
			: image.decode().then(
					() => image.naturalWidth > 0 && image.naturalHeight > 0,
					() => false,
				)
	return Promise.all([decoded(shot), decoded(backdrop)]).then(([shotOk, backdropOk]) => {
		if (shot === null || !shotOk) return { ok: false as const }
		const canvas = document.createElement("canvas")
		canvas.width = request.sample
		canvas.height = request.sample
		const context = canvas.getContext("2d", { willReadFrequently: true })
		if (context === null) return { ok: false as const }
		context.drawImage(shot, 0, 0, request.sample, request.sample)
		const base64 = (bytes: Uint8ClampedArray) => {
			let binary = ""
			for (const byte of bytes) binary += String.fromCharCode(byte)
			return btoa(binary)
		}
		const pixels = base64(context.getImageData(0, 0, request.sample, request.sample).data)
		// The shot's top edge alone, as one row: a window's bar is drawn in its colour.
		context.clearRect(0, 0, request.sample, 1)
		context.drawImage(
			shot,
			0,
			0,
			shot.naturalWidth,
			Math.min(shot.naturalHeight, request.edge),
			0,
			0,
			request.sample,
			1,
		)
		return {
			ok: true as const,
			width: shot.naturalWidth,
			height: shot.naturalHeight,
			pixels,
			edge: base64(context.getImageData(0, 0, request.sample, 1).data),
			backdrop: backdropOk,
			paint: request.paint === null || CSS.supports("background", request.paint),
		}
	})
}
