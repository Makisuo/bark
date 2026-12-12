import type { Html } from "@effect/ui/html"

export interface WidgetData {
	readonly shared: unknown
	readonly status: "Loading" | "Ready" | "Failed"
	readonly rows: ReadonlyArray<{ readonly text: string; readonly url: string | null }>
}

/** Builders retain the component's message type and accept normal Effect UI attributes and children. */
export const kit = <Msg>(h: Html.H<Msg>) => ({
	list: h.div.class("bk-list").attr("role", "list"),
	item: h.div.class("bk-item").attr("role", "listitem"),
	compact: h.button.class("bk-compact"),
	shortcut: h.kbd.class("bk-key"),
	actions: (
		primary: { label: string; message: Msg; disabled?: boolean },
		more: ReadonlyArray<{ label: string; message: Msg; disabled?: boolean }> = [],
	) =>
		h.div.class("bk-actions").children(
			h.button
				.class("bk-button", "bk-primary")
				.attr("data-bk-primary", "")
				.disabled(primary.disabled ?? false)
				.on("click", primary.message)
				.children(primary.label, h.kbd.class("bk-key").children("↵")),
			more.length > 0 &&
				h.details.class("bk-more").children(
					h.summary.children(
						"Actions",
						h.kbd
							.class("bk-key")
							.children(navigator.platform.startsWith("Mac") ? "⌘ K" : "Ctrl K"),
					),
					h.div.class("bk-menu").children(
						more.map((action) =>
							h.button
								.disabled(action.disabled ?? false)
								.on("click", action.message)
								.children(action.label),
						),
					),
				),
		),
	stack: h.div.class("bk-stack"),
	row: h.div.class("bk-row"),
	card: h.div.class("bk-card"),
	title: h.strong.class("bk-title"),
	caption: h.span.class("bk-caption"),
	badge: h.span.class("bk-badge"),
	spacer: h.span.class("bk-spacer"),
	divider: h.hr.class("bk-divider"),
	field: h.input.class("bk-field"),
	button: h.button.class("bk-button"),
	primary: h.button.class("bk-button", "bk-primary"),
	toggle: (label: string, checked: boolean, message: Msg) =>
		h.button
			.class("bk-switch")
			.attrs({ role: "switch", "aria-label": label, "aria-checked": checked ? "true" : "false" })
			.on("click", message)
			.children(h.span.children(label), h.span.class("bk-track")),
	progress: (label: string, fraction: number) => {
		const percent = Number.isFinite(fraction) ? Math.min(100, Math.max(0, fraction * 100)) : 0
		return h.div
			.class("bk-progress")
			.attrs({ role: "progressbar", "aria-label": label, "aria-valuenow": String(Math.round(percent)) })
			.children(h.div.style({ width: `${percent}%` }))
	},
})
