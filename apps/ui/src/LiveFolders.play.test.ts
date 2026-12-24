import type { LiveFolderItem } from "@bark/protocol"
import { Locator } from "@effect/ui/testing"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Effect, Layer } from "effect"
import { expect, it } from "vitest"
import { GitHub } from "../../shell/src/github.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const item: LiveFolderItem = {
	title: "Review onboarding",
	number: 12,
	draft: false,
	failing: false,
	role: "Author",
	repository: "acme/app",
	url: "https://github.com/acme/app/pull/12",
}
const gitHub = Layer.succeed(GitHub, {
	pullRequests: Effect.succeed([item]),
	lookAgain: Effect.succeed(false),
})

const row = button(/Review onboarding/)
const folder = Locator.inside(Locator.attr("class", "profile-pane active"), button("Pull Requests"))

it("reuses a pull request tab and keeps its folder collapsed only in the owning profile", () =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				const personal = browser.state().activeProfileId
				yield* app.click(button("New"))
				yield* publish
				yield* play.click(HtmlLocator.role("menuitem", { name: /New Pull Requests Folder/ }))
				yield* publishUntil("pull requests", () => browser.state().liveFolders[0]?.status === "Ready")
				yield* app.click(row)
				yield* publish
				const id = browser.activeTabId()
				expect(browser.state().tabs.find((t) => t.id === id)?.url).toBe(item.url)
				yield* app.expect(row).toHaveAttribute("aria-current", "page")
				browser.openTab("https://other.example/", true, "Today")
				yield* publish
				yield* app.click(row)
				yield* publish
				expect(browser.activeTabId()).toBe(id)
				expect(browser.state().tabs.filter((t) => t.url === item.url)).toHaveLength(1)
				yield* app.click(folder)
				yield* publish
				yield* app.expect(row).toBeAbsent()
				expect(browser.state().liveFolders).toMatchObject([{ profile: personal, collapsed: true }])
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("another profile", () => browser.state().activeProfileId !== personal)
				yield* app.expect(folder).toBeAbsent()
				browser.run({ _tag: "SelectProfile", id: personal })
				yield* publish
				yield* app.expect(folder).toHaveAttribute("aria-expanded", "false")
			}),
		"Memory",
		{
			services: { gitHub },
			afterRestart: ({ app }, browser) =>
				Effect.gen(function* () {
					yield* publishUntil(
						"refresh after restart",
						() => browser.state().liveFolders[0]?.status === "Ready",
					)
					yield* app.expect(folder).toHaveAttribute("aria-expanded", "false")
					yield* app.expect(row).toBeAbsent()
					yield* app.click(folder)
					yield* publish
					yield* app.expect(row).toExist()
				}),
		},
	))

it("says which of your pull requests has checks that fail", () =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				yield* app.click(button("New"))
				yield* publish
				yield* play.click(HtmlLocator.role("menuitem", { name: /New Pull Requests Folder/ }))
				yield* publishUntil("pull requests", () => browser.state().liveFolders[0]?.status === "Ready")
				yield* app.expect(row).toHaveAttribute("title", "acme/app #12 · checks failing")
			}),
		"Memory",
		{
			services: {
				gitHub: Layer.succeed(GitHub, {
					pullRequests: Effect.succeed([{ ...item, failing: true }]),
					lookAgain: Effect.succeed(false),
				}),
			},
		},
	))
