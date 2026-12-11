/** A typed reference to Bark's shared runtime. Bundles only carry the author's component. */
export type { WidgetData } from "./kit.ts"
declare const Bark: typeof import("./runtime.ts").api

export const {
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
