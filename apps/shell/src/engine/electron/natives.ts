/**
 * The Electron objects behind the engine's windows, views and pages, for the adapters' own use: each
 * engine object is made once for its Electron one and found again from it.
 */
import type { BaseWindow, WebContents, WebContentsView } from "electron"
import type { HostWindow, Page, View } from "../Engine.ts"

const windows = new WeakMap<HostWindow, BaseWindow>()
const hosts = new WeakMap<BaseWindow, HostWindow>()
const views = new WeakMap<View, WebContentsView>()
const viewsOf = new WeakMap<Electron.View, View>()
const contents = new WeakMap<Page, WebContents>()
const pages = new WeakMap<WebContents, Page>()

export const registerWindow = (host: HostWindow, window: BaseWindow) => {
	windows.set(host, window)
	hosts.set(window, host)
}

export const registerView = (view: View, native: WebContentsView) => {
	views.set(view, native)
	viewsOf.set(native, view)
}

export const registerPage = (page: Page, native: WebContents) => {
	contents.set(page, native)
	pages.set(native, page)
}

/** Every engine object was made with its Electron one, so a missing one is a bug. */
const known = <A>(found: A | undefined, what: string): A => {
	if (found === undefined) throw new Error(`Not an Electron ${what}`)
	return found
}

export const nativeWindow = (host: HostWindow) => known(windows.get(host), "window")
export const hostOf = (window: BaseWindow) => hosts.get(window)
export const nativeView = (view: View) => known(views.get(view), "view")
export const viewOf = (native: Electron.View) => viewsOf.get(native)
export const nativeContents = (page: Page) => known(contents.get(page), "page")
export const knownPage = (native: WebContents) => pages.get(native)
