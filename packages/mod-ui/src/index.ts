/** A typed reference to Bark's shared runtime. Bundles only carry the author's component. */
export type { Host, MissingView, Route, Snapshot, StateError, Surface } from "./Mod.ts"
export type { WidgetData } from "./kit.ts"
declare const Bark: typeof import("./runtime.ts").api

export const {
	Mod,
	Context,
	Option,
	Result,
	BrowserHost,
	Command,
	Component,
	Effect,
	Html,
	HtmlCommand,
	HtmlSubscription,
	Layer,
	Mount,
	Schema,
	Stream,
	Subscription,
	UiSchema,
	View,
	kit,
	defineMod,
	share,
	surface,
	command,
	root,
	data,
	render,
	watchData,
} = Bark
