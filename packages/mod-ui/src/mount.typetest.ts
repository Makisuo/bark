/** Compile the author-facing forms without evaluating the widget shim outside its helper. */
import { screen } from "@mapletechlabs/tessera"
import type { Layer as EffectLayer } from "effect"
import { expectTypeOf } from "vitest"
import { Html, Mod, Schema, UI, UiSchema, type Host, type MissingView } from "./index.ts"

const options = {
	name: "Indicator",
	model: Schema.Struct({ count: Schema.Int }),
	message: UiSchema.TaggedEnum({ Add: {} }),
}
const Button = UI.subset(["button"])(options).make({
	init: () => ({ count: 0 }),
	update: { Add: ($) => $.evolve({ count: (n) => n + 1 }) },
	view: (h) => h.button.label("Search").icon("search").iconOnly(),
})
const Web = Html.component(options).make({
	init: () => ({ count: 0 }),
	update: { Add: ($) => $.evolve({ count: (n) => n + 1 }) },
	view: (h, model) => h.div.children(String(model.count)),
})
const Primitives = screen(options).make({
	init: () => ({ count: 0 }),
	update: { Add: ($) => $.evolve({ count: (n) => n + 1 }) },
	view: (h) => h.box,
})

Mod.routes({
	sidebar: Mod.view(Web),
	toolbar: Mod.screen(Button),
	littleArc: Mod.screen(Button),
	newTab: Mod.view(Web),
	commands: { open: Mod.screen(Button) },
	windows: { open: Mod.view(Web) },
}).pipe(Mod.run)

// @ts-expect-error A widget has no part of its own to draw a bare primitive with.
Mod.screen(Primitives)
// @ts-expect-error A mod cannot declare an unavailable builder.
UI.subset(["composer"])
// @ts-expect-error An extra route would never be selected.
Mod.routes({ sidebar: Mod.view(Web), toolbaar: Mod.screen(Button) })

interface RequiredService {
	readonly missing: true
}
declare const requiresService: EffectLayer.Layer<never, "failed", RequiredService>
const app = Mod.routes({ sidebar: Mod.screen(Button), commands: { open: requiresService } })
expectTypeOf<EffectLayer.Services<typeof app>>().toEqualTypeOf<Host | RequiredService>()
expectTypeOf<EffectLayer.Error<typeof app>>().toEqualTypeOf<MissingView | "failed">()
