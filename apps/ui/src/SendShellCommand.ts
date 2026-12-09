import { type ActionId, ShellCommand } from "@bark/protocol"
import { Command, Component } from "@effect/ui"
import { Effect } from "effect"
import { ShellBridge } from "./ShellBridge.ts"

/** Sends the shell a command. Nothing comes back: what it changed arrives as the next `BrowserState`. */
export class SendShellCommand extends Command.Service<SendShellCommand>()("shell/SendShellCommand", {
	args: { command: ShellCommand },
	success: Component.Noop,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const bridge = yield* ShellBridge
			return ({ command }) => bridge.send(command).pipe(Effect.as(Component.noop))
		}),
	)
}

export const send = (command: ShellCommand) => SendShellCommand.make({ command })

/** Runs one of the app's actions, as its menu item or shortcut would. */
export const runAction = (id: ActionId) => send(ShellCommand.cases.RunAction.make({ id }))
