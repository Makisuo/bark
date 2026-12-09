#!/usr/bin/env bun
/**
 * `bun run bench:shots`: how fast Bark pictures one page on several devices (`screenshot_devices`), and
 * what the pictures weigh. Starts this workspace's build hidden in a fresh profile, asks over the agent
 * control socket as an agent would, and times each configuration from request to the last byte back.
 *
 *     bun run bench:shots                              the local responsive page
 *     bun run bench:shots --url https://example.com    a real page (the network counts too)
 *     bun run bench:shots --runs 10 --out shots/       more runs; the last run's pictures saved
 */
import { ControlRpcs, type DeviceShot } from "@bark/control"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Console, Effect, FileSystem, Layer, Option, Schedule } from "effect"
import { Command, Flag } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { Rpc } from "effect/rpc"
import { createRequire } from "node:module"
import { join } from "node:path"
import { discover, makeClient, protocolLayer } from "../../cli/src/client.ts"
import { savedIntro } from "../../shell/src/saved.ts"
import { BenchError, SHELL_DIR } from "./bark.ts"
import { ShotsSite } from "./shots-site.ts"
import { percentile } from "./stats.ts"

type ShotsRequest = Rpc.PayloadConstructor<Rpc.ExtractTag<ControlRpcs, "screenshot_devices">>

interface Config {
	readonly name: string
	readonly description: string
	readonly request: Omit<ShotsRequest, "url">
}

const FOUR = ["mobile", "tablet", "laptop", "desktop"]
const ALL = [
	"mobile",
	"mobile-small",
	"mobile-landscape",
	"tablet",
	"tablet-landscape",
	"laptop",
	"desktop",
	"desktop-wide",
]

/** From the fastest a picture can be to the best it can look. */
const CONFIGS: ReadonlyArray<Config> = [
	{
		name: "fast",
		description: "4 devices, viewport, JPEG 80 at 1×, no settle",
		request: { devices: FOUR, format: "jpeg", quality: 80, scale: 1, wait: 0 },
	},
	{
		name: "default",
		description: "4 devices, viewport, JPEG 80 at 1×, 300 ms settle (the request's defaults)",
		request: { devices: FOUR },
	},
	{
		name: "retina-jpeg",
		description: "4 devices, viewport, JPEG 92 at each device's pixel ratio",
		request: { devices: FOUR, format: "jpeg", quality: 92, scale: 0, wait: 0 },
	},
	{
		name: "retina-webp",
		description: "4 devices, viewport, WebP 90 at each device's pixel ratio",
		request: { devices: FOUR, format: "webp", quality: 90, scale: 0, wait: 0 },
	},
	{
		name: "retina-png",
		description: "4 devices, viewport, lossless PNG at each device's pixel ratio",
		request: { devices: FOUR, format: "png", scale: 0, wait: 0 },
	},
	{
		name: "full-fast",
		description: "4 devices, full page, JPEG 80 at 1×",
		request: { devices: FOUR, fullPage: true, format: "jpeg", quality: 80, scale: 1, wait: 0 },
	},
	{
		name: "full-retina",
		description: "4 devices, full page, JPEG 92 at each device's pixel ratio",
		request: { devices: FOUR, fullPage: true, format: "jpeg", quality: 92, scale: 0, wait: 0 },
	},
	{
		name: "all-8-fast",
		description: "all 8 presets, viewport, JPEG 80 at 1×",
		request: { devices: ALL, format: "jpeg", quality: 80, scale: 1, wait: 0 },
	},
	{
		name: "all-8-retina",
		description: "all 8 presets, viewport, JPEG 92 at each device's pixel ratio",
		request: { devices: ALL, format: "jpeg", quality: 92, scale: 0, wait: 0 },
	},
]

/** Starts the workspace's Bark hidden, in a fresh profile, with agent control on, for the scope. */
const launchHidden = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bark-shots-" })
	yield* fs.writeFileString(join(dir, savedIntro.name), savedIntro.write({ played: true }))
	// BOUNDARY: `electron`'s main export is the path to its binary.
	const electron = String(createRequire(join(SHELL_DIR, "package.json"))("electron"))
	yield* spawner.spawn(
		ChildProcess.make(electron, [SHELL_DIR], {
			env: { BARK_PROFILE_DIR: dir, BARK_CONTROL: "1", BARK_WINDOW: "hidden" },
			extendEnv: true,
			stdout: "ignore",
			stderr: "ignore",
		}),
	)
	return yield* discover(dir).pipe(
		Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 300 }),
		Effect.mapError(() => new BenchError({ message: "Bark did not open its control socket" })),
	)
})

