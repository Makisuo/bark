/** Pictures of a page: a plain screenshot, on devices, or styled to share. */
import {
	ImageFormat,
	ShotBackground,
	ShotBorder,
	ShotCanvasPreset,
	ShotFit,
	ShotFrame,
	ShotOverlay,
	ShotLens,
	ShotOverlayMode,
	ShotPosition,
	ShotShadow,
	ShotTheme,
	ShotTilt,
} from "@bark/control"
import { Console, Effect, FileSystem, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { extensionOf, formatOrFail, readPicture, savedLine } from "../shots.ts"
import { run, print, output, timeout, optional } from "./shared.ts"

export const shotCommands = {
	screenshot: Command.make(
		"screenshot",
		{
			output,
			full: Flag.Boolean("full").pipe(
				Flag.withDescription("The whole page, not just the viewport"),
				Flag.withDefault(false),
			),
			ref: Flag.String("ref").pipe(Flag.withDescription("Only this element"), Flag.optional),
		},
		({ output: file, full, ref: element }) =>
			Effect.gen(function* () {
				const png = yield* run((client, tab) =>
					client("screenshot", { ...tab, fullPage: full, ref: optional(element) }),
				)
				const path = Option.getOrElse(file, () => join(tmpdir(), `bark-screenshot-${Date.now()}.png`))
				const fs = yield* FileSystem.FileSystem
				yield* fs.writeFile(path, png)
				yield* Console.log(resolve(path))
			}),
	).pipe(Command.withDescription("Save a PNG of the tab, even in the background")),

	screenshot_devices: Command.make(
		"screenshots",
		{
			url: Argument.String("url").pipe(
				Argument.withDescription("The page (default: the tab's page, in the tab's session)"),
				Argument.optional,
			),
			devices: Flag.String("devices").pipe(
				Flag.withAlias("d"),
				Flag.withDescription(
					"Comma separated: mobile, mobile-small, mobile-landscape, tablet, tablet-landscape, laptop, desktop, desktop-wide (default mobile,tablet,laptop,desktop)",
				),
				Flag.optional,
			),
			size: Flag.String("size").pipe(
				Flag.withDescription("Your own viewport, WIDTHxHEIGHT; repeat for more"),
				Flag.atLeast(0),
			),
			full: Flag.Boolean("full").pipe(
				Flag.withDescription("Whole pages, not viewports"),
				Flag.withDefault(false),
			),
			format: Flag.Literals("format", ImageFormat.literals).pipe(Flag.optional),
			quality: Flag.Int("quality").pipe(Flag.optional),
			scale: Flag.Finite("scale").pipe(
				Flag.withDescription("Image pixels per CSS pixel (default 1; 0 for each device's own)"),
				Flag.optional,
			),
			out: Flag.String("out").pipe(
				Flag.withAlias("o"),
				Flag.withDescription("Directory to write the pictures to (default a new temp directory)"),
				Flag.optional,
			),
		},
		({ url, devices, size, full, format, quality, scale, out }) =>
			Effect.gen(function* () {
				const sizes = size.map((each) => {
					const [width = 0, height = 0] = each.toLowerCase().split("x").map(Number)
					return { name: each, width, height }
				})
				const shots = yield* run((client, tab) =>
					client("screenshot_devices", {
						...tab,
						url: optional(url),
						devices: Option.isSome(devices)
							? devices.value.split(",").map((each) => each.trim())
							: undefined,
						sizes: sizes.length === 0 ? undefined : sizes,
						fullPage: full,
						format: optional(format),
						quality: optional(quality),
						scale: optional(scale),
					}),
				)
				const fs = yield* FileSystem.FileSystem
				const dir = Option.isSome(out)
					? out.value
					: yield* fs.makeTempDirectory({ prefix: "bark-shots-" })
				yield* fs.makeDirectory(dir, { recursive: true })
				for (const shot of shots) {
					const file = join(dir, `${shot.device}.${shot.format === "jpeg" ? "jpg" : shot.format}`)
					yield* fs.writeFile(file, shot.image)
					yield* Console.log(
						`${resolve(file)}  ${shot.width}×${shot.height} ${shot.ms} ms${shot.cut ? " (cut)" : ""}`,
					)
				}
			}),
	).pipe(Command.withDescription("Picture a page on several devices at once, side by side")),

	screenshot_styled: Command.make(
		"shot",
		{
			url: Argument.String("url").pipe(
				Argument.withDescription(
					"A page to render for the shot (default: the tab as it is, or its page with --device)",
				),
				Argument.optional,
			),
			output,
			device: Flag.String("device").pipe(
				Flag.withAlias("d"),
				Flag.withDescription(
					"Render the page on this device first: mobile, tablet, laptop, desktop, … or WIDTHxHEIGHT (default laptop with a url)",
				),
				Flag.optional,
			),
			full: Flag.Boolean("full").pipe(
				Flag.withDescription("The whole page, not just the viewport"),
				Flag.withDefault(false),
			),
			ref: Flag.String("ref").pipe(Flag.withDescription("Only this element of the tab"), Flag.optional),
			image: Flag.String("image").pipe(
				Flag.withAlias("i"),
				Flag.withDescription("Style this picture (PNG, JPEG, WebP) instead of a page"),
				Flag.optional,
			),
			canvas: Flag.String("canvas").pipe(
				Flag.withAlias("c"),
				Flag.withDescription(
					`Where it will be posted: ${ShotCanvasPreset.literals.join(", ")}; auto to wrap the shot; or WIDTHxHEIGHT (default twitter, 1600x900)`,
				),
				Flag.optional,
			),
			background: Flag.String("background").pipe(
				Flag.withAlias("b"),
				Flag.withDescription(
					`${ShotBackground.literals.join(", ")}, or a CSS colour or gradient (default auto: a mesh of the shot's own colours)`,
				),
				Flag.optional,
			),
			backgroundImage: Flag.String("background-image").pipe(
				Flag.withDescription("A picture to use as the background"),
				Flag.optional,
			),
			backgroundBlur: Flag.Finite("background-blur").pipe(
				Flag.withDescription("Blur of --background-image, 0-100"),
				Flag.optional,
			),
			noise: Flag.Finite("noise").pipe(
				Flag.withDescription("Film grain over the background, 0-100"),
				Flag.optional,
			),
			frame: Flag.Literals("frame", ShotFrame.literals).pipe(
				Flag.withAlias("f"),
				Flag.withDescription(
					"What the shot sits in (default auto: browser for a page, phone or tablet for a mobile device, none for an element or image)",
				),
				Flag.optional,
			),
			theme: Flag.Literals("theme", ShotTheme.literals).pipe(
				Flag.withDescription("Light or dark frame (default auto: by the shot)"),
				Flag.optional,
			),
			title: Flag.String("title").pipe(
				Flag.withDescription("A window's title or a browser's address (default the page's host)"),
				Flag.optional,
			),
			border: Flag.Literals("border", ShotBorder.literals).pipe(
				Flag.withDescription(
					"A band around the shot: frosted glass or a solid mat (a device has its own edge)",
				),
				Flag.optional,
			),
			radius: Flag.Finite("radius").pipe(
				Flag.withDescription("Corner radius in canvas pixels (a device has its own corners)"),
				Flag.optional,
			),
			shadow: Flag.Literals("shadow", ShotShadow.literals).pipe(
				Flag.withAlias("s"),
				Flag.withDescription("Default soft"),
				Flag.optional,
			),
			shadowStrength: Flag.Finite("shadow-strength").pipe(
				Flag.withDescription("0-200, default 100"),
				Flag.optional,
			),
			padding: Flag.Finite("padding").pipe(
				Flag.withAlias("p"),
				Flag.withDescription(
					"Room around the shot, percent of the canvas's shorter side (default 8)",
				),
				Flag.optional,
			),
			fit: Flag.Literals("fit", ShotFit.literals).pipe(
				Flag.withDescription(
					"contain shows all of it; width or height fills that side and lets the rest bleed off the canvas",
				),
				Flag.optional,
			),
			zoom: Flag.Finite("zoom").pipe(
				Flag.withDescription("Percent of the fitted size (default 100)"),
				Flag.optional,
			),
			position: Flag.Literals("position", ShotPosition.literals).pipe(
				Flag.withDescription(
					"The edge or corner the shot is held to; one larger than the canvas bleeds off the other side",
				),
				Flag.optional,
			),
			offsetX: Flag.Finite("offset-x").pipe(
				Flag.withDescription("Nudge right, percent of the canvas's width"),
				Flag.optional,
			),
			offsetY: Flag.Finite("offset-y").pipe(
				Flag.withDescription("Nudge down, percent of the canvas's height"),
				Flag.optional,
			),
			tilt: Flag.Literals("tilt", ShotTilt.literals).pipe(
				Flag.withDescription("Turn the shot in space"),
				Flag.optional,
			),
			rotate: Flag.Finite("rotate").pipe(Flag.withDescription("Degrees clockwise"), Flag.optional),
			overlay: Flag.Literals("overlay", ShotOverlay.literals).pipe(
				Flag.withDescription("Light and shadow cast over the whole picture"),
				Flag.optional,
			),
			overlayMode: Flag.Literals("overlay-mode", ShotOverlayMode.literals).pipe(
				Flag.withDescription(
					"shade darkens what is in shadow (default); light brightens what the sun reaches instead",
				),
				Flag.optional,
			),
			overlayStrength: Flag.Finite("overlay-strength").pipe(
				Flag.withDescription("0-200, default 100"),
				Flag.optional,
			),
			lens: Flag.Literals("lens", ShotLens.literals).pipe(
				Flag.withDescription(
					"The lens it is taken through, for a photographed look: perspective, a falloff of focus on a tilted shot, darker corners, glow and grain (default auto: portrait for a tilted shot or a laptop, none otherwise)",
				),
				Flag.optional,
			),
			focus: Flag.Finite("focus").pipe(
				Flag.withDescription(
					"Where along a tilted shot the lens is focused, 0 (its nearest edge) to 100 (its furthest), default 50",
				),
				Flag.optional,
			),
			lensStrength: Flag.Finite("lens-strength").pipe(
				Flag.withDescription("How strong the lens's blur and finish are, 0-200, default 100"),
				Flag.optional,
			),
			scale: Flag.Finite("scale").pipe(
				Flag.withDescription("Image pixels per canvas pixel, 1-3 (default 2)"),
				Flag.optional,
			),
			format: Flag.Literals("format", ImageFormat.literals).pipe(
				Flag.withDescription("Default png, or what --output's extension says"),
				Flag.optional,
			),
			quality: Flag.Int("quality").pipe(
				Flag.withDescription("0-100 for jpeg and webp (default 92)"),
				Flag.optional,
			),
			wait: Flag.Int("wait").pipe(
				Flag.withDescription("Milliseconds to let a url settle after it loads (default 300)"),
				Flag.optional,
			),
			timeout,
		},
		(flags) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const format = yield* formatOrFail(optional(flags.output), optional(flags.format))
				const image = yield* readPicture(optional(flags.image))
				const backgroundImage = yield* readPicture(optional(flags.backgroundImage))
				const shot = yield* run((client, tab) =>
					client("screenshot_styled", {
						...tab,
						url: optional(flags.url),
						device: optional(flags.device),
						fullPage: flags.full ? true : undefined,
						ref: optional(flags.ref),
						image,
						wait: optional(flags.wait),
						timeout: optional(flags.timeout),
						canvas: optional(flags.canvas),
						background: optional(flags.background),
						backgroundImage,
						backgroundBlur: optional(flags.backgroundBlur),
						noise: optional(flags.noise),
						frame: optional(flags.frame),
						theme: optional(flags.theme),
						title: optional(flags.title),
						border: optional(flags.border),
						radius: optional(flags.radius),
						shadow: optional(flags.shadow),
						shadowStrength: optional(flags.shadowStrength),
						padding: optional(flags.padding),
						fit: optional(flags.fit),
						zoom: optional(flags.zoom),
						position: optional(flags.position),
						offsetX: optional(flags.offsetX),
						offsetY: optional(flags.offsetY),
						tilt: optional(flags.tilt),
						rotate: optional(flags.rotate),
						overlay: optional(flags.overlay),
						overlayMode: optional(flags.overlayMode),
						overlayStrength: optional(flags.overlayStrength),
						lens: optional(flags.lens),
						focus: optional(flags.focus),
						lensStrength: optional(flags.lensStrength),
						scale: optional(flags.scale),
						format,
						quality: optional(flags.quality),
					}),
				)
				const path = resolve(
					Option.getOrElse(flags.output, () =>
						join(tmpdir(), `bark-shot-${Date.now()}.${extensionOf(shot.format)}`),
					),
				)
				yield* fs.writeFile(path, shot.image)
				const saved = {
					path,
					width: shot.width,
					height: shot.height,
					format: shot.format,
					bytes: shot.image.length,
					cut: shot.cut,
				}
				yield* print(saved, () => `${path}  ${savedLine(saved)}`)
			}),
	).pipe(
		Command.withDescription(
			"A screenshot made to be shared: in a frame, on a background, shadowed, sized for where it is posted",
		),
	),
}
