/** The browser's state, once or as it changes. */
import { Console, Effect, Stream } from "effect"
import { Command } from "effect/cli"
import { run, print } from "./shared.ts"

export const stateCommands = {
	state: Command.make("state", {}, () =>
		run((client) => client("state", {})).pipe(
			Effect.flatMap((state) =>
				print(state, () => {
					const groupOf = new Map(
						state.groups.flatMap((group) => group.tabs.map((id) => [id, group] as const)),
					)
					return [
						`${state.tabs.length} tabs, agent control ${state.agent.enabled ? "on" : "off"}, ${state.agent.clients} connected`,
						...state.tabs.map((tab) => {
							const group = groupOf.get(tab.id)
							return `${tab.id === state.activeTabId ? "*" : " "} ${tab.id.padEnd(5)} ${tab.zone.padEnd(8)} ${tab.title || "(untitled)"} — ${tab.url}${group === undefined ? "" : `  [${group.name} ${group.id}]`}`
						}),
					].join("\n")
				}),
			),
		),
	).pipe(
		Command.withAlias("tabs"),
		Command.withDescription("List the tabs (* is the active one, [name id] its group)"),
	),

	watch: Command.make("watch", {}, () =>
		run((client) =>
			client("watch", {}).pipe(
				Stream.runForEach((state) =>
					Console.log(
						JSON.stringify({
							activeTabId: state.activeTabId,
							tabs: state.tabs.map(({ id, url, title, loading }) => ({
								id,
								url,
								title,
								loading,
							})),
							agent: state.agent,
						}),
					),
				),
			),
		),
	).pipe(Command.withDescription("Print the browser's state as JSON on every change")),
}
