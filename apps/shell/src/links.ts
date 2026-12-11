import { Context, Effect, Layer } from "effect"
/** The links from outside, kept until the browser takes them, then handed to it as they come. */
export interface LinkInbox {
	/** Gives every link that came so far to `handle`, and each one after it. */
	readonly take: (handle: (url: string) => void) => void
}

/** The links from outside, for the browser. */
export class IncomingLinks extends Context.Service<IncomingLinks, LinkInbox>()("bark/IncomingLinks") {
	static readonly layer = (inbox: LinkInbox) => Layer.effect(this, Effect.succeed(inbox))
}
