import { Html, Schema, UiSchema, kit, Effect, Layer, Mod } from "@bark/mod-ui"

const goal = 4
const Count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: goal }))
const Sessions = Mod.state(Count, 0)
const Message = UiSchema.TaggedEnum({
	Received: { count: Count },
	SetCount: { count: Count },
	WriteFailed: {},
})
const Focus = Html.component({
	name: "Focus",
	props: Schema.Struct({ route: Mod.Route, initial: Count }),
	model: Schema.Struct({ sessions: Count, failed: Schema.Boolean }),
	message: Message,
}).make({
	init: ($) => ({ sessions: $.props.initial, failed: false }),
	subscriptions: () => [Sessions.subscribe((count) => Message.Received({ count }))],
	update: {
		Received: ($, { count }) => $.evolve({ sessions: count, failed: false }),
		SetCount: ($, { count }) => $.run(Sessions.write(count, () => Message.WriteFailed())),
		WriteFailed: ($) => $.evolve({ failed: true }),
	},
	view: (h, { sessions, failed }) => {
		const { surface } = h.props.route
		const ui = kit(h)
		const done = sessions === goal
		const count = `${sessions} / ${goal}`
		const log = Message.SetCount({ count: Math.min(goal, sessions + 1) })
		const reset = Message.SetCount({ count: 0 })
		const label = failed ? "Try again" : done ? "All done" : "Log session"
		if (surface === "toolbar" || surface === "littleArc")
			return ui.compact
				.attrs({
					"aria-label": `Log focus session, ${count}`,
					title: failed ? "Could not save. Try again" : done ? "Goal reached" : "Log focus session",
				})
				.disabled(done)
				.on("click", log)
				.children(count)
		const header = ui.row.children(
			ui.title.children(failed ? "Could not save" : done ? "Goal reached" : "Focus sessions"),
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
Mod.view(Focus, Effect.all({ route: Mod.route, initial: Sessions.get })).pipe(
	Layer.provide(Sessions.layer),
	Mod.run,
)
