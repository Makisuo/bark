/**
 * The live folders (`live-folders.ts`): each profile's, saved in its directory, and their items, read
 * again from GitHub for every profile's at once.
 */
import {
	isItemTab,
	type LiveFolder,
	LiveFolderId,
	liveFolderName,
	type LiveFolderSource,
	type TabId,
	type TabZone,
} from "@bark/protocol"
import { Effect, Match, Semaphore } from "effect"
import { randomUUID } from "node:crypto"
import { liveFoldersFile, type OpenTab, type Profile, urlOf } from "./browser-model.ts"
import { Desktop, MenuItem } from "@bark/engine/desktop"
import type { HostWindow } from "@bark/engine"
import { GitHub } from "./github.ts"
import { LIVE_FOLDER_STALE_MS } from "./live-folders.ts"
import { savedLiveFolders } from "./saved.ts"

/** Where the GitHub CLI says how to sign in, for a Pull Requests folder with no sign-in to read with. */
const GH_LOGIN_HELP = "https://cli.github.com/manual/gh_auth_login"

export interface LiveFolderSyncOptions {
	/** The window the sign-in help is asked over. */
	readonly window: HostWindow
	/** Every profile, each with its live folders. */
	readonly profiles: ReadonlyArray<Profile>
	/** Every profile's tabs. */
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	/** The profile on screen. */
	readonly currentProfile: () => Profile
	/** Writes a profile's file in the background. */
	readonly write: (file: string, text: string) => void
	readonly publish: () => void
	readonly select: (id: TabId) => void
	readonly openTab: (owner: Profile, url: string, activate: boolean, zone: TabZone) => OpenTab
	readonly showMenu: (label: string, items: ReadonlyArray<MenuItem>, x: number, y: number) => void
	/** Whether the window is closing or gone. */
	readonly tearingDown: () => boolean
}

