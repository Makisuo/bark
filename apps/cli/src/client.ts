/**
 * The connection to a running Bark: find its socket from the profile's `control.json`, and speak
 * `ControlRpcs` over it.
 */
import { ControlError, ControlRpcs, MAX_MESSAGE_CHARS, PROTOCOL_VERSION } from "@bark/control"
import { defaultProfileDir, DiscoveryJson, discoveryFile } from "@bark/control/paths"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Effect, FileSystem, Layer, Option, Schema } from "effect"
import { type Rpc, RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc"

export type BarkClient = RpcClient.RpcClient.Flat<ControlRpcs, RpcClientError.RpcClientError>

/** The profile the CLI talks to: `--profile`, else `BARK_PROFILE_DIR`, else Bark's own. */
export const resolveProfile = (flag: Option.Option<string>): string =>
	Option.getOrElse(flag, () => process.env.BARK_PROFILE_DIR ?? defaultProfileDir())

/** What to do when no Bark answers: agent control is off until it is turned on, so that comes first. */
export const TURN_ON_HINT = "Turn on agent control in Bark's Settings ▸ Agents"

const notRunning = (profile: string) =>
	new ControlError({
		reason: "NotAvailable",
		message: `Bark is not running with agent control on in ${profile}. ${TURN_ON_HINT}, or start Bark with \`bark launch\`.`,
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
		// A Bark that crashed, or turned agent control off as it quit, can leave `control.json` behind.
		if (
			process.platform !== "win32" &&
			!(yield* fs.exists(discovery.socket).pipe(Effect.orElseSucceed(() => false)))
		)
			return yield* notRunning(profile)
		return discovery.socket
	})

/** The RPC protocol over the socket at `path`. */
export const protocolLayer = (path: string) =>
	RpcClient.layerProtocolSocket().pipe(
		Layer.provide(NodeSocket.layerNet({ path })),
		Layer.provide(RpcSerialization.layerNdjsonWith({ maxBufferSize: MAX_MESSAGE_CHARS })),
	)

/**
 * The payload without its keys whose value is `undefined`. A request's optional fields are optional keys,
 * which encode only when absent, while callers pass `undefined` for a flag that was not given.
 */
export const withoutUndefined = <Payload extends object>(payload: Payload): Payload =>
	// SAFETY: every key dropped is optional, as only optional keys may hold `undefined`, so what is left
	// still has `Payload`'s shape.
	Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined)) as Payload

/** Any request's payload, as a caller builds it. */
export type RequestPayload = Rpc.PayloadConstructor<ControlRpcs>

/** `client` with every request's payload passed through `withoutUndefined` first. */
const lenient =
	(client: BarkClient): BarkClient =>
	(tag, payload, options) =>
		client(tag, withoutUndefined(payload), options)

/**
 * A client of the group over the current protocol, which drops undefined payload keys. It is one function
 * that takes a request's tag and payload, `client("tab_open", { url })`, so a request named at runtime
 * needs no lookup.
 */
export const makeClient = RpcClient.make(ControlRpcs, { flatten: true }).pipe(Effect.map(lenient))

/** Connects to the Bark running in `profile` for the length of `use`. */
export const withBark = <A, E, R>(profile: string, use: (client: BarkClient) => Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const socket = yield* discover(profile)
		return yield* Effect.scoped(
			makeClient.pipe(Effect.flatMap(use), Effect.provide(protocolLayer(socket))),
		)
	})
