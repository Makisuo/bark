/**
 * Bark's own ad and tracker blocking (`docs/content-blocking.md`), as Settings ▸ Privacy and the site
 * controls show it: whether it is on, the lists it reads, and what it did on the active tab's site.
 */
import { Schema } from "effect"

/** One of the optional lists Bark downloads (`BLOCKING_SUBSCRIPTIONS` in the shell), and how it is. */
export const BlockingSubscription = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	enabled: Schema.Boolean,
	/** How many of its rules Bark applies, once it is downloaded; `null` before. */
	rules: Schema.NullOr(Schema.Int),
	/** When its copy was downloaded, in ms since the epoch; `null` for none yet. */
	updatedAt: Schema.NullOr(Schema.Finite),
	/** The last download failed; the copy before it, if any, is still in use. */
	failed: Schema.Boolean,
})
export type BlockingSubscription = typeof BlockingSubscription.Type

export const ContentBlocking = Schema.Struct({
	/** Settings ▸ Privacy ▸ Block ads and trackers. */
	enabled: Schema.Boolean,
	/** How many rules are in use, from every list that is on, each counted once. */
	rules: Schema.Int,
	subscriptions: Schema.Array(BlockingSubscription),
	/** The lists that are on are being downloaded. */
	updating: Schema.Boolean,
})
export type ContentBlocking = typeof ContentBlocking.Type

/** What the site controls show of blocking on the active tab's site, while blocking is on. */
export const SiteBlocking = Schema.Struct({
	/** The site the toggle pauses or resumes: the page's host. */
	host: Schema.String,
	/** Whether blocking runs on the site: not paused there. */
	on: Schema.Boolean,
	/** How many requests the page's engine blocked since it last loaded. */
	blocked: Schema.Int,
	/** Whether the page's engine counts what it blocks (Chromium does; WebKit's content blockers do not say). */
	counted: Schema.Boolean,
})
export type SiteBlocking = typeof SiteBlocking.Type