const fmtMs = (ms: number) => `${Math.round(ms)}`.padStart(6)
const fmtKb = (bytes: number) => `${(bytes / 1024).toFixed(0)} KB`.padStart(9)

const shots = Command.make(
	"bench-shots",
	{
		url: Flag.String("url").pipe(
			Flag.withDescription("Picture this page instead of the local one"),
			Flag.optional,
		),
		runs: Flag.Int("runs").pipe(
			Flag.withDescription("Timed runs per configuration"),
			Flag.withDefault(5),
		),
		out: Flag.String("out").pipe(
			Flag.withDescription("Save each configuration's last pictures to this directory"),
			Flag.optional,
		),
		only: Flag.String("only").pipe(
			Flag.withDescription("Comma-separated configurations to run"),
			Flag.optional,
		),
	},
	({ url, runs, out, only }) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const site = yield* ShotsSite
			const target = Option.getOrElse(url, () => site.url)
			const wanted = Option.map(only, (list) => list.split(","))
			const chosen = CONFIGS.filter((config) =>
				Option.match(wanted, { onNone: () => true, onSome: (names) => names.includes(config.name) }),
			)
			yield* Console.log(`Starting Bark (hidden)… picturing ${target}`)
			const socket = yield* launchHidden
			// The socket's layer is built into the run's scope: provided to `makeClient` alone, it would
			// close the connection as soon as the client was made.
			const protocol = yield* Layer.build(protocolLayer(socket))
			const client = yield* makeClient.pipe(Effect.provide(protocol))

			const take = (config: Config) =>
				Effect.gen(function* () {
					const started = performance.now()
					const result = yield* client("screenshot_devices", { ...config.request, url: target })
					return { ms: performance.now() - started, shots: result }
				})

			// The first pictures pay for starting renderer processes and filling caches: not counted.
			yield* take(CONFIGS[0] ?? { name: "", description: "", request: {} })

			yield* Console.log(
				`\n${"config".padEnd(14)}${"p50 ms".padStart(8)}${"p95 ms".padStart(8)}${"min ms".padStart(8)}  slowest device       pixels      bytes  description`,
			)
			for (const config of chosen) {
				yield* take(config)
				const times: Array<number> = []
				let last: ReadonlyArray<DeviceShot> = []
				for (let run = 0; run < runs; run++) {
					const { ms, shots: taken } = yield* take(config)
					times.push(ms)
					last = taken
				}
				const sorted = [...times].sort((a, b) => a - b)
				const slowest = last.reduce<DeviceShot | undefined>(
					(worst, shot) => (worst === undefined || shot.ms > worst.ms ? shot : worst),
					undefined,
				)
				const megapixels = last.reduce((sum, shot) => sum + shot.width * shot.height, 0) / 1e6
				const bytes = last.reduce((sum, shot) => sum + shot.image.byteLength, 0)
				yield* Console.log(
					`${config.name.padEnd(14)}  ${fmtMs(percentile(sorted, 0.5))}  ${fmtMs(percentile(sorted, 0.95))}  ${fmtMs(sorted[0] ?? 0)}  ${`${slowest?.device ?? "-"} ${slowest?.ms ?? 0}ms`.padEnd(18)} ${`${megapixels.toFixed(1)} MP`.padStart(9)}${fmtKb(bytes)}  ${config.description}`,
				)
				if (Option.isSome(out)) {
					const dir = join(out.value, config.name)
					yield* fs.makeDirectory(dir, { recursive: true })
					for (const shot of last)
						yield* fs.writeFile(
							join(
								dir,
								`${shot.device}-${shot.width}x${shot.height}.${shot.format === "jpeg" ? "jpg" : shot.format}`,
							),
							shot.image,
						)
				}
			}
			if (Option.isSome(out)) yield* Console.log(`\nPictures saved to ${out.value}`)
		}).pipe(Effect.scoped),
).pipe(Command.withDescription("Benchmark Bark's responsive screenshots (screenshot_devices)"))

Command.run(shots, { version: "0.0.0" }).pipe(
	Effect.provide(ShotsSite.layer.pipe(Layer.provideMerge(NodeServices.layer))),
	NodeRuntime.runMain,
)
