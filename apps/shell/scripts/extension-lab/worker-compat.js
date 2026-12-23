// WebKit worker trial. Never run this in the page world, a popup or Chromium.
function installWorkerAdapter(
	policySnapshots,
	permissions,
	installManagement,
	installDownloads,
	installServices,
) {
	"use strict"
	const api = globalThis.chrome
	if (!api?.runtime?.id || typeof document !== "undefined") return

	// Values follow Chromium's extension API schemas. Keep native constants.
	const stats = { narrowed: 0, inbox: false, posted: 0 }
	function define(target, name, value) {
		if (!target || target[name] !== undefined) return false
		return Reflect.defineProperty(target, name, {
			value,
			configurable: true,
			enumerable: true,
			writable: true,
		})
	}
	function constants(target, name, values) {
		const entries = values
			.split(" ")
			.map((value) => [value.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase(), value])
		define(target, name, Object.freeze(Object.fromEntries(entries)))
	}

	const { runtime, scripting, declarativeNetRequest: rules, webRequest: requests } = api
	const types =
		"main_frame sub_frame stylesheet script image font object xmlhttprequest ping csp_report media websocket webbundle other"
	constants(scripting, "ExecutionWorld", "ISOLATED MAIN")
	constants(scripting, "StyleOrigin", "AUTHOR USER")
	constants(runtime, "OnInstalledReason", "install update chrome_update shared_module_update")
	constants(runtime, "RequestUpdateCheckStatus", "throttled no_update update_available")
	constants(rules, "ResourceType", types + " webtransport")
	constants(rules, "RuleActionType", "block redirect allow upgradeScheme modifyHeaders allowAllRequests")
	constants(rules, "RequestMethod", "connect delete get head options patch post put other")
	constants(rules, "DomainType", "firstParty thirdParty")
	constants(rules, "HeaderOperation", "append set remove")
	constants(rules, "UnsupportedRegexReason", "syntaxError memoryLimitExceeded")
	constants(requests, "ResourceType", types)
	constants(requests, "OnBeforeRequestOptions", "blocking requestBody extraHeaders")
	constants(requests, "OnBeforeSendHeadersOptions", "requestHeaders blocking extraHeaders")
	constants(requests, "OnSendHeadersOptions", "requestHeaders extraHeaders")
	constants(
		requests,
		"OnHeadersReceivedOptions",
		"blocking responseHeaders extraHeaders securityInfo securityInfoRawDer",
	)
	constants(requests, "OnAuthRequiredOptions", "responseHeaders blocking asyncBlocking extraHeaders")
	for (const name of ["OnResponseStartedOptions", "OnBeforeRedirectOptions"]) {
		constants(requests, name, "responseHeaders extraHeaders")
	}
	constants(requests, "OnCompletedOptions", "responseHeaders extraHeaders securityInfo securityInfoRawDer")
	constants(requests, "OnErrorOccurredOptions", "extraHeaders")

	// An extension may pass this native method as a callback. WebKit loses the
	// receiver and returns undefined in that case, even for supported patterns.
	if (typeof rules?.isRegexSupported === "function") {
		Reflect.defineProperty(rules, "isRegexSupported", {
			value: rules.isRegexSupported.bind(rules),
			configurable: true,
			writable: true,
		})
	}

	// Ask WebKit first. Older releases reject an entire listener if one alternative
	// is unsupported. Only narrow OR lists after an explicit validation error.
	const requestEvents = []
	for (const name of [
		"onBeforeRequest",
		"onBeforeSendHeaders",
		"onSendHeaders",
		"onHeadersReceived",
		"onAuthRequired",
		"onBeforeRedirect",
		"onResponseStarted",
		"onCompleted",
		"onErrorOccurred",
	]) {
		const source = requests?.[name]
		if (!source?.addListener) continue
		const register = source.addListener.bind(source)
		requestEvents.push(source)
		Reflect.defineProperty(source, "addListener", {
			configurable: true,
			writable: true,
			value(listener, filter, ...options) {
				let current = filter
				for (;;) {
					try {
						const result = register(listener, current, ...options)
						if (current !== filter) stats.narrowed++
						return result
					} catch (error) {
						const reason = String(error)
						let field, unsupported
						if (reason.includes("unknown resource type")) {
							field = "types"
							unsupported = reason.match(
								/'(webbundle|webtransport)' is an unknown resource type/,
							)?.[1]
						} else if (reason.includes("invalid match pattern")) {
							field = "urls"
							unsupported = reason.match(/'(wss?:\/\/[^']+)' is an invalid match pattern/)?.[1]
						}
						const values = current?.[field]
						if (!unsupported || !Array.isArray(values) || !values.includes(unsupported))
							throw error
						const remaining = values.filter((item) => item !== unsupported)
						// An empty filter can match everything. Never retry with an empty list.
						if (!remaining.length) throw error
						current = { ...current, [field]: remaining }
					}
				}
			},
		})
	}

	function event(target, name, listeners = new Set()) {
		if (
			!define(target, name, {
				addListener(listener, filter) {
					if (typeof listener !== "function") throw new TypeError("Expected a listener")
					if (filter !== undefined) throw new TypeError("Filtered listeners are unsupported")
					listeners.add(listener)
				},
				removeListener(listener) {
					listeners.delete(listener)
				},
				hasListener(listener) {
					return listeners.has(listener)
				},
				hasListeners() {
					return listeners.size !== 0
				},
			})
		)
			return
		return (...args) => {
			for (const listener of [...listeners]) {
				try {
					listener(...args)
				} catch (error) {
					self.reportError(error)
				}
			}
		}
	}

	function method(target, name, call) {
		target[name] = (...args) => {
			const callback = typeof args.at(-1) === "function" ? args.pop() : null
			const result = Promise.resolve().then(() => call(...args))
			if (!callback) return result
			// WebKit owns runtime.lastError. Do not mask errors from native APIs.
			result.then(
				(value) => callback(value),
				() => callback(),
			)
		}
	}

	// Use original permissions so instrumentation never appears in getSelf().
	const helpers = { api, runtime, permissions, stats, define, constants, method, event }
	const manage = installManagement(helpers)
	const download = installDownloads(helpers)
	const services = installServices(helpers)

	// Simulate regular-profile ChromeSetting semantics in this worker only.
	// Never read system settings, route traffic or evaluate/download PAC data.
	function installProxy() {
		const proxy = {}
		if (!permissions.includes("proxy") || !define(api, "proxy", proxy)) return
		Object.assign(stats, { proxy: true, proxyReads: 0, proxyWrites: 0 })
		event(proxy, "onProxyError")
		const settings = (proxy.settings = {})
		const changed = event(settings, "onChange")
		let value
		const snapshot = () => ({
			value: structuredClone(value ?? { mode: "system" }),
			levelOfControl: value ? "controlled_by_this_extension" : "controllable_by_this_extension",
		})
		method(settings, "get", ({ incognito = false } = {}) => {
			if (incognito) throw new Error("No incognito profile in this trial")
			stats.proxyReads++
			return snapshot()
		})
		function write(scope, next) {
			if (scope !== undefined && scope !== "regular") throw new Error("Unsupported proxy scope")
			stats.proxyWrites++
			if (JSON.stringify(value) === JSON.stringify(next)) return
			value = structuredClone(next)
			changed(snapshot())
		}
		method(settings, "clear", ({ scope } = {}) => write(scope, undefined))
		method(settings, "set", ({ scope, value }) => {
			const mode = value?.mode
			if (!["system", "auto_detect", "direct", "pac_script", "fixed_servers"].includes(mode))
				throw new Error("Invalid proxy mode")
			if (mode === "pac_script" && !(value.pacScript?.data || value.pacScript?.url))
				throw new Error("Missing PAC script")
			if (mode === "fixed_servers" && !value.rules) throw new Error("Missing proxy rules")
			write(scope, value)
		})
	}
	installProxy()

	// A dedicated probe delegate accepts only packaged HTML. It owns the view so
	// document lifetime and identity are independent of this worker's JS state.
	function installOffscreen() {
		const offscreen = {}
		if (!permissions.includes("offscreen") || !define(api, "offscreen", offscreen)) return
		stats.offscreen = true
		constants(
			offscreen,
			"Reason",
			"TESTING AUDIO_PLAYBACK IFRAME_SCRIPTING DOM_SCRAPING BLOBS DOM_PARSER USER_MEDIA DISPLAY_MEDIA WEB_RTC CLIPBOARD LOCAL_STORAGE WORKERS BATTERY_STATUS MATCH_MEDIA GEOLOCATION",
		)
		// Native sendMessage still serves other extension pages. Relay internal
		// worker messages to the hidden document on its own origin only.
		let channel
		const send = runtime.sendMessage.bind(runtime)
		Reflect.defineProperty(runtime, "sendMessage", {
			value(...args) {
				if (!channel) return send(...args)
				const callback = typeof args.at(-1) === "function" ? args.pop() : null
				const explicit = args.length >= 2 && typeof args[0] === "string"
				if (explicit && args[0] !== runtime.id)
					return callback ? send(...args, callback) : send(...args)
				const native = send(...args)
				const relay = new Promise((resolve) => {
					const bus = new BroadcastChannel(channel)
					const id = crypto.randomUUID()
					const finish = (value) => {
						clearTimeout(timer)
						bus.close()
						resolve(value)
					}
					const timer = setTimeout(finish, 2000)
					bus.onmessage = ({ data }) => {
						if (data.id === id && Object.hasOwn(data, "value")) finish(data.value)
					}
					bus.postMessage({ id, message: args[explicit ? 1 : 0], url: self.location.href })
				})
				const result = Promise.resolve(native).then(
					(value) => (value === undefined ? relay : value),
					async (error) => {
						const value = await relay
						if (value === undefined) throw error
						return value
					},
				)
				if (!callback) return result
				result.then(callback, () => callback())
			},
		})
		const request = async (op, url) => {
			const reply = await runtime.sendNativeMessage("bark.offscreen", { op, url })
			if (reply.error) throw new Error(reply.error)
			channel = reply.channel
			return reply.context
		}
		method(offscreen, "createDocument", async ({ url, reasons, justification }) => {
			if (
				typeof url !== "string" ||
				!url ||
				typeof justification !== "string" ||
				!justification.trim() ||
				!Array.isArray(reasons) ||
				!reasons.length ||
				reasons.some((reason) => !Object.values(offscreen.Reason).includes(reason))
			)
				throw new TypeError("Invalid offscreen document parameters")
			await request("create", new URL(url, runtime.getURL("/")).href)
		})
		method(offscreen, "closeDocument", async () => {
			await request("close")
		})
		method(offscreen, "hasDocument", async () => !!(await request("get")))
		constants(
			runtime,
			"ContextType",
			"BACKGROUND TAB POPUP OFFSCREEN_DOCUMENT SIDE_PANEL DEVELOPER_TOOLS",
		)
		// Report only our offscreen document. Do not invent tab or popup contexts.
		if (!runtime.getContexts)
			method(runtime, "getContexts", async (filter = {}) => {
				const context = await request("get")
				if (!context) return []
				for (const [name, values] of Object.entries(filter)) {
					if (values === undefined) continue
					if (
						name === "incognito"
							? values !== context.incognito
							: !Array.isArray(values) || !values.includes(context[name.slice(0, -1)])
					)
						return []
				}
				return [context]
			})
	}
	installOffscreen()

	// Unmanaged profiles start empty. Only tests can supply policy snapshots.
	const storage = api.storage
	function installManaged() {
		const managed = {}
		if (!permissions.includes("storage") || !define(storage, "managed", managed)) return
		stats.managed = true
		stats.policyReads = 0
		let policy = new Map()
		const changed = event(managed, "onChanged")
		method(managed, "get", (keys) => {
			stats.policyReads++
			if (keys == null) return structuredClone(Object.fromEntries(policy))
			const defaults = typeof keys === "object" && !Array.isArray(keys)
			const names = defaults ? Object.keys(keys) : Array.isArray(keys) ? keys : [keys]
			if (!names.every((name) => typeof name === "string")) throw new TypeError("Invalid storage keys")
			return structuredClone(
				Object.fromEntries(
					names
						.filter((name) => defaults || policy.has(name))
						.map((name) => [name, policy.has(name) ? policy.get(name) : keys[name]]),
				),
			)
		})
		method(managed, "getKeys", () => {
			stats.policyReads++
			return [...policy.keys()]
		})
		// Chromium's read-only policy store charges no extension storage quota.
		method(managed, "getBytesInUse", () => 0)
		for (const name of ["set", "remove", "clear"]) {
			method(managed, name, () => {
				throw new Error("This is a read-only store.")
			})
		}

		// Only synthetic tests supply snapshots. A Store worker cannot submit
		// policy through the channel, or change the native storage event.
		if (!policySnapshots.length) return

		// Keep native local/session/sync dispatch intact. Mirror subscriptions so
		// storage.onChanged can also receive the managed area name.
		const all = storage.onChanged
		const observers = new Set()
		for (const name of ["addListener", "removeListener"]) {
			const native = all[name].bind(all)
			Reflect.defineProperty(all, name, {
				configurable: true,
				writable: true,
				value(listener, ...args) {
					const result = native(listener, ...args)
					if (name === "addListener") observers.add(listener)
					else observers.delete(listener)
					return result
				},
			})
		}
		return () => {
			if (!policySnapshots.length) return false
			const values = policySnapshots.shift()
			const next = new Map(Object.entries(values))
			const changes = Object.create(null)
			for (const name of new Set([...policy.keys(), ...next.keys()])) {
				if (JSON.stringify(policy.get(name)) === JSON.stringify(next.get(name))) continue
				const diff = {}
				if (policy.has(name)) diff.oldValue = policy.get(name)
				if (next.has(name)) diff.newValue = next.get(name)
				changes[name] = diff
			}
			policy = next
			if (Object.keys(changes).length) {
				changed(structuredClone(changes))
				for (const listener of [...observers]) {
					try {
						listener(structuredClone(changes), "managed")
					} catch (error) {
						self.reportError(error)
					}
				}
			}
			return true
		}
	}

	// Explicit samples keep the lab deterministic. Never observe the user's
	// keyboard, mouse, session lock or desktop while running store extensions.
	function installIdle() {
		const idle = {}
		if (!permissions.includes("idle") || !define(api, "idle", idle)) return
		stats.idle = true
		stats.idleQueries = 0
		stats.idleEvents = 0
		constants(idle, "IdleState", "active idle locked")
		const notify = event(idle, "onStateChanged")
		let interval = 60
		let elapsed = 0
		let locked = false
		let last = "active"
		function threshold(seconds) {
			if (!Number.isInteger(seconds)) throw new TypeError("Expected an integer idle interval")
			return Math.max(15, Math.min(14400, seconds))
		}
		const state = (seconds) => (locked ? "locked" : elapsed >= seconds ? "idle" : "active")
		idle.setDetectionInterval = (seconds) => {
			interval = threshold(seconds)
		}
		method(idle, "queryState", (seconds) => {
			stats.idleQueries++
			return state(threshold(seconds))
		})
		return (seconds, isLocked) => {
			if (!Number.isSafeInteger(seconds) || seconds < 0 || typeof isLocked !== "boolean") return false
			elapsed = seconds
			locked = isLocked
			const current = state(interval)
			if (current !== last) {
				last = current
				if (idle.onStateChanged.hasListeners()) stats.idleEvents++
				notify(current)
			}
			return true
		}
	}
	const applyPolicy = installManaged()
	const sampleIdle = installIdle()

	// Isolated lab inbox. Only required notification permission participates.
	// Keep every item in this worker, never fetch icons or post a system alert.
	function installInbox() {
		if (api.notifications !== undefined || !runtime.getManifest().permissions?.includes("notifications"))
			return
		const notifications = {}
		if (!define(api, "notifications", notifications)) return
		stats.inbox = true
		const items = new Map()
		let permission = "granted"
		const clicked = event(notifications, "onClicked")
		const button = event(notifications, "onButtonClicked")
		const closed = event(notifications, "onClosed")
		const changed = event(notifications, "onPermissionLevelChanged")
		const settings = event(notifications, "onShowSettings")
		constants(notifications, "PermissionLevel", "granted denied")
		constants(notifications, "TemplateType", "basic image list progress")

		function save(id, options) {
			if (permission !== "granted") throw new Error("Notifications are disabled")
			if (typeof id !== "string" || id.length > 500) throw new TypeError("Invalid notification ID")
			if (
				!options ||
				!Object.values(notifications.TemplateType).includes(options.type) ||
				typeof options.title !== "string" ||
				typeof options.message !== "string" ||
				typeof options.iconUrl !== "string"
			)
				throw new TypeError("Invalid notification options")
			if (
				options.buttons !== undefined &&
				(!Array.isArray(options.buttons) ||
					options.buttons.length > 2 ||
					options.buttons.some((item) => typeof item?.title !== "string"))
			)
				throw new TypeError("Invalid notification buttons")
			if (!items.has(id) && items.size >= 100) throw new Error("Lab inbox is full")
			items.set(id, structuredClone(options))
		}
		function clear(id, byUser) {
			if (!items.delete(id)) return false
			closed(id, byUser)
			return true
		}
		method(notifications, "create", (id, options) => {
			if (typeof id === "object" && id !== null) {
				options = id
				id = undefined
			}
			if (id === undefined || id === "") id = crypto.randomUUID()
			save(id, options)
			stats.posted++
			return id
		})
		method(notifications, "update", (id, options) => {
			if (!items.has(id)) return false
			save(id, { ...items.get(id), ...options })
			return true
		})
		method(notifications, "clear", (id) => clear(id, false))
		method(notifications, "getAll", () => Object.fromEntries([...items.keys()].map((id) => [id, true])))
		method(notifications, "getPermissionLevel", () => permission)

		// The probe drives interactions from a document on this extension's own origin.
		// No listeners on web pages or runtime messages from content scripts.
		const inbox = new BroadcastChannel("bark-lab-inbox")
		inbox.onmessage = ({ data }) => {
			if (!data || typeof data.token !== "string") return
			const { action, id, index, level, token } = data
			let ok = true
			if (action === "permission" && (level === "granted" || level === "denied")) {
				if (level !== permission) {
					permission = level
					if (level === "denied") for (const key of [...items.keys()]) clear(key, false)
					changed(level)
				}
			} else if (action === "settings") settings()
			else if (action === "click" && items.has(id)) clicked(id)
			else if (action === "button" && Number.isInteger(index) && items.get(id)?.buttons?.[index])
				button(id, index)
			else if (action === "dismiss") ok = clear(id, true)
			else if (action !== "inspect") ok = false
			inbox.postMessage({
				token,
				ok,
				items: action === "inspect" ? Object.fromEntries(items) : undefined,
			})
		}
	}
	installInbox()

	// The host sends lifecycle notifications from a document on this extension's
	// own origin. Never accept runtime messages from content scripts as lifecycle events.
	const update = event(runtime, "onUpdateAvailable")
	const suspend = event(runtime, "onSuspend")
	if (update || suspend || applyPolicy || sampleIdle || manage || download || services) {
		const channel = new BroadcastChannel("bark-worker-lifecycle")
		channel.onmessage = async ({ data }) => {
			if (data?.type === "update" && typeof data.version === "string")
				update?.({ version: data.version })
			else if (data?.type === "suspend") suspend?.()
			else if (data?.type === "services") {
				if (!services?.()) return
			} else if (data?.type === "management") {
				if (!manage?.(data.action)) return
			} else if (data?.type === "download") {
				if (!(await download?.())) return
			} else if (data?.type === "policy") {
				if (!applyPolicy?.()) return
			} else if (data?.type === "idle") {
				if (!sampleIdle?.(data.seconds, data.locked)) return
			} else return
			channel.postMessage({ ack: data.id, stats })
		}
	}

	// Use only the tab URLs WebKit exposes to this worker. Track top-level
	// documents to distinguish a history change from a new load or fragment.
	const { webNavigation: nav, tabs } = api
	// WebKit can collect JS wrappers for native API objects between callbacks.
	// Keep the augmented wrappers reachable for this worker's lifetime.
	Object.defineProperty(globalThis, Symbol("Bark worker API references"), {
		value: [api, runtime, scripting, rules, requests, nav, requestEvents, storage, storage?.onChanged],
	})
	if (!nav || !tabs?.onUpdated || !tabs.onRemoved) return
	const history = nav.onCommitted && event(nav, "onHistoryStateUpdated")
	const fragment = nav.onCommitted && event(nav, "onReferenceFragmentUpdated")
	const created = tabs.onCreated && event(nav, "onCreatedNavigationTarget")
	const replaced = tabs.onReplaced && event(nav, "onTabReplaced")
	if (!history && !fragment && !created && !replaced) return
	const documents = new Map()
	const openers = new Map()
	const pendingTargets = new Set()
	if (tabs.onReplaced && (replaced || created)) {
		tabs.onReplaced.addListener((tabId, replacedTabId) => {
			// WebKit reports creation first, even for the successor of a replaced tab.
			pendingTargets.delete(tabId)
			openers.delete(tabId)
			replaced?.({ tabId, replacedTabId, timeStamp: Date.now() })
		})
	}
	if (history || fragment) {
		nav.onCommitted.addListener(({ tabId, frameId, url, documentId }) => {
			if (frameId === 0 && url) documents.set(tabId, { url, documentId })
		})
	}

	function target(tabId, url) {
		const sourceTabId = openers.get(tabId)
		if (sourceTabId === undefined || !url || url === "about:blank") return
		openers.delete(tabId)
		const timeStamp = Date.now()
		pendingTargets.add(tabId)
		// WebKit sends a successor's creation and replacement in one turn. The browser answers
		// this request after that turn, so by the reply a replacement has already arrived.
		tabs.get(tabId)
			.catch(() => {})
			.then(() => {
				if (!pendingTargets.delete(tabId)) return
				created({ sourceTabId, sourceFrameId: 0, tabId, url, timeStamp })
			})
	}
	if (created) {
		tabs.onCreated.addListener(({ id, openerTabId, url }) => {
			if (!Number.isInteger(openerTabId) || openerTabId < 0) return
			openers.set(id, openerTabId)
			target(id, url)
		})
	}
	tabs.onRemoved.addListener((id) => {
		pendingTargets.delete(id)
		documents.delete(id)
		openers.delete(id)
	})
	tabs.onUpdated.addListener((tabId, change, tab) => {
		if (!change.url) return
		const url = change.url
		target(tabId, url)
		const previous = documents.get(tabId)
		if (!previous || tab.status !== "complete" || url === previous.url) return
		const before = new URL(previous.url)
		const after = new URL(url)
		if (before.origin !== after.origin || !/^https?:$/.test(after.protocol)) return
		previous.url = url
		const notify =
			before.pathname === after.pathname && before.search === after.search ? fragment : history
		notify?.({
			tabId,
			frameId: 0,
			parentFrameId: -1,
			documentId: previous.documentId,
			url,
			timeStamp: Date.now(),
		})
	})
}
