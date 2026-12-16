/**
 * What a list does inside a page: hiding (`##`), Bark's own scriptlets (`##+js`) and procedural hiding
 * (`#?#`), as one script each engine runs in every frame's own world before the page's scripts (Chromium's
 * `Page.addScriptToEvaluateOnNewDocument`, WebKit's `WKUserScript`). Written for Bark (MIT, like the rest of
 * it), after Cra's `scriptlets.js` and `procedural.js` (MIT): it shares only the scriptlets' names and
 * argument conventions with the filter lists that call them.
 *
 * The script carries the rules of every site, and looks up its frame's own by host (and each parent), so a
 * page of a site with none of them pays a few lookups. A frame of a paused site, or in a page of one, runs
 * none of it. A scriptlet that fails is skipped, and the rest run.
 *
 * SAFETY-FILE: the scriptlets replace the page's own properties and functions, whose types the page chose:
 * every assertion here is about a value of the page's, checked where it is used.
 */
import type { FilterList, ScriptletCall } from "./filters.ts"

/** The rules the page script carries, keyed by site, in short names to keep every frame's copy small. */
interface BlockingTable {
	/** Paused sites. */
	readonly p: ReadonlyArray<string>
	/** Selectors hidden everywhere. */
	readonly g: ReadonlyArray<string>
	/** Selectors hidden on a site. */
	readonly h: Readonly<Record<string, ReadonlyArray<string>>>
	/** Selectors a site keeps. */
	readonly x: Readonly<Record<string, ReadonlyArray<string>>>
	/** Scriptlets a site runs. */
	readonly j: Readonly<Record<string, ReadonlyArray<ScriptletCall>>>
	/** Procedural selectors a site runs. */
	readonly q: Readonly<Record<string, ReadonlyArray<string>>>
}

/** An object of the page's (its window, or one its scripts made), whose properties the scriptlets watch or replace. */
interface PageObject extends Object {}

