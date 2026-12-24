/**
 * Live folders, as in Arc: a folder among the Pinned tabs that fills itself from a service and keeps
 * itself up to date. The one there is is GitHub's pull requests: the open ones you wrote and the ones
 * waiting on your review.
 */
import { Match, Schema } from "effect"
import { ProfileId } from "./profile.ts"

export const LiveFolderId = Schema.String.pipe(Schema.brand("LiveFolderId"))
export type LiveFolderId = typeof LiveFolderId.Type

/** Where a live folder's items come from. */
export const LiveFolderSource = Schema.Literals(["GitHubPullRequests"])
export type LiveFolderSource = typeof LiveFolderSource.Type

/**
 * How far its items are: `SignedOut` until there is a GitHub sign-in to read them with (the folder shows
 * a key), `Loading` before the first read, `Ready` once read, `Failed` when the last read went wrong.
 */
export const LiveFolderStatus = Schema.Literals(["SignedOut", "Loading", "Ready", "Failed"])
export type LiveFolderStatus = typeof LiveFolderStatus.Type

/** Why a pull request is in the folder: you wrote it, or your review is asked for. */
export const PullRequestRole = Schema.Literals(["Author", "Reviewer"])
export type PullRequestRole = typeof PullRequestRole.Type

export const LiveFolderItem = Schema.Struct({
	url: Schema.String,
	title: Schema.String,
	/** `owner/repo`. */
	repository: Schema.String,
	number: Schema.Int,
	role: PullRequestRole,
	draft: Schema.Boolean,
	/** One of your own whose checks fail on its last commit. */
	failing: Schema.Boolean,
})
export type LiveFolderItem = typeof LiveFolderItem.Type

export const LiveFolder = Schema.Struct({
	id: LiveFolderId,
	/** The profile whose sidebar it is in. */
	profile: ProfileId,
	source: LiveFolderSource,
	name: Schema.String,
	collapsed: Schema.Boolean,
	status: LiveFolderStatus,
	/** What went wrong with the last read, while `status` is `Failed`. */
	error: Schema.NullOr(Schema.String),
	/** Review requests first, then your own, each most recently updated first. */
	items: Schema.Array(LiveFolderItem),
})
export type LiveFolder = typeof LiveFolder.Type

/** What a new folder from `source` is called. */
export const liveFolderName = (source: LiveFolderSource): string =>
	Match.value(source).pipe(
		Match.when("GitHubPullRequests", () => "Pull Requests"),
		Match.exhaustive,
	)

/** A URL without its fragment, query or trailing slash, for telling whether two are the same page. */
const pageOf = (url: string) => url.replace(/[#?].*$/, "").replace(/\/+$/, "")

/**
 * Whether a tab at `tabUrl` is the item at `itemUrl`: the same page, or one under it, as a pull request's
 * Files and Commits are under the pull request.
 */
export const isItemTab = (itemUrl: string, tabUrl: string) => {
	const item = pageOf(itemUrl)
	const tab = pageOf(tabUrl)
	return tab === item || tab.startsWith(`${item}/`)
}
