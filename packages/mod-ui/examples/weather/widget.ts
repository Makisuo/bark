import { Html, Schema, UiSchema, kit, Mod, Stream, Subscription } from "@bark/mod-ui"

const Message = UiSchema.TaggedEnum({
	Forecast: { temperature: Schema.NullOr(Schema.Finite), wind: Schema.String },
	ChangedUnits: {},
})
const Weather = Html.component({
	name: "LocalWeather",
	model: Schema.Struct({
		temperature: Schema.NullOr(Schema.Finite),
		wind: Schema.String,
		fahrenheit: Schema.Boolean,
	}),
	message: Message,
}).make({
	init: () => ({ temperature: null, wind: "", fahrenheit: false }),
	subscriptions: () => [
		Subscription.make(
			"forecast",
			Mod.updates.pipe(
				Stream.map(({ rows }) => {
					const temperature = Number(rows[0]?.text)
					return Message.Forecast({
						temperature: Number.isFinite(temperature) ? temperature : null,
						wind: rows[1]?.text ?? "",
					})
				}),
			),
		),
	],
	update: {
		Forecast: ($, { temperature, wind }) => $.evolve({ temperature, wind }),
		ChangedUnits: ($) => $.evolve({ fahrenheit: !$.model.fahrenheit }),
	},
	view: (h, { temperature, wind, fahrenheit }) => {
		const ui = kit(h)
		const value =
			temperature === null ? "—" : Math.round(fahrenheit ? temperature * 1.8 + 32 : temperature)
		return ui.stack.children(
			ui.row.children(
				h.output
					.style({ fontSize: "24px", fontWeight: "550", letterSpacing: "-1px" })
					.children(`${value}°${fahrenheit ? "F" : "C"}`),
				ui.spacer,
				ui.caption.children(wind),
			),
			ui.divider,
			ui.toggle("Fahrenheit", fahrenheit, Message.ChangedUnits()),
		)
	},
})
Mod.view(Weather).pipe(Mod.run)
