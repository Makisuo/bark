/** What the CLI and the MCP server both say and decide about a styled shot's file. */
import { ControlError, type ImageFormat, MAX_PICTURE_BYTES } from "@bark/control"
import { Effect, FileSystem, Result } from "effect"
import { basename, extname } from "node:path"

/** The extension a picture's file has. */
export const extensionOf = (format: ImageFormat) => (format === "jpeg" ? "jpg" : format)

const FORMAT_OF = new Map<string, ImageFormat>([
	[".png", "png"],
	[".jpg", "jpeg"],
	[".jpeg", "jpeg"],
	[".webp", "webp"],
])

/**
 * The format a shot is saved in: the one asked for, else the one `output`'s name says, else PNG. A shot is
 * only ever saved under a picture's name, in the format the name says, so a file that is not a picture is
 * never written over and no file holds another format than its name gives.
 */
export const formatFor = (
	output: string | undefined,
	format: ImageFormat | undefined,
): Result.Result<ImageFormat, string> => {
	if (output === undefined) return Result.succeed(format ?? "png")
	const named = FORMAT_OF.get(extname(output).toLowerCase())
	if (named === undefined)
		return Result.fail(`A shot is saved as .png, .jpg or .webp, not as ${basename(output)}`)
	return format === undefined || format === named
		? Result.succeed(named)
		: Result.fail(`${basename(output)} is a ${named}'s name, and the format asked for is ${format}`)
}

const invalid = (message: string) => new ControlError({ reason: "Invalid", message })

/**
 * A picture read from the file named, to style or to stand behind a shot: a file, no larger than Bark
 * takes, so a device or a pipe is not read for ever and no message is too long for the socket.
 */
export const readPicture = (file: string | undefined) =>
	file === undefined
		? Effect.succeed(undefined)
		: Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const info = yield* fs.stat(file)
				if (info.type !== "File" || Number(info.size) > MAX_PICTURE_BYTES)
					return yield* invalid(
						`${file} is not a picture of at most ${MAX_PICTURE_BYTES / (1024 * 1024)} MB`,
					)
				return yield* fs.readFile(file)
			}).pipe(
				Effect.catchTag("PlatformError", (error) =>
					Effect.fail(invalid(`Cannot read ${file}: ${error.message}`)),
				),
			)

/** The format to save in (`formatFor`), or the request's failure for a name no shot is saved under. */
export const formatOrFail = (output: string | undefined, format: ImageFormat | undefined) =>
	Result.match(formatFor(output, format), {
		onFailure: (message) => Effect.fail(invalid(message)),
		onSuccess: Effect.succeed,
	})

export interface SavedShot {
	readonly width: number
	readonly height: number
	readonly format: ImageFormat
	readonly bytes: number
	/** Whether the page was longer than can be drawn, and was cut. */
	readonly cut: boolean
}

const sizeOf = (bytes: number) =>
	bytes >= 1024 * 1024
		? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
		: `${Math.max(1, Math.round(bytes / 1024))} kB`

/** `3200×1800 png, 2.1 MB`: what a saved shot is, after its path. */
export const savedLine = (shot: SavedShot) =>
	`${shot.width}×${shot.height} ${shot.format}, ${sizeOf(shot.bytes)}${shot.cut ? ", cut: the page is longer than can be drawn" : ""}`
