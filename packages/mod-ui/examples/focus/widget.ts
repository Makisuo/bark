import { Html, Schema, UiSchema, kit, render, defineMod, surface, share, watchData } from "@bark/mod-ui"

const goal = 4
const Message = UiSchema.TaggedEnum({ Received: { count: Schema.Int }, SetCount: { count: Schema.Int } })
const Focus = Html.component({
	name: "Focus",
	model: Schema.Struct({ sessions: Schema.Int }),
	message: Message,
}).make({
	init: () => ({ sessions: 0 }),
	subscriptions: () => [
		watchData(({ shared }) =>
			Message.Received({
				count:
					typeof shared === "number" && Number.isInteger(shared) && shared >= 0 && shared <= goal
						? shared
						: 0,
			}),
		),
	],
	update: {
		Received: ($, { count }) => $.evolve({ sessions: count }),
		SetCount: ($, { count }) => $.evolve({ sessions: count }).run(share(count)),
	},
	view: (h, { sessions }) => {
		const ui = kit(h)
		const done = sessions === goal
		const count = `${sessions} / ${goal}`
		const log = Message.SetCount({ count: Math.min(goal, sessions + 1) })
		const reset = Message.SetCount({ count: 0 })
		const label = done ? "All done" : "Log session"
		if (surface === "toolbar" || surface === "littleArc")
			return ui.compact
				.attrs({
					"aria-label": `Log focus session, ${count}`,
					title: done ? "Goal reached" : "Log focus session",
				})
				.disabled(done)
				.on("click", log)
				.children(count)
		const header = ui.row.children(
			ui.title.children(done ? "Goal reached" : "Focus sessions"),
			ui.spacer,
			ui.badge.attr("aria-live", "polite").children(count),
		)
		if (surface === "newTab")
			return ui.stack.children(
				ui.row.children(
					ui.caption.children(`${sessions} of ${goal} sessions`),
					ui.spacer,
					ui.button.disabled(done).on("click", log).children(label),
				),
				ui.progress("Sessions completed", sessions / goal),
			)
		if (surface === "sidebar")
			return ui.stack.children(
				header,
				ui.progress("Sessions completed", sessions / goal),
				ui.row.children(
					ui.primary.style({ flex: "1" }).disabled(done).on("click", log).children(label),
					ui.button.disabled(!sessions).on("click", reset).children("Reset"),
				),
			)
		return ui.stack.style({ gap: "12px" }).children(
			header,
			ui.row.children(
				Array.from({ length: goal }, (_, i) =>
					ui.button
						.style({
							flex: "1",
							height: "44px",
							background: i < sessions ? "var(--text)" : "var(--key)",
							color: i < sessions ? "var(--palette)" : "var(--text-muted)",
						})
						.attrs({
							"aria-label": `Set completed sessions to ${i + 1}`,
							"aria-pressed": String(i < sessions),
						})
						.on("click", Message.SetCount({ count: i + 1 }))
						.children(i < sessions ? "✓" : String(i + 1)),
				),
			),
			ui.caption.children(done ? "Take a longer break." : "Select a session to adjust your progress."),
			ui.actions({ label: done ? "Start over" : label, message: done ? reset : log }, [
				{
					label: "Undo last session",
					message: Message.SetCount({ count: Math.max(0, sessions - 1) }),
					disabled: !sessions,
				},
				{ label: "Reset progress", message: reset, disabled: !sessions },
			]),
		)
	},
})
const start = () => render(Focus)
defineMod({ newTab: start, sidebar: start, toolbar: start, littleArc: start, commands: { sessions: start } })
