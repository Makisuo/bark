import { ControlRpcs, MAX_MESSAGE_CHARS } from "@bark/control"
import { discoveryFile, DiscoveryJson } from "@bark/control/paths"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Effect, FileSystem, Layer, Schedule, Schema } from "effect"
import { RpcClient, RpcSerialization } from "effect/rpc"
import type { Browser } from "../browser.ts"
import type { HostDesktop } from "../engine/portable/desktop.ts"
import type { memoryEngine } from "../engine/portable/memory.ts"
import { withBrowser } from "../engine/portable/test-browser.ts"
import { savedAgent } from "../saved.ts"
import { serveControl } from "./Control.ts"

const client = (profile: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const { socket } = yield* fs.readFileString(discoveryFile(profile)).pipe(
			Effect.flatMap(Schema.decodeEffect(DiscoveryJson)),
			// It is written once the socket listens.
			Effect.retry({ times: 200, schedule: Schedule.spaced("10 millis") }),
		)
		const context = yield* Layer.build(
			RpcClient.layerProtocolSocket().pipe(
				Layer.provide(NodeSocket.layerNet({ path: socket })),
				Layer.provide(RpcSerialization.layerNdjsonWith({ maxBufferSize: MAX_MESSAGE_CHARS })),
			),
		)
		return yield* RpcClient.make(ControlRpcs, { flatten: true }).pipe(Effect.provide(context))
	})
export type Client = Effect.Success<ReturnType<typeof client>>

/** An agent connected to a browser over its real socket, whose dialogs are answered with `answer`. */
export const withAgent = <E>(
	steps: (
		agent: Client,
		browser: Browser["Service"],
		asked: ReadonlyArray<string>,
		/** Chromium's pages, for a step that moves one as the web would. */
		chromium: ReturnType<typeof memoryEngine>,
	) => Effect.Effect<void, E>,
	{ answer = 0, ...desktop }: HostDesktop & { answer?: number } = {},
) => {
	const asked: Array<string> = []
	return withBrowser(
		(browser, _memory, _engine, root, _desktop, chromium) =>
			Effect.gen(function* () {
				yield* serveControl
				yield* steps(yield* client(root), browser, asked, chromium)
			}).pipe(Effect.scoped),
		{
			// An engine an agent can drive, or agent control has nothing to offer and stays off.
			engines: ["Chromium", "WebKit"],
			files: { [savedAgent.name]: savedAgent.write({ enabled: true }) },
			desktop: {
				ask: (_window, { message }) => {
					asked.push(message)
					return Effect.succeed(answer)
				},
				...desktop,
			},
		},
	)
}