export const makeLiveFolderSync = Effect.fnUntraced(function* ({
	window,
	profiles,
	tabs,
	currentProfile,
	write,
	publish,
	select,
	openTab,
	showMenu,
	tearingDown,
}: LiveFolderSyncOptions) {
	const github = yield* GitHub
	const desktop = yield* Desktop
	const runFork = Effect.runForkWith(yield* Effect.context<never>())

	/** The profile a live folder is in, and the folder. */
	const liveFolderOf = (id: LiveFolderId) => {
		for (const owner of profiles) {
			const folder = owner.liveFolders.find((each) => each.id === id)
			if (folder !== undefined) return { owner, folder }
		}
		return undefined
	}

	const saveLiveFolders = (owner: Profile) => {
		if (!owner.private) write(liveFoldersFile(owner), savedLiveFolders.write(owner.liveFolders))
	}

	/** Changes the folder; a change to what is saved of it (its name, whether it is collapsed) is saved. */
	const changeLiveFolder = (
		id: LiveFolderId,
		change: (folder: Omit<LiveFolder, "profile">) => Omit<LiveFolder, "profile">,
	) => {
		const found = liveFolderOf(id)
		if (found === undefined) return
		found.owner.liveFolders = found.owner.liveFolders.map((each) =>
			each.id === id ? change(each) : each,
		)
		saveLiveFolders(found.owner)
		publish()
	}

	/** One read at a time: one asked for while another runs is dropped, as that one brings the news. */
	const liveFolderReads = yield* Semaphore.make(1)
	/** When the folders were last read, so coming back to the window reads them only when stale. */
	let liveFoldersReadAt = 0

	const settleLiveFolders = (
		change: (folder: Omit<LiveFolder, "profile">) => Omit<LiveFolder, "profile">,
	) => {
		liveFoldersReadAt = performance.now()
		for (const owner of profiles) {
			owner.liveFolders = owner.liveFolders.map((each) =>
				each.source === "GitHubPullRequests" ? change(each) : each,
			)
		}
		publish()
	}

	/** Reads every Pull Requests folder's items again: one read serves every profile's. Never fails. */
	const readLiveFolders = github.pullRequests.pipe(
		Effect.match({
			onSuccess: (items) =>
				settleLiveFolders((folder) => ({
					...folder,
					status: "Ready",
					error: null,
					items,
				})),
			onFailure: (error) =>
				Match.valueTags(error, {
					GitHubSignedOut: () =>
						settleLiveFolders((folder) => ({
							...folder,
							status: "SignedOut",
							error: null,
							items: [],
						})),
					// The last items stay: a dropped connection is no reason to empty the folder.
					GitHubUnavailable: ({ message }) =>
						settleLiveFolders((folder) => ({
							...folder,
							status: "Failed",
							error: message,
						})),
				}),
		}),
		Semaphore.withPermitsIfAvailable(liveFolderReads, 1),
		Effect.asVoid,
		Effect.withSpan("Browser.fetchLiveFolders"),
	)

	/**
	 * Reads the folders, if there are any. Without one there is no span either: this runs every few minutes, and
	 * a span wakes the telemetry exporter to post it.
	 */
	const fetchLiveFolders = Effect.suspend(() =>
		profiles.some((each) => each.liveFolders.length > 0) ? readLiveFolders : Effect.void,
	)

	/** Reads the folders now, from a menu, a click or the window coming back. */
	const refreshLiveFolders = () => {
		runFork(fetchLiveFolders)
	}

	const addLiveFolder = (owner: Profile, source: LiveFolderSource) => {
		owner.liveFolders = [
			...owner.liveFolders,
			{
				id: LiveFolderId.make(randomUUID()),
				source,
				name: liveFolderName(source),
				collapsed: false,
				status: "Loading",
				error: null,
				items: [],
			},
		]
		saveLiveFolders(owner)
		publish()
		refreshLiveFolders()
	}

	const removeLiveFolder = (id: LiveFolderId) => {
		const found = liveFolderOf(id)
		if (found === undefined) return
		found.owner.liveFolders = found.owner.liveFolders.filter((each) => each.id !== id)
		saveLiveFolders(found.owner)
		publish()
	}

	/** Selects the folder's profile's tab already on the item, or opens one on it. */
	const openLiveFolderItem = (id: LiveFolderId, url: string) => {
		const found = liveFolderOf(id)
		if (found === undefined) return
		const existing = found.owner.order.find(({ id: tab }) => {
			const open = tabs.get(tab)
			return open !== undefined && isItemTab(url, urlOf(open))
		})
		if (existing !== undefined) select(existing.id)
		else openTab(found.owner, url, true, "Today")
	}

	/**
	 * The folder's key: looks for a GitHub sign-in again and reads the folders with it. With none, says
	 * how to sign in with the GitHub CLI.
	 */
	const connectLiveFolders = Effect.gen(function* () {
		if (yield* github.lookAgain) return yield* fetchLiveFolders
		const response = yield* desktop.ask(window, {
			kind: "Info",
			message: "Sign in to GitHub",
			detail: "Bark reads your pull requests with the GitHub CLI's sign-in. Run “gh auth login” in Terminal (or set GITHUB_TOKEN), then click the key again.",
			buttons: ["OK", "How to Sign In"],
			defaultButton: 0,
			cancelButton: 0,
		})
		if (response === 1 && !tearingDown()) openTab(currentProfile(), GH_LOGIN_HELP, true, "Today")
	}).pipe(Effect.withSpan("Browser.connectLiveFolders"))

	const liveFolderMenu = (id: LiveFolderId, x: number, y: number) => {
		const found = liveFolderOf(id)
		if (found === undefined) return
		showMenu(
			"Live Folder",
			[
				MenuItem.Header({ label: found.folder.name }),
				MenuItem.Separator(),
				MenuItem.Action({ label: "Refresh", run: refreshLiveFolders }),
				MenuItem.Action({
					label: "Open Pull Requests on GitHub",
					run: () => void openTab(found.owner, "https://github.com/pulls", true, "Today"),
				}),
				MenuItem.Separator(),
				MenuItem.Action({ label: "Remove Folder", run: () => removeLiveFolder(id) }),
			],
			x,
			y,
		)
	}

	/** Reads the folders again when they were last read long enough ago: coming back to the window. */
	const refreshLiveFoldersIfStale = () => {
		if (performance.now() - liveFoldersReadAt > LIVE_FOLDER_STALE_MS) refreshLiveFolders()
	}

	return {
		changeLiveFolder,
		fetchLiveFolders,
		refreshLiveFoldersIfStale,
		addLiveFolder,
		openLiveFolderItem,
		connectLiveFolders,
		liveFolderMenu,
	}
})
