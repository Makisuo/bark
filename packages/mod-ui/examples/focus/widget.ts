import { Html, Schema, UiSchema, kit, render } from "@bark/mod-ui"

const goal = 4
const Message = UiSchema.TaggedEnum({ Completed: {}, Reset: {} })
const Focus = Html.component({
	name: "Focus",
	model: Schema.Struct({ sessions: Schema.Int }),
	message: Message,
}).make({
	init: () => ({ sessions: 0 }),
	update: {
		Completed: ($) => $.evolve({ sessions: Math.min(goal, $.model.sessions + 1) }),
		Reset: ($) => $.evolve({ sessions: 0 }),
	},
	view: (h, { sessions }) => {
		const ui = kit(h)
		const done = sessions === goal
		return ui.stack.children(
			ui.row.children(
				ui.title.children(done ? "Goal reached" : "Focus sessions"),
				ui.spacer,
				ui.badge.attr("aria-live", "polite").children(`${sessions} / ${goal}`),
			),
			ui.progress("Sessions completed", sessions / goal),
			ui.row.children(
				ui.primary
					.style({ flex: "1" })
					.disabled(done)
					.on("click", Message.Completed())
					.children(done ? "All done" : "Log session"),
				ui.button
					.disabled(sessions === 0)
					.on("click", Message.Reset())
					.children("Reset"),
			),
		)
	},
})
render(Focus)