/** Each engine installs this function by source at document start. Keep it self-contained. */
const installBlocking = () => (table: BlockingTable) => {
	const ancestors = location.ancestorOrigins
	const top =
		ancestors !== undefined && ancestors.length > 0 ? ancestors[ancestors.length - 1] : location.href
	// Not `URL.parse`, which the WebKit of macOS 14 does not have.
	let topHost = location.hostname.toLowerCase()
	try {
		topHost = new URL(top ?? "").hostname.toLowerCase()
	} catch {}
	const host = location.hostname.toLowerCase()
	if (host === "" || table.p.includes(topHost) || table.p.includes(host)) return
	const labels = host.split(".")
	const keys = labels.map((_, index) => labels.slice(index).join("."))
	const gather = <A>(map: Readonly<Record<string, ReadonlyArray<A>>>) =>
		keys.flatMap((key) => (Object.prototype.hasOwnProperty.call(map, key) ? (map[key] ?? []) : []))

	// What Bark's own code here uses, taken before the page's first line or a scriptlet replaces it. Each
	// scriptlet that wraps a function wraps the one there as it runs, so two rules of a kind both apply.
	const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf } = Object
	/** The properties `along` watches until the page sets them, by object and name, with what each waits for. */
	const watching = new WeakMap<PageObject, Map<string, Array<(value: PageObject) => void>>>()
	const nativeTimeout = window.setTimeout
	const nativeListen = EventTarget.prototype.addEventListener
	const listen = (target: EventTarget, event: string, listener: () => void) =>
		nativeListen.call(target, event, listener, { once: true })

	/**
	 * A needle as lists write it: `/regex/flags`, or text the value includes; a scriptlet's may start with
	 * `!` to match what does not. An empty one matches all.
	 */
	const needle = (text: string | undefined, negatable = true) => {
		const whole = text ?? ""
		const negated = negatable && whole.startsWith("!")
		const source = negated ? whole.slice(1) : whole
		const regex = /^\/(.+)\/([gimsu]*)$/.exec(source)
		let test = (value: string) => source === "" || value.includes(source)
		if (regex !== null) {
			try {
				const pattern = new RegExp(regex[1] ?? "", (regex[2] ?? "").replace("g", ""))
				test = (value) => pattern.test(value)
			} catch {
				// A pattern the engine cannot read matches nothing, negated or not.
				return () => false
			}
		}
		return (value: string) => test(value) !== negated
	}

	/** The values `set-constant` gives, by the names lists use for them, each made fresh for each use. */
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const named = new Map<string, () => unknown>([
		["undefined", () => undefined],
		["null", () => null],
		["true", () => true],
		["false", () => false],
		["", () => ""],
		["emptyStr", () => ""],
		["noopFunc", () => () => {}],
		["trueFunc", () => () => true],
		["falseFunc", () => () => false],
		["emptyArr", () => []],
		["emptyObj", () => ({})],
		["[]", () => []],
		["{}", () => ({})],
	])
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const constant = (text: string): unknown => {
		const make = named.get(text)
		if (make !== undefined) return make()
		if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
		return undefined
	}

	/**
	 * Calls `reached` with each object on the way along `chain` (`a.b.c`) and its last name, as the page
	 * makes them: a property not there yet is watched until the page sets it.
	 */
	const along = (owner: PageObject, chain: string, reached: (owner: PageObject, name: string) => void) => {
		const dot = chain.indexOf(".")
		if (dot < 0) return reached(owner, chain)
		const name = chain.slice(0, dot)
		const rest = chain.slice(dot + 1)
		const record = owner as Record<string, unknown>
		const current = record[name]
		if (current !== null && (typeof current === "object" || typeof current === "function")) {
			along(current, rest, reached)
			return
		}
		const next = (value: PageObject) => along(value, rest, reached)
		// Two rules on one property not set yet (`a.b`, `a.c`) share its watch, so neither undoes the other.
		const waiting = watching.get(owner)?.get(name)
		if (waiting !== undefined) {
			waiting.push(next)
			return
		}
		const each = [next]
		let value = current
		try {
			defineProperty(owner, name, {
				configurable: true,
				enumerable: true,
				get: () => value,
				set: (set: unknown) => {
					value = set
					if (set !== null && (typeof set === "object" || typeof set === "function"))
						for (const go of each) go(set)
				},
			})
			const names = watching.get(owner) ?? new Map<string, Array<(value: PageObject) => void>>()
			names.set(name, each)
			watching.set(owner, names)
		} catch {}
	}

	/** Deletes every property `path` names in `value`: `a.b`, with `[]` or `*` for any element or key. */
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const prune = (value: unknown, path: string): boolean => {
		const [first, ...rest] = path.split(".")
		if (first === undefined || value === null || typeof value !== "object") return false
		const record = value as Record<string, unknown>
		const names = first === "[]" || first === "*" ? Object.keys(record) : [first]
		let pruned = false
		for (const name of names) {
			if (!(name in record)) continue
			if (rest.length === 0) {
				delete record[name]
				pruned = true
			} else if (prune(record[name], rest.join("."))) pruned = true
		}
		return pruned
	}
	/** Whether `value` has everything `path` names, for `json-prune`'s required props. */
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const has = (value: unknown, path: string): boolean => {
		const [first, ...rest] = path.split(".")
		if (first === undefined || value === null || typeof value !== "object") return false
		const record = value as Record<string, unknown>
		const names = first === "[]" || first === "*" ? Object.keys(record) : [first]
		return names.some(
			(name) => name in record && (rest.length === 0 || has(record[name], rest.join("."))),
		)
	}
	// BOUNDARY: a value of the page's own (its JSON, a property it sets), as the page shaped it.
	const pruneAll = (value: unknown, paths: string, required: string): unknown => {
		if (paths === "" || (required !== "" && !required.split(/\s+/).every((path) => has(value, path))))
			return value
		for (const path of paths.split(/\s+/)) prune(value, path)
		return value
	}

	/** Runs `work` once the document has its elements, and again as the page adds more. */
	const onElements = (work: () => void) => {
		const run = () => {
			try {
				work()
			} catch {}
		}
		let queued = false
		const observer = new MutationObserver((records) => {
			// Bark's own mark on an element it looks beside (`data-bark-step`) changes nothing of the page's.
			if (queued || records.every((record) => record.attributeName === "data-bark-step")) return
			queued = true
			nativeTimeout(() => {
				queued = false
				run()
			}, 50)
		})
		const start = () => {
			run()
			observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true })
		}
		if (document.readyState === "loading") listen(document, "DOMContentLoaded", start)
		else start()
	}

	const abort = () => {
		throw new ReferenceError("Blocked by Bark")
	}

	const scriptlets = new Map<string, (...args: ReadonlyArray<string>) => void>(
		Object.entries({
			"set-constant": (chain = "", value = "") => {
				const replacement = constant(value)
				along(window, chain, (owner, name) => {
					try {
						defineProperty(owner, name, {
							configurable: false,
							get: () => replacement,
							set: () => {},
						})
					} catch {}
				})
			},
			"abort-on-property-read": (chain = "") =>
				along(window, chain, (owner, name) => {
					try {
						defineProperty(owner, name, { configurable: false, get: abort, set: () => {} })
					} catch {}
				}),
			"abort-on-property-write": (chain = "") =>
				along(window, chain, (owner, name) => {
					try {
						defineProperty(owner, name, { configurable: false, get: () => undefined, set: abort })
					} catch {}
				}),
			"abort-current-script": (chain = "", search = "") => {
				const matches = needle(search)
				along(window, chain, (owner, name) => {
					// The accessor may be the prototype's (`document.cookie`): the page's own still works through it.
					let holder: PageObject | null = owner
					let descriptor = getOwnPropertyDescriptor(owner, name)
					while (descriptor === undefined && holder !== null) {
						holder = getPrototypeOf(holder)
						if (holder !== null) descriptor = getOwnPropertyDescriptor(holder, name)
					}
					let value =
						descriptor?.get === undefined ? (owner as Record<string, unknown>)[name] : undefined
					const check = () => {
						const script = document.currentScript
						if (
							script instanceof HTMLScriptElement &&
							matches(script.src || (script.textContent ?? ""))
						)
							abort()
					}
					try {
						defineProperty(owner, name, {
							configurable: true,
							// The object read through, which is not `owner` when the rule names a prototype.
							get(this: unknown) {
								check()
								return descriptor?.get === undefined ? value : descriptor.get.call(this)
							},
							set(this: unknown, next: unknown) {
								check()
								if (descriptor?.set !== undefined) descriptor.set.call(this, next)
								else value = next
							},
						})
					} catch {}
				})
			},
			"json-prune": (paths = "", required = "") => {
				const parse = JSON.parse
				JSON.parse = function (
					this: unknown,
					text: string,
					reviver?: (key: string, value: unknown) => unknown,
				) {
					return pruneAll(parse.call(JSON, text, reviver), paths, required)
				} as typeof JSON.parse
				const json = Response.prototype.json
				Response.prototype.json = function (this: Response) {
					return json.call(this).then((value: unknown) => pruneAll(value, paths, required))
				}
			},
			"no-setTimeout-if": (search = "", delay = "") => {
				const matches = needle(search)
				const timeout = window.setTimeout
				window.setTimeout = function (
					handler: TimerHandler,
					wait?: number,
					...rest: ReadonlyArray<unknown>
				) {
					if (matches(String(handler)) && (delay === "" || String(wait) === delay))
						return timeout(() => {}, wait)
					return timeout(handler, wait, ...rest)
				} as typeof window.setTimeout
			},
			"no-setInterval-if": (search = "", delay = "") => {
				const matches = needle(search)
				const interval = window.setInterval
				window.setInterval = function (
					handler: TimerHandler,
					wait?: number,
					...rest: ReadonlyArray<unknown>
				) {
					if (matches(String(handler)) && (delay === "" || String(wait) === delay))
						return interval(() => {}, 2_147_483_647)
					return interval(handler, wait, ...rest)
				} as typeof window.setInterval
			},
			"addEventListener-defuser": (type = "", search = "") => {
				const typeMatches = needle(type)
				const matches = needle(search)
				const add = EventTarget.prototype.addEventListener
				EventTarget.prototype.addEventListener = function (
					this: EventTarget,
					event: string,
					listener: EventListenerOrEventListenerObject | null,
					options?: boolean | AddEventListenerOptions,
				) {
					if (typeMatches(event) && matches(String(listener))) return
					add.call(this, event, listener, options)
				}
			},
			"no-fetch-if": (search = "") => {
				const matches = needle(search)
				const fetch = window.fetch
				window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
					const url = input instanceof Request ? input.url : String(input)
					if (matches(url)) return Promise.resolve(new Response("", { status: 200 }))
					return fetch.call(window, input, init)
				} as typeof window.fetch
			},
			"remove-attr": (names = "", selector = "") => {
				const attributes = names.split("|").filter((name) => name !== "")
				const target = selector === "" ? attributes.map((name) => `[${name}]`).join(",") : selector
				onElements(() => {
					for (const element of document.querySelectorAll(target))
						for (const name of attributes) element.removeAttribute(name)
				})
			},
			"remove-class": (names = "", selector = "") => {
				const classes = names.split("|").filter((name) => name !== "")
				const target = selector === "" ? classes.map((name) => `.${name}`).join(",") : selector
				onElements(() => {
					for (const element of document.querySelectorAll(target))
						element.classList.remove(...classes)
				})
			},
		}),
	)
	const aliases = new Map<string, string>(
		Object.entries({
			set: "set-constant",
			aopr: "abort-on-property-read",
			aopw: "abort-on-property-write",
			acs: "abort-current-script",
			acis: "abort-current-script",
			nostif: "no-setTimeout-if",
			"setTimeout-defuser": "no-setTimeout-if",
			nosiif: "no-setInterval-if",
			"setInterval-defuser": "no-setInterval-if",
			aeld: "addEventListener-defuser",
			"prevent-addEventListener": "addEventListener-defuser",
			"prevent-fetch": "no-fetch-if",
			ra: "remove-attr",
			rc: "remove-class",
		}),
	)
	for (const [name, ...args] of gather(table.j)) {
		const run = scriptlets.get(aliases.get(name) ?? name)
		if (run === undefined) continue
		try {
			run(...args)
		} catch {}
	}

	// Hiding: one rule each, so a selector the engine cannot read costs that rule alone.
	const shown = new Set(gather(table.x))
	const selectors = [...table.g, ...gather(table.h)].filter((selector) => !shown.has(selector))
	if (selectors.length > 0) {
		const sheet = new CSSStyleSheet()
		for (const selector of selectors) {
			try {
				sheet.insertRule(`${selector}{display:none!important}`, sheet.cssRules.length)
			} catch {}
		}
		const adopt = () => {
			if (!document.adoptedStyleSheets.includes(sheet))
				document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
		}
		adopt()
		listen(document, "DOMContentLoaded", adopt)
	}

	// Procedural hiding: a base selector, then operators, each narrowing or moving what it picked.
	const procedural = gather(table.q)
	if (procedural.length === 0) return
	const OPERATORS =
		/:(has-text|contains|-abp-contains|-abp-has|has|upward|nth-ancestor|min-text-length|matches-css|xpath|remove|style)\(/
	type Step = readonly [operator: string, argument: string]
	/** `div.a:has-text(Ad):upward(2)` → `div.a`, `[["has-text", "Ad"], ["upward", "2"]]`. */
	const compile = (text: string): { readonly base: string; readonly steps: ReadonlyArray<Step> } | null => {
		let rest = text
		const first = OPERATORS.exec(rest)
		const base = first === null ? rest : rest.slice(0, first.index)
		rest = first === null ? "" : rest.slice(first.index)
		const steps: Step[] = []
		while (rest !== "") {
			const found = OPERATORS.exec(rest)
			if (found === null || found.index !== 0) {
				const next = OPERATORS.exec(rest.slice(1))
				const plain = next === null ? rest : rest.slice(0, next.index + 1)
				steps.push(["css", plain])
				rest = rest.slice(plain.length)
				continue
			}
			let depth = 0
			let end = found[0].length - 1
			for (; end < rest.length; end++) {
				if (rest[end] === "(") depth++
				else if (rest[end] === ")" && --depth === 0) break
			}
			if (depth !== 0) return null
			steps.push([found[1] ?? "", rest.slice(found[0].length, end)])
			rest = rest.slice(end + 1)
		}
		// An `:xpath` with no selector before it looks from the root, not from every element.
		const empty = base.trim() === ""
		return { base: empty ? (steps[0]?.[0] === "xpath" ? ":root" : "*") : base, steps }
	}
	const select = (elements: ReadonlyArray<Element>, [operator, argument]: Step): ReadonlyArray<Element> => {
		if (operator === "has-text" || operator === "contains" || operator === "-abp-contains") {
			const matches = needle(argument.replace(/^(['"])(.*)\1$/s, "$2"), false)
			return elements.filter((element) => matches(element.textContent ?? ""))
		}
		if (operator === "has" || operator === "-abp-has")
			return elements.filter((element) => {
				try {
					return (
						element.querySelector(argument.startsWith(">") ? `:scope ${argument}` : argument) !==
						null
					)
				} catch {
					return false
				}
			})
		if (operator === "upward" || operator === "nth-ancestor") {
			const count = Number(argument)
			return elements.flatMap((element) => {
				if (Number.isInteger(count) && count > 0) {
					let at: Element | null = element
					for (let step = 0; step < count && at !== null; step++) at = at.parentElement
					return at === null ? [] : [at]
				}
				try {
					const found = element.parentElement?.closest(argument)
					return found === null || found === undefined ? [] : [found]
				} catch {
					return []
				}
			})
		}
		if (operator === "min-text-length")
			return elements.filter((element) => (element.textContent ?? "").length >= Number(argument))
		if (operator === "matches-css") {
			const [property = "", value = ""] = argument.split(/:\s*(.*)/s)
			const matches = needle(value.trim())
			return elements.filter((element) =>
				matches(getComputedStyle(element).getPropertyValue(property.trim())),
			)
		}
		if (operator === "xpath")
			return elements.flatMap((element) => {
				try {
					const found = document.evaluate(
						argument,
						element,
						null,
						XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
					)
					return Array.from({ length: found.snapshotLength }, (_, index) =>
						found.snapshotItem(index),
					).filter((node): node is Element => node instanceof Element)
				} catch {
					return []
				}
			})
		if (operator === "css")
			return elements.flatMap((element) => {
				try {
					// After a combinator it looks inside or beside what was picked; otherwise it narrows it.
					if (!/^\s|^[>+~]/.test(argument)) return element.matches(argument) ? [element] : []
					element.setAttribute("data-bark-step", "")
					try {
						return [...document.querySelectorAll(`[data-bark-step]${argument}`)]
					} finally {
						element.removeAttribute("data-bark-step")
					}
				} catch {
					return []
				}
			})
		return elements
	}
	const rules = procedural.flatMap((text) => {
		const compiled = compile(text)
		// Each rule keeps what it did, so two rules on one element (two `:style`s) both apply.
		return compiled === null ? [] : [{ ...compiled, hidden: new WeakSet<Element>() }]
	})
	onElements(() => {
		for (const { base, steps, hidden } of rules) {
			let elements: ReadonlyArray<Element>
			try {
				elements = [...document.querySelectorAll(base)]
			} catch {
				continue
			}
			const action = steps.at(-1)
			const narrowing = action?.[0] === "remove" || action?.[0] === "style" ? steps.slice(0, -1) : steps
			for (const step of narrowing) elements = select(elements, step)
			for (const element of elements) {
				if (action?.[0] === "remove") element.remove()
				else if (hidden.has(element) || !(element instanceof HTMLElement)) continue
				else if (action?.[0] === "style") {
					// `:style(…)` gives the element the rule's own declarations, in place of hiding it.
					hidden.add(element)
					element.style.cssText = `${element.style.cssText};${action[1]}`
				} else {
					hidden.add(element)
					element.style.setProperty("display", "none", "important")
				}
			}
		}
	})
}

const recordOf = <A>(map: ReadonlyMap<string, ReadonlyArray<A>>) => Object.fromEntries(map)

/**
 * The page script for the lists, with the sites paused; empty when the lists do nothing in a page, so a
 * domain list alone costs a page nothing.
 */
export const blockingScript = (list: FilterList, paused: ReadonlyArray<string>): string => {
	if (
		list.hidden.length === 0 &&
		list.hiddenOn.size === 0 &&
		list.scriptlets.size === 0 &&
		list.procedural.size === 0
	)
		return ""
	// What every site keeps (`#@#`, under `*`) is hidden nowhere, by a rule for every site or for one.
	const everywhere = new Set(list.shownOn.get("*"))
	const kept = (selectors: ReadonlyArray<string>) =>
		selectors.filter((selector) => !everywhere.has(selector))
	const table: BlockingTable = {
		p: paused,
		g: kept(list.hidden),
		h: Object.fromEntries([...list.hiddenOn].map(([site, selectors]) => [site, kept(selectors)])),
		x: Object.fromEntries([...list.shownOn].filter(([site]) => site !== "*")),
		j: recordOf(list.scriptlets),
		q: recordOf(list.procedural),
	}
	return `(${installBlocking.toString()})()(${JSON.stringify(table)})`
}
