/**
 * The control server: `@bark/control`'s `ControlRpcs`, served on a Unix socket in the profile for the
 * `bark` CLI and its MCP server. It is on unless the user turns agent control off (an action, saved in
 * `agent.json`), and turning it off closes the socket.
 *
 * Agents may do anything the user can, in any tab. A few things still ask the user first, in a dialog
 * on the window: running JavaScript, uploading files, typing into password or card fields, clearing a
 * site's data and installing or removing extensions. Every request is logged to `agent-log.ndjson`, and
 * the sidebar shows while an agent is connected, with a Stop button.
 */
import {
	ACTIONS,
	actionAvailable,
	type BrowserState,
	resolveInput,
	type TabId,
	ShellCommand,
} from "@bark/protocol"
import { ControlError, ControlRpcs, PROTOCOL_VERSION } from "@bark/control"
import { DiscoveryJson, discoveryFile, socketPath, socketPid } from "@bark/control/paths"
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer"
import { Cause, Effect, FiberHandle, Layer, Option, Queue, Schema, Stream } from "effect"
import { RpcSerialization, RpcServer } from "effect/rpc"
import { SocketServer } from "effect/socket"
import { app, dialog } from "electron"
import {
	appendFile,
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { Browser } from "../browser.ts"
import { makePages } from "./pages.ts"
import { makePopups } from "./popups.ts"
import { readAgentSites, sensitiveHost } from "./sites.ts"

/** Whether a process is running: signal 0 only checks. */
const alive = (pid: number) => {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

/** BOUNDARY: the file is whatever is on disk; a missing one reads as `undefined`. */
const readTextOrUndefined = (file: string): string | undefined => {
	try {
		return readFileSync(file, "utf8")
	} catch {
		return undefined
	}
}

const encodeDiscovery = Schema.encodeSync(DiscoveryJson)
const decodeDiscovery = Schema.decodeUnknownOption(DiscoveryJson)

/**
 * Removes `control.json` only while it names this process: a Bark still shutting down must not remove
 * the file of the one that replaced it.
 */
const removeOwnDiscovery = (file: string) => {
	let text: string | undefined
	try {
		text = readFileSync(file, "utf8")
	} catch {
		return
	}
	const discovery = decodeDiscovery(text)
	if (Option.isSome(discovery) && discovery.value.pid === process.pid) rmSync(file, { force: true })
}
/** How long a question to the user waits before it counts as a no. */
const ASK_TIMEOUT_MS = 60_000
const DEFAULT_TIMEOUT_MS = 10_000

/** How long a tab stays driven after an agent last acted on it. */
const DRIVEN_IDLE_MS = 10 * 60_000

/** What asks the user first. "Allow Until Stopped" covers the rest of it until Stop or agent control is off. */
type Sensitive =
	| "eval"
	| "upload"
	| "sensitive-field"
	| "clear-data"
	| "extensions"
	| "download"
	| `site:${string}`

/** Requests about a tab that do nothing on its page, so a sensitive site need not be asked about. */
const OUTSIDE_THE_PAGE: ReadonlySet<string> = new Set(["tab_select", "tab_close", "tab_move"])

const fail = (reason: ControlError["reason"], message: string) => new ControlError({ reason, message })

/** Serves agent control for as long as the browser runs, while it is turned on. */
export const serveControl = Effect.gen(function* () {
	const browser = yield* Browser
	const popups = makePopups(browser)
	/** A tab's page, or an extension popup's: page requests take either id as their `tab`. */
	const contentsOf = (id: TabId) => browser.contentsOf(id) ?? popups.contentsOf(id)
	const pages = makePages(contentsOf)
	const profile = app.getPath("userData")
	const socket = socketPath(profile, process.pid)
	const logFile = join(profile, "agent-log.ndjson")
	const sitesFile = join(profile, "agent-sites.json")

	/**
	 * The connected agents, by the RPC server's client id, and the tabs agents act on with when they last
	 * did. A CLI connects once per command, so a tab stays driven across connections, until it has been
	 * left alone for `DRIVEN_IDLE_MS` or the user presses Stop.
	 */
	const clients = new Set<number>()
	const driven = new Map<TabId, number>()
	let allowed = new Set<Sensitive>()

	const publishAgents = () => browser.setAgent({ clients: clients.size, driving: [...driven.keys()] })

	const connect = (client: number) => {
		if (clients.has(client)) return
		clients.add(client)
		publishAgents()
	}

	const disconnect = (client: number) =>
		Effect.sync(() => {
			clients.delete(client)
			publishAgents()
		})

	/** Lets go of a tab; a popup the agent held open closes, as it would have when it lost focus. */
	const release = (tab: TabId) => {
		driven.delete(tab)
		pages.forget(tab)
		popups.close(tab)
	}

	const releaseAll = () => {
		for (const tab of [...driven.keys()]) release(tab)
		allowed = new Set()
		publishAgents()
	}

	const expire = setInterval(() => {
		const now = Date.now()
		const idle = [...driven].filter(([, last]) => now - last > DRIVEN_IDLE_MS)
		for (const [tab] of idle) release(tab)
		if (idle.length > 0) publishAgents()
	}, 60_000)
	yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(expire)))

	const log = (client: number, request: string, tab: TabId | null) =>
		appendFile(
			logFile,
			`${JSON.stringify({ time: new Date().toISOString(), client, request, tab })}\n`,
			(error) => {
				if (error !== null) console.warn("Could not write the agent log", error)
			},
		)

	/** Records the request, and the tab as one the agent drives; gives the tab, the active one by default. */
	const enter = (client: number, request: string, requested: TabId | undefined) =>
		Effect.gen(function* () {
			connect(client)
			const tab = requested ?? browser.activeTabId()
			log(client, request, tab)
			if (tab === null) return yield* fail("NoSuchTab", "No tab is open")
			const contents = contentsOf(tab)
			if (contents === undefined) return yield* fail("NoSuchTab", `No tab ${tab}`)
			if (!OUTSIDE_THE_PAGE.has(request)) yield* guardSite(client, contents.getURL())
			return yield* drive(tab)
		})

	/** Marks the tab, or popup, as one the agent drives, and follows its page from now on. */
	const drive = (tab: TabId) =>
		Effect.gen(function* () {
			if (contentsOf(tab) === undefined) return yield* fail("NoSuchTab", `No tab ${tab}`)
			popups.hold(tab)
			const known = driven.has(tab)
			driven.set(tab, Date.now())
			if (!known) {
				publishAgents()
				yield* pages.attach(tab)
			}
			return tab
		})

	/** A request that is not about one tab. */
	const enterBrowser = (client: number, request: string) =>
		Effect.sync(() => {
			connect(client)
			log(client, request, null)
		})

	const ask = (client: number, kind: Sensitive, message: string, detail: string) =>
		Effect.gen(function* () {
			if (allowed.has(kind)) return
			const response = yield* Effect.callback<number>((resume) => {
				const controller = new AbortController()
				const timer = setTimeout(() => controller.abort(), ASK_TIMEOUT_MS)
				void dialog
					.showMessageBox(browser.window, {
						type: "question",
						message,
						detail: `${detail}\n\nAn agent connected over Bark's control socket is asking. Unanswered, this is refused in a minute.`,
						buttons: ["Deny", "Allow Once", "Allow Until Stopped"],
						defaultId: 0,
						cancelId: 0,
						signal: controller.signal,
					})
					.then(
						({ response: answer }) => resume(Effect.succeed(answer)),
						() => resume(Effect.succeed(0)),
					)
					.finally(() => clearTimeout(timer))
				return Effect.sync(() => controller.abort())
			})
			if (response === 0) return yield* fail("Denied", `The user did not allow this: ${message}`)
			if (response === 2) allowed = new Set([...allowed, kind])
		})

	/** Runs an action on the page and reports where the tab ended up. */
	const act = <E>(tab: TabId, timeoutMs: number, action: Effect.Effect<void, E>) =>
		Effect.gen(function* () {
			const before = pages.navigations(tab)
			yield* action
			yield* pages.settle(tab, timeoutMs)
			return yield* pages.status(tab, before)
		})

	/** Loads a URL in the tab and waits for it, as far as `timeoutMs`; a failed load is still a status. */
	const load = (tab: TabId, url: string, timeoutMs: number) =>
		act(
			tab,
			timeoutMs,
			Effect.gen(function* () {
				const contents = contentsOf(tab)
				if (contents === undefined) return yield* fail("NoSuchTab", `No tab ${tab}`)
				yield* Effect.promise(() => contents.loadURL(url).catch(() => undefined)).pipe(
					Effect.timeoutOrElse({ duration: timeoutMs, orElse: () => Effect.void }),
				)
			}),
		)

	const tabContents = (tab: TabId) =>
		Effect.suspend(() => {
			const contents = contentsOf(tab)
			return contents === undefined
				? Effect.fail(fail("NoSuchTab", `No tab ${tab}`))
				: Effect.succeed(contents)
		})

	/** Asks the user first when the page is on a site where agents always ask (`sites.ts`). */
	const guardSite = (client: number, url: string) =>
		Effect.suspend(() => {
			const host = sensitiveHost(url, readAgentSites(readTextOrUndefined(sitesFile)))
			return host === null
				? Effect.void
				: ask(
						client,
						`site:${host}`,
						`Let an agent use ${host}?`,
						`${host} is a site where agents ask first: banking, payments, passwords or account security. The list is in agent-sites.json in the profile.`,
					)
		})

	/** Asks first when the ref is inside a frame of a sensitive site, such as a payment form's iframe. */
	const guardRef = (client: number, tab: TabId, ref: string) =>
		pages
			.frameUrlsOf(tab, ref)
			.pipe(
				Effect.flatMap((urls) =>
					Effect.forEach(urls, (url) => guardSite(client, url), { discard: true }),
				),
			)

	/** Asks before typing goes into a password or card field. */
	const askSensitive = (client: number, tab: TabId, sensitive: boolean) =>
		sensitive
			? Effect.gen(function* () {
					yield* ask(
						client,
						"sensitive-field",
						"Type into a password or card field?",
						`On ${(yield* tabContents(tab)).getURL()}`,
					)
				})
			: Effect.void

	/** Agents may open the web, never local files or scripts by URL; sensitive sites ask first. */
	const allowedUrl = (client: number, input: string) =>
		Effect.gen(function* () {
			const url = resolveInput(input)
			if (/^(javascript|file):/i.test(url))
				return yield* fail("Denied", "javascript: and file: URLs cannot be opened by an agent")
			yield* guardSite(client, url)
			return url
		})

	const Handlers = ControlRpcs.toLayer(
		Effect.succeed(
			ControlRpcs.of({
				state: (_, { client }) => enterBrowser(client.id, "state").pipe(Effect.map(browser.state)),
				watch: (_, { client }) =>
					Stream.unwrap(
						enterBrowser(client.id, "watch").pipe(
							Effect.as(
								Stream.callback<BrowserState>((queue) =>
									Effect.acquireRelease(
										Effect.sync(() => {
											Queue.offerUnsafe(queue, browser.state())
											return browser.onChange(() =>
												Queue.offerUnsafe(queue, browser.state()),
											)
										}),
										(unsubscribe) => Effect.sync(unsubscribe),
									),
								),
							),
						),
					),
				tab_open: ({ url, background, zone, group }, { client }) =>
					Effect.gen(function* () {
						yield* enterBrowser(client.id, "tab_open")
						const resolved = yield* allowedUrl(client.id, url)
						if (group !== undefined && !browser.state().groups.some((each) => each.id === group))
							return yield* fail("NotAvailable", `No group ${group}`)
						const tab = browser.openTab("about:blank", background !== true, zone ?? "Today")
						if (group !== undefined) browser.addToGroup(group, [tab])
						yield* enter(client.id, "tab_open", tab)
						return yield* load(tab, resolved, DEFAULT_TIMEOUT_MS)
					}),
				tab_select: ({ tab }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "tab_select", tab)
						browser.select(id)
						return yield* pages.status(id, pages.navigations(id))
					}),
				tab_close: ({ tab }, { client }) =>
					enter(client.id, "tab_close", tab).pipe(
						Effect.map((id) => {
							if (popups.contentsOf(id) === undefined) return browser.close(id)
							release(id)
							publishAgents()
						}),
					),
				tab_navigate: ({ tab, url, timeout }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "tab_navigate", tab)
						const resolved = yield* allowedUrl(client.id, url)
						return yield* load(id, resolved, timeout ?? DEFAULT_TIMEOUT_MS)
					}),
				tab_history: ({ tab, go, timeout }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "tab_history", tab)
						const contents = yield* tabContents(id)
						return yield* act(
							id,
							timeout ?? DEFAULT_TIMEOUT_MS,
							Effect.sync(() => {
								if (go === "back") contents.navigationHistory.goBack()
								else if (go === "forward") contents.navigationHistory.goForward()
								else if (go === "reload") contents.reload()
								else contents.reloadIgnoringCache()
							}),
						)
					}),
				tab_move: ({ tab, zone, index }, { client }) =>
					enter(client.id, "tab_move", tab).pipe(
						Effect.map((id) => browser.move(id, zone, index ?? Number.POSITIVE_INFINITY)),
					),

				group_create: ({ name, color, tabs }, { client }) =>
					Effect.gen(function* () {
						yield* enterBrowser(client.id, "group_create")
						const id = browser.createGroup(name, color ?? "Purple", tabs ?? [])
						return (
							browser.state().groups.find((each) => each.id === id) ?? {
								id,
								name,
								color: color ?? "Purple",
								collapsed: false,
								tabs: [],
							}
						)
					}),
				group_add: ({ group, tabs }, { client }) =>
					enterBrowser(client.id, "group_add").pipe(
						Effect.map(() => browser.addToGroup(group, tabs)),
					),
				group_ungroup: ({ tabs }, { client }) =>
					enterBrowser(client.id, "group_ungroup").pipe(Effect.map(() => browser.ungroup(tabs))),
				group_close: ({ group }, { client }) =>
					enterBrowser(client.id, "group_close").pipe(Effect.map(() => browser.closeGroup(group))),

				action_list: (_, { client }) =>
					enterBrowser(client.id, "action_list").pipe(
						Effect.map(() => {
							const state = browser.state()
							return ACTIONS.map((action) => ({
								id: action.id,
								title: action.title,
								shortcut: action.shortcut,
								available: actionAvailable(action.id, state),
							}))
						}),
					),
				action_run: ({ id }, { client }) =>
					enterBrowser(client.id, "action_run").pipe(
						Effect.andThen(
							actionAvailable(id, browser.state())
								? Effect.sync(() => browser.run(ShellCommand.cases.RunAction.make({ id })))
								: Effect.fail(fail("NotAvailable", `${id} cannot run now`)),
						),
					),

				site_permission: ({ tab, permission, setting }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "site_permission", tab)
						browser.setSitePermission(permission, setting, yield* tabContents(id))
					}),
				site_mute: ({ tab, muted }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "site_mute", tab)
						browser.setSiteMuted(yield* tabContents(id), muted)
					}),
				site_zoom: ({ tab, direction }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "site_zoom", tab)
						browser.zoomSite(direction, yield* tabContents(id))
					}),
				site_clear_data: ({ tab }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "site_clear_data", tab)
						const contents = yield* tabContents(id)
						yield* ask(
							client.id,
							"clear-data",
							"Clear this site's cookies and data?",
							`It signs you out of ${new URL(contents.getURL()).host}.`,
						)
						yield* Effect.promise(() => browser.clearSiteData(contents))
					}),

				extension_install: ({ id }, { client }) =>
					Effect.gen(function* () {
						yield* enterBrowser(client.id, "extension_install")
						yield* ask(
							client.id,
							"extensions",
							"Install an extension?",
							`Chrome Web Store id ${id}`,
						)
						yield* Effect.tryPromise({
							try: () => browser.installExtension(id),
							catch: (error) => fail("PageError", `Could not install ${id}: ${String(error)}`),
						})
					}),
				extension_uninstall: ({ id }, { client }) =>
					Effect.gen(function* () {
						yield* enterBrowser(client.id, "extension_uninstall")
						const name = browser.state().extensions.find((each) => each.id === id)?.name
						if (name === undefined) return yield* fail("NotAvailable", `No extension ${id}`)
						yield* ask(client.id, "extensions", `Remove ${name}?`, `Extension ${id}`)
						browser.uninstallExtension(id)
					}),
				extension_pin: ({ id, pinned }, { client }) =>
					enterBrowser(client.id, "extension_pin").pipe(
						Effect.map(() => browser.setExtensionPinned(id, pinned)),
					),
				extension_popup: ({ id }, { client }) =>
					Effect.gen(function* () {
						yield* enterBrowser(client.id, "extension_popup")
						const popup = yield* popups.open(id)
						yield* drive(popup.tab)
						return popup
					}),
				extension_popups: (_, { client }) =>
					enterBrowser(client.id, "extension_popups").pipe(Effect.map(popups.list)),
				extension_popup_close: ({ tab }, { client }) =>
					Effect.gen(function* () {
						yield* enterBrowser(client.id, "extension_popup_close")
						if (popups.contentsOf(tab) === undefined)
							return yield* fail("NoSuchTab", `No extension popup ${tab}`)
						release(tab)
						publishAgents()
					}),

				downloads: (_, { client }) =>
					enterBrowser(client.id, "downloads").pipe(
						Effect.map(() =>
							browser.state().downloads.map((download) => ({
								...download,
								path: join(app.getPath("downloads"), download.name),
							})),
						),
					),

				snapshot: ({ tab, interactive, compact, depth, ref, urls }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "snapshot", tab)
						const result = yield* pages.snapshot(id, {
							interactive: interactive ?? false,
							compact: compact ?? false,
							depth: depth ?? Number.POSITIVE_INFINITY,
							ref: ref ?? null,
							urls: urls ?? false,
							find: null,
						})
						const contents = yield* tabContents(id)
						return { tab: id, url: contents.getURL(), title: contents.getTitle(), ...result }
					}),
				find: ({ tab, text }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "find", tab)
						const result = yield* pages.snapshot(id, {
							interactive: false,
							compact: false,
							depth: Number.POSITIVE_INFINITY,
							ref: null,
							urls: false,
							find: text,
						})
						const contents = yield* tabContents(id)
						return { tab: id, url: contents.getURL(), title: contents.getTitle(), ...result }
					}),
				text: ({ tab, ref }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "text", tab)
						const result = yield* pages.text(id, ref ?? null)
						const contents = yield* tabContents(id)
						return { tab: id, url: contents.getURL(), ...result }
					}),
				screenshot: ({ tab, fullPage, ref }, { client }) =>
					enter(client.id, "screenshot", tab).pipe(
						Effect.flatMap((id) => pages.screenshot(id, fullPage ?? false, ref ?? null)),
					),

				click: ({ tab, ref, button, double }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "click", tab)
						yield* guardRef(client.id, id, ref)
						return yield* act(
							id,
							DEFAULT_TIMEOUT_MS,
							pages.click(id, ref, button ?? "left", double === true ? 2 : 1),
						)
					}),
				hover: ({ tab, ref }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "hover", tab)
						yield* guardRef(client.id, id, ref)
						return yield* act(id, DEFAULT_TIMEOUT_MS, pages.hover(id, ref))
					}),
				fill: ({ tab, ref, text, submit }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "fill", tab)
						yield* guardRef(client.id, id, ref)
						return yield* act(
							id,
							DEFAULT_TIMEOUT_MS,
							Effect.gen(function* () {
								yield* pages.fill(id, ref, text, (sensitive) =>
									askSensitive(client.id, id, sensitive),
								)
								if (submit === true) yield* pages.press(id, "Enter")
							}),
						)
					}),
				fill_form: ({ tab, fields }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "fill_form", tab)
						return yield* act(
							id,
							DEFAULT_TIMEOUT_MS,
							pages.fillForm(id, fields, (ref, sensitive) =>
								guardRef(client.id, id, ref).pipe(
									Effect.andThen(askSensitive(client.id, id, sensitive)),
								),
							),
						)
					}),
				type: ({ tab, text }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "type", tab)
						yield* askSensitive(client.id, id, yield* pages.focusedSensitive(id))
						return yield* act(id, DEFAULT_TIMEOUT_MS, pages.insertText(id, text))
					}),
				press: ({ tab, key }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "press", tab)
						yield* askSensitive(client.id, id, yield* pages.focusedSensitive(id))
						return yield* act(id, DEFAULT_TIMEOUT_MS, pages.press(id, key))
					}),
				select: ({ tab, ref, values }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "select", tab)
						yield* guardRef(client.id, id, ref)
						return yield* act(id, DEFAULT_TIMEOUT_MS, pages.selectOptions(id, ref, values))
					}),
				scroll: ({ tab, ref, dx, dy }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "scroll", tab)
						if (ref !== undefined) yield* guardRef(client.id, id, ref)
						return yield* act(id, 0, pages.scroll(id, ref ?? null, dx ?? 0, dy ?? 0))
					}),
				upload: ({ tab, ref, files }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "upload", tab)
						yield* guardRef(client.id, id, ref)
						yield* ask(client.id, "upload", "Upload files to this page?", files.join("\n"))
						return yield* act(id, DEFAULT_TIMEOUT_MS, pages.upload(id, ref, files))
					}),
				wait: ({ tab, text, textGone, ref, load: untilLoaded, ms, timeout }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "wait", tab)
						const before = pages.navigations(id)
						if (ms !== undefined) yield* Effect.sleep(ms)
						if (
							text !== undefined ||
							textGone !== undefined ||
							ref !== undefined ||
							untilLoaded === true
						)
							yield* pages.wait(
								id,
								{
									text: text ?? null,
									textGone: textGone ?? null,
									ref: ref ?? null,
									load: untilLoaded === true,
								},
								timeout ?? DEFAULT_TIMEOUT_MS,
							)
						return yield* pages.status(id, before)
					}),
				eval: ({ tab, expression }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "eval", tab)
						yield* ask(
							client.id,
							"eval",
							"Run JavaScript in this page?",
							`On ${(yield* tabContents(id)).getURL()}:\n\n${expression.slice(0, 500)}`,
						)
						return yield* pages.evaluate(id, expression)
					}),
				dialog: ({ tab, accept, text }, { client }) =>
					Effect.gen(function* () {
						const id = yield* enter(client.id, "dialog", tab)
						return yield* act(id, DEFAULT_TIMEOUT_MS, pages.dialog(id, accept, text ?? null))
					}),
			}),
		),
	)

	/** Says where the socket is, once it listens; owner-only, like the directory it is in. */
	const Discovery = Layer.effectDiscard(
		Effect.gen(function* () {
			yield* SocketServer.SocketServer
			chmodSync(socket, 0o600)
			const file = discoveryFile(profile)
			yield* Effect.acquireRelease(
				Effect.sync(() =>
					writeFileSync(
						file,
						encodeDiscovery({ socket, pid: process.pid, protocolVersion: PROTOCOL_VERSION }),
						{ mode: 0o600 },
					),
				),
				() => Effect.sync(() => removeOwnDiscovery(file)),
			)
		}),
	)

	const Server = Layer.mergeAll(RpcServer.layer(ControlRpcs, { onDisconnect: disconnect }), Discovery).pipe(
		Layer.provide(Handlers),
		Layer.provide(RpcServer.layerProtocolSocketServer),
		Layer.provide(RpcSerialization.layerNdjson),
		Layer.provide(NodeSocketServer.layer({ path: socket })),
	)

	const server = yield* FiberHandle.make<never, unknown>()
	const start = Effect.gen(function* () {
		const prepared = yield* Effect.try(() => {
			mkdirSync(dirname(socket), { recursive: true, mode: 0o700 })
			chmodSync(dirname(socket), 0o700)
			rmSync(socket, { force: true })
			// Sockets of Bark processes that are gone, which a crash leaves behind.
			for (const file of readdirSync(dirname(socket))) {
				const pid = socketPid(file)
				if (pid !== null && pid !== process.pid && !alive(pid))
					rmSync(join(dirname(socket), file), { force: true })
			}
		}).pipe(
			Effect.as(true),
			Effect.catch((error) =>
				Effect.logWarning(`Agent control cannot use ${socket}`, error).pipe(Effect.as(false)),
			),
		)
		if (!prepared) return
		yield* FiberHandle.run(
			server,
			Layer.launch(Server).pipe(
				Effect.tapCause((cause) =>
					Cause.hasInterruptsOnly(cause)
						? Effect.void
						: Effect.logWarning("Agent control stopped", cause),
				),
				// The socket server removes its socket when it closes.
				Effect.ensuring(
					Effect.sync(() => {
						clients.clear()
						releaseAll()
					}),
				),
			),
		)
	})
	const stop = FiberHandle.clear(server)

	const services = yield* Effect.context<never>()
	const runFork = Effect.runForkWith(services)
	// A download a driven tab starts asks first: the agent may have clicked something it did not mean to.
	browser.onDownload((contents) =>
		Effect.runPromiseWith(services)(
			ask(0, "download", "Let an agent download a file?", `From ${contents.getURL()}`).pipe(
				Effect.as(true),
				Effect.catch(() => Effect.succeed(false)),
			),
		),
	)
	let enabled = browser.state().agent.enabled
	if (enabled) yield* start
	browser.onChange(() => {
		const next = browser.state().agent.enabled
		if (next === enabled) return
		enabled = next
		runFork(next ? start : stop)
	})
	/**
	 * While control is on, the socket must be there for agents to find. Should anything remove it from
	 * under the server, the server starts again on a fresh one.
	 */
	let restarting = false
	const watchdog = setInterval(() => {
		if (!enabled || restarting || existsSync(socket)) return
		restarting = true
		runFork(
			Effect.logWarning(`Agent control socket ${socket} is gone: starting again`).pipe(
				Effect.andThen(stop),
				Effect.andThen(start),
				Effect.ensuring(Effect.sync(() => (restarting = false))),
			),
		)
	}, 2_000)
	yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(watchdog)))

	// Stop drops every connection; control stays on for the next agent.
	browser.onStopAgents(() =>
		runFork(
			Effect.andThen(
				stop,
				Effect.suspend(() => {
					releaseAll()
					return enabled ? start : Effect.void
				}),
			),
		),
	)
	app.on("will-quit", () => removeOwnDiscovery(discoveryFile(profile)))
})
