/**
 * What the palette is narrowed to, as Arc's command bar narrows: `%` then Tab to this profile's open tabs,
 * Tab on the empty field to the browser's actions, and a site's keyword then Tab to that site's search,
 * shown as a pill in its colour before the field. Backspace on the empty field gives back what was typed
 * to get there, and Escape leaves the scope. Ported from Cra's `TabSearchScope`, `ActionSearchScope` and
 * `SiteSearch`. Pure, so it is tested without a browser.
 */
import { offeredSiteSearch, SiteSearch } from "@bark/protocol"
import { Match, Schema } from "effect"

export const PaletteScope = Schema.TaggedUnion({
	Tabs: {},
	Actions: {},
	Site: { site: SiteSearch },
})
export type PaletteScope = typeof PaletteScope.Type

/** What typed alone offers the Tabs scope. */
const TAB_SCOPE_TRIGGER = "%"

/** Whether the typed text offers the Tabs scope: `%` alone. */
export const offersTabScope = (query: string): boolean => query.trim() === TAB_SCOPE_TRIGGER

/**
 * The scope the typed text offers, which the field's end names with Tab after it, or `null`. Nothing
 * typed offers the Actions scope, which Arc takes on Tab without saying so, except beside the page
 * (`splitting`, ⌃⇧=), where actions have no place.
 */
export const offeredScope = (
	query: string,
	completionHost: string | null,
	keywords: ReadonlyArray<SiteSearch>,
	splitting = false,
): PaletteScope | null => {
	if (query === "") return splitting ? null : PaletteScope.cases.Actions.make({})
	if (offersTabScope(query)) return PaletteScope.cases.Tabs.make({})
	const site = offeredSiteSearch(query, completionHost, keywords)
	return site === null ? null : PaletteScope.cases.Site.make({ site })
}

/** What the field's end says while Tab would narrow to `scope`; the Actions scope says nothing, as in Arc. */
export const scopeHint = (scope: PaletteScope): string | null =>
	Match.valueTags(scope, {
		Tabs: () => "Search Tabs",
		Actions: () => null,
		Site: ({ site }) => `Search ${site.name}`,
	})

/** The pill's words. */
export const scopeName = (scope: PaletteScope): string =>
	Match.valueTags(scope, {
		Tabs: () => "Tabs",
		Actions: () => "Actions",
		Site: ({ site }) => site.name,
	})

/** What Backspace on the empty field gives back on leaving the scope: what was typed to enter it. */
export const textBeforeScope = (scope: PaletteScope): string =>
	Match.valueTags(scope, {
		Tabs: () => TAB_SCOPE_TRIGGER,
		Actions: () => "",
		Site: ({ site }) => site.keyword,
	})

/** The host an address completes to, which may be one of Arc's sites: `null` for none. */
export const hostOf = (url: string): string | null => {
	const host = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1]
	return host === undefined ? null : host.toLowerCase().replace(/^www\./, "")
}
