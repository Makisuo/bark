/**
 * The connection to a running Bark: find its socket from the profile's `control.json`, and speak
 * `ControlRpcs` over it.
 */
import { ControlError, ControlRpcs, PROTOCOL_VERSION } from "@bark/control"
import { defaultProfileDir, DiscoveryJson, discoveryFile } from "@bark/control/paths"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Effect, FileSystem, Layer, Option, Schema } from "effect"
import { RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc"

export type BarkClient = RpcClient.FromGroup<typeof ControlRpcs, RpcClientError.RpcClientError>

/** The profile the CLI talks to: `--profile`, else `BARK_PROFILE_DIR`, else Bark's own. */
export const resolveProfile = (flag: Option.Option<string>): string =>
	Option.getOrElse(flag, () => process.env.BARK_PROFILE_DIR ?? defaultProfileDir())

const notRunning = (profile: string) =>
	new ControlError({
		reason: "NotAvailable",
		message: `Bark is not running with agent control in ${profile}. Start Bark (agent control is on unless turned off in its menu), or run \`bark launch\`.`,
	})

/** Where the running Bark listens, from `control.json`. */
export const discover = (profile: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const text = yield* fs
			.readFileString(discoveryFile(profile))
			.pipe(Effect.mapError(() => notRunning(profile)))
		const discovery = yield* Schema.decodeUnknownEffect(DiscoveryJson)(text).pipe(
			Effect.mapError(() => notRunning(profile)),
		)
		if (discovery.protocolVersion !== PROTOCOL_VERSION)
			return yield* new ControlError({
				reason: "NotAvailable",
				message: `This bark speaks control protocol ${PROTOCOL_VERSION}, the running Bark ${discovery.protocolVersion}: update one of them`,
			})
		return discovery.socket
	})

/** The RPC protocol over the socket at `path`. */
export const protocolLayer = (path: string) =>
	RpcClient.layerProtocolSocket().pipe(
		Layer.provide(NodeSocket.layerNet({ path })),
		Layer.provide(RpcSerialization.layerNdjson),
	)

/** Connects to the Bark running in `profile` for the length of `use`. */
export const withBark = <A, E, R>(profile: string, use: (client: BarkClient) => Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const socket = yield* discover(profile)
		return yield* Effect.scoped(
			RpcClient.make(ControlRpcs).pipe(Effect.flatMap(use), Effect.provide(protocolLayer(socket))),
		)
	})
