import { UI, Schema, UiSchema, Mod, Stream, Subscription } from "@bark/mod-ui"

const Message = UiSchema.TaggedEnum({
	Forecast: { temperature: Schema.NullOr(Schema.Finite), wind: Schema.String },
	ChangedUnits: {},
})
const Weather = UI.component({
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
		const value =
			temperature === null ? "—" : Math.round(fahrenheit ? temperature * 1.8 + 32 : temperature)
		return h.stack.density("snug").children(
			h.stack
				.axis("horizontal")
				.align("center")
				.density("compact")
				.children(
					h.text
						.role("display")
						.numeric()
						.children(`${value}°${fahrenheit ? "F" : "C"}`),
					h.spacer,
					h.text.role("caption").tone("muted").children(wind),
				),
			h.divider,
			h.toggle.label("Fahrenheit").checked(fahrenheit).on("change", Message.ChangedUnits()),
		)
	},
})
Mod.screen(Weather).pipe(Mod.run)
