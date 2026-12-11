import type { UpdateState } from "@bark/protocol"
import { Context, Layer } from "effect"
export class Updater extends Context.Service<
	Updater,
	{
		readonly state: () => UpdateState
		readonly check: () => void
		readonly restart: () => void
		readonly onChange: (listener: () => void) => () => void
	}
>()("bark/Updater") {
	static readonly development = Layer.succeed(Updater, {
		state: () => ({ version: "dev", status: { _tag: "Idle" }, manual: false }),
		check: () => {},
		restart: () => {},
		onChange: () => () => {},
	})
}
