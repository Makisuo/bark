#!/usr/bin/env bun
/**
 * `bark`: drives a running Bark from the command line, and `bark mcp` serves the same requests to MCP
 * agents. Every request in `ControlRpcs` has a command here; `COMMAND_FOR` is keyed by request so a new
 * request does not compile without one. The commands themselves are in `commands/`, a file to a group.
 *
 *     bark open example.com        bark snapshot -i       bark click @e12
 *     bark fill @e3 "hello" --submit                      bark screenshot -o page.png
 *     bark shot example.com --frame browser --background aurora -o launch.png
 */
import { type ControlTag } from "@bark/control"
import { Console, Effect, Layer, Logger, Result } from "effect"
import { Command, Flag } from "effect/cli"
import { resolveProfile } from "./client.ts"
import { launch } from "./launch.ts"
import { mcpLayer, parseCaps } from "./mcp.ts"
import { VERSION } from "./version.ts"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { bark } from "./commands/shared.ts"
import { stateCommands } from "./commands/state.ts"
import { tabCommands } from "./commands/tabs.ts"
import { browserCommands } from "./commands/browser.ts"
import { extensionCommands } from "./commands/extensions.ts"
import { modCommands } from "./commands/mods.ts"
import { boostCommands } from "./commands/boosts.ts"
import { pageCommands } from "./commands/page.ts"
import { shotCommands } from "./commands/shots.ts"
import { codeCommands } from "./commands/code.ts"
import { skillsCommand } from "./commands/skills.ts"

/** One command per request: the CLI half of the contract `COMMANDS` is for MCP. */
const COMMAND_FOR = {
	...stateCommands,
	...tabCommands,
	...browserCommands,
	...extensionCommands,
	...modCommands,
	...boostCommands,
	...pageCommands,
	...shotCommands,
	...codeCommands,
} satisfies { readonly [Tag in ControlTag]: unknown }

const mcp = Command.make(
	"mcp",
	{
		caps: Flag.String("caps").pipe(
			Flag.withDescription("Tool groups besides core, comma separated: manage, eval, or all"),
			Flag.withDefault(""),
		),
		code: Flag.Boolean("code").pipe(
			Flag.withDescription(
				"Code mode: only run_code, screenshot_devices and screenshot_styled, one script per task",
			),
			Flag.withDefault(false),
		),
	},
	({ caps, code }) =>
		Effect.gen(function* () {
			const root = yield* bark
			const groups = parseCaps(caps)
			if (Result.isFailure(groups)) {
				yield* Console.error(groups.failure)
				process.exitCode = 1
				return
			}
			return yield* Layer.launch(mcpLayer(resolveProfile(root.profile), groups.success, code)).pipe(
				Effect.orDie,
				// stdout carries the protocol, so logs go to stderr.
				Effect.provide(Logger.layer([Logger.withConsoleError(Logger.formatSimple)])),
			)
		}),
).pipe(Command.withDescription("Serve these commands as MCP tools on stdio"))

const launchCommand = Command.make(
	"launch",
	{
		window: Flag.Literals("window", ["background", "hidden", "normal"]).pipe(
			Flag.withDescription("background: behind other apps, no focus (default); hidden: never shown"),
			Flag.withDefault("background"),
		),
		app: Flag.String("app").pipe(
			Flag.withDescription(
				"The Bark app to start (default: BARK_APP, this workspace, /Applications/Bark.app)",
			),
			Flag.optional,
		),
	},
	({ window, app }) =>
		Effect.gen(function* () {
			const root = yield* bark
			yield* Console.log(yield* launch(root.profile, resolveProfile(root.profile), window, app))
		}),
).pipe(Command.withDescription("Start Bark and wait for its control socket"))

const cli = bark.pipe(
	Command.withSubcommands([...Object.values(COMMAND_FOR), mcp, launchCommand, skillsCommand]),
)

Command.run(cli, { version: VERSION }).pipe(
	Effect.catchTag("ControlError", (error) =>
		Console.error(`${error.reason}: ${error.message}`).pipe(
			Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
		),
	),
	Effect.provide(NodeServices.layer),
	NodeRuntime.runMain,
)
