import { MOD_STATE_LIMIT } from "@bark/protocol/mod-state"
import { Command, Component, Subscription } from "@effect/ui"
import { Context, Effect, Layer, Match, Schema, Stream, SubscriptionRef } from "effect"
import type { WidgetData } from "./kit.ts"

const Surface = Schema.Literals(["sidebar", "toolbar", "littleArc", "newTab", "command", "window"])
export type Surface = typeof Surface.Type
export const Route = Schema.Struct({ surface: Surface, command: Schema.String })
export type Route = typeof Route.Type
export type Snapshot = Omit<WidgetData, "shared"> & { readonly shared: string | null }

/** The public callback API reads the same snapshot as Mod.updates. */
export function widgetData(ref: SubscriptionRef.SubscriptionRef<Snapshot>) {
	const read = (snapshot: Snapshot): WidgetData => ({
		...snapshot,
		shared: snapshot.shared === null ? null : JSON.parse(snapshot.shared),
	})
	return {
		data: () => read(SubscriptionRef.getUnsafe(ref)),
		watchData: <Msg>(message: (data: WidgetData) => Msg) =>
			Subscription.make(
				"Bark.widgetData",
				SubscriptionRef.changes(ref).pipe(Stream.map((data) => message(read(data)))),
			),
	}
}

export class StateError extends Schema.TaggedError<StateError, { readonly brand: unique symbol }>()(
	"StateError",
	{
		reason: Schema.Literals(["Invalid", "TooLarge", "Unavailable"]),
	},
) {}

export class Host extends Context.Service<
	Host,
	{
		readonly route: Route
		readonly snapshot: Effect.Effect<Snapshot>
		readonly updates: Stream.Stream<Snapshot>
		readonly publish: (json: string) => Effect.Effect<void, StateError>
	}
>()("bark/mod-ui/Host") {}

export const hostLayer = (
	route: Route,
	ref: SubscriptionRef.SubscriptionRef<Snapshot>,
	publish: Host["Service"]["publish"],
) =>
	Layer.succeed(Host, {
		route,
		snapshot: SubscriptionRef.get(ref),
		updates: SubscriptionRef.changes(ref),
		publish,
	})

export const route = Host.useSync((host) => host.route)
export const snapshot = Host.use((host) => host.snapshot)
export const updates = Stream.unwrap(Host.useSync((host) => host.updates))

/** One shared slot per mod. Use a struct when several fields must travel together. */
export const state = <A, I>(schema: Schema.Codec<A, I>, initial: NoInfer<A>) => {
	const json = Schema.fromJsonString(Schema.toCodecJson(schema))
	const decode = Schema.decodeEffect(json)
	const encode = Schema.encodeEffect(json)
	const read = (shared: string | null) =>
		shared === null ? Effect.succeed(initial) : decode(shared).pipe(Effect.orElseSucceed(() => initial))
	const get = snapshot.pipe(Effect.flatMap(({ shared }) => read(shared)))
	const changes = updates.pipe(
		Stream.map((data) => data.shared),
		Stream.changes,
		Stream.mapEffect(read),
	)
	const save = (host: Host["Service"], value: A) =>
		encode(value).pipe(
			Effect.mapError(() => new StateError({ reason: "Invalid" })),
			Effect.flatMap((text) =>
				text.length > MOD_STATE_LIMIT
					? Effect.fail(new StateError({ reason: "TooLarge" }))
					: host.publish(text),
			),
		)
	class Save extends Command.Service<Save>()("Bark.state", {
		args: { value: schema },
		success: Schema.Void,
		error: StateError,
	}) {
		static readonly layer = this.toLayer(
			Host.useSync(
				(host) =>
					({ value }) =>
						save(host, value),
			),
		)
	}
	return {
		get,
		changes,
		set: (value: A) => Host.use((host) => save(host, value)),
		layer: Save.layer,
		subscribe: <Msg>(message: (value: A) => Msg) =>
			Subscription.make("Bark.state", changes.pipe(Stream.map(message))),
		write: <Msg>(value: A, onFailure: (error: StateError) => Msg) =>
			Save.make({ value }).pipe(Command.match({ onSuccess: () => Component.noop, onFailure })),
	}
}

type Views<T> = Partial<Record<Exclude<Surface, "command" | "window">, T>> & {
	readonly commands?: Readonly<Record<string, T>>
	readonly windows?: Readonly<Record<string, T>>
}
export const select = <T>({ surface, command }: Route, views: Views<T>) => {
	const named = (entries: Readonly<Record<string, T>> | undefined) =>
		entries && Object.hasOwn(entries, command) ? entries[command] : undefined
	return Match.value(surface).pipe(
		Match.when("window", () => named(views.windows) ?? named(views.commands)),
		Match.when("command", () => named(views.commands)),
		Match.orElse((key) => views[key]),
	)
}

export class MissingView extends Schema.TaggedError<MissingView, { readonly brand: unique symbol }>()(
	"MissingView",
	Route.fields,
) {}

type ViewLayer = Layer.Layer<never, unknown, unknown>
type Entry<T> = T extends ViewLayer ? T : T extends Readonly<Record<string, ViewLayer>> ? T[keyof T] : never

// Infer each view first. Contextually typing inline mounts as ViewLayer widens their services to unknown.
type ValidRoutes<V> =
	V extends Views<ViewLayer> ? Record<Exclude<keyof V, keyof Views<ViewLayer>>, never> : never

/** Keep the requirements and errors of every view, including named commands and windows. */
export function routes<const V>(
	views: V & ValidRoutes<V>,
): Layer.Layer<never, MissingView | Layer.Error<Entry<V[keyof V]>>, Host | Layer.Services<Entry<V[keyof V]>>>
export function routes(views: Views<ViewLayer>) {
	return Layer.unwrap(
		Effect.flatMap(route, (current) => {
			const layer = select(current, views)
			return layer ? Effect.succeed(layer) : Effect.fail(new MissingView(current))
		}),
	)
}
