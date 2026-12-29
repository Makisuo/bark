import { Renderer } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { TestHost } from "@effect/ui/testing"
import { ElementCommands } from "@mapletechlabs/tessera"
import { Context, Effect, Layer } from "effect"
import { wrapHost } from "./host.ts"

/**
 * `TestHost` with its host wrapped for Tessera, so a Tessera screen (the palette) draws the parts it draws
 * on Rune (`tessera/`). `HtmlPlay` renders with `TestHost`'s own host, so that is the one wrapped.
 */
export const tesseraTestHost = (flush?: TestHost.Flush) =>
	Layer.effectContext(
		Effect.gen(function* () {
			const context = yield* Layer.build(TestHost.layer({ flush }))
			const test = Context.get(context, TestHost.TestHost)
			const { host, commands } = wrapHost(test.host, yield* Html.Host)
			// SAFETY: `wrapHost` spreads the host it wraps, so the test host's own members (its commits, mounts
			// and commit listeners) are still there.
			const wrapped = host as typeof test.host
			return context.pipe(
				Context.add(TestHost.TestHost, { ...test, host: wrapped }),
				Context.add(Renderer.Renderer, { host: wrapped }),
				Context.add(ElementCommands, commands),
			)
		}),
	)
