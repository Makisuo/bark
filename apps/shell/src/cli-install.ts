/**
 * The `bark` command line tool, which is also the MCP server for agents (`bark mcp`). A packaged Bark
 * carries it in `Contents/Resources/bark`; Install Command Line Tool links it into `/usr/local/bin`, as
 * other Mac apps install theirs, asking for an administrator's password when that folder is not the
 * user's to write.
 */
import { Context, Data, Effect, FileSystem, Layer, Match } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { dirname } from "node:path"

/** Where the command is linked, which is on the `PATH` of every Mac shell. */
export const CLI_LINK = "/usr/local/bin/bark"

/** The command that gives Claude Code Bark's tools, once `bark` is on the `PATH`. */
export const MCP_ADD_COMMAND = "claude mcp add bark -- bark mcp"

/** Why the command could not be installed, in words for the user. */
class CliInstallFailed extends Data.TaggedError("CliInstallFailed")<{ readonly message: string }> {}

/** The user cancelled the administrator's password prompt. */
class CliInstallCancelled extends Data.TaggedError("CliInstallCancelled")<{}> {}

/**
 * Why a bundled command at `binary` cannot be linked to, or `null` when it can. A Bark run from its disk
 * image, or translocated by Gatekeeper because it was never moved, is somewhere that goes away, and a
 * link to it would break.
 */
export const unlinkableReason = (binary: string): string | null => {
	if (binary.startsWith("/Volumes/"))
		return "Bark is running from its disk image. Move Bark to Applications first."
	if (binary.includes("/AppTranslocation/"))
		return "macOS is running Bark from a temporary place. Move Bark to Applications, open it from there, and try again."
	return null
}

/** What is at the link now. */
export type LinkState =
	| { readonly kind: "Missing" }
	| { readonly kind: "Linked"; readonly target: string }
	| { readonly kind: "Other" }

/** Whether `path` is the command an app carries, as Bark carries `bark`. */
const isBundledCli = (path: string) => /\.app\/Contents\/Resources\/bark$/.test(path)

/**
 * Whether the administrator's `osascript` made the link, from what it printed and what is at the link
 * afterwards. Its exit status is not read, so the link itself is the answer; AppleScript's error -128 is
 * the user cancelling the password prompt.
 */
export const adminOutcome = (
	output: string,
	after: LinkState,
	binary: string,
): "Linked" | "Cancelled" | { readonly failed: string } => {
	if (after.kind === "Linked" && after.target === binary) return "Linked"
	if (output.includes("(-128)")) return "Cancelled"
	return { failed: output.trim() === "" ? "macOS did not make the link." : output.trim() }
}

/** What to do about the link, given what is there and the binary it should point to. */
export const linkPlan = (state: LinkState, binary: string): "Done" | "Link" | "Refuse" =>
	Match.value(state).pipe(
		Match.when({ kind: "Missing" }, () => "Link" as const),
		// A link to another Bark's command, such as a copy of Bark since deleted, is replaced; a link to
		// some other tool called bark is not.
		Match.when({ kind: "Linked" }, ({ target }) =>
			target === binary
				? ("Done" as const)
				: isBundledCli(target)
					? ("Link" as const)
					: ("Refuse" as const),
		),
		Match.when({ kind: "Other" }, () => "Refuse" as const),
		Match.exhaustive,
	)

/**
 * `osascript`'s arguments for making the link as an administrator. The binary's path is passed as an
 * argument and quoted by AppleScript, so no path can break out of the shell command.
 */
export const adminLinkArgs = (binary: string): ReadonlyArray<string> => [
	"-e",
	"on run argv",
	"-e",
	`do shell script "mkdir -p ${dirname(CLI_LINK)} && ln -sfn " & quoted form of (item 1 of argv) & " ${CLI_LINK}" with prompt "Bark wants to install the bark command line tool." with administrator privileges`,
	"-e",
	"end run",
	binary,
]

export class CommandLineTool extends Context.Service<CommandLineTool>()("bark/CommandLineTool", {
	make: Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

		const linkState: Effect.Effect<LinkState> = fs.readLink(CLI_LINK).pipe(
			Effect.map((target): LinkState => ({ kind: "Linked", target })),
			Effect.catch(() =>
				fs.exists(CLI_LINK).pipe(
					Effect.map((exists): LinkState => (exists ? { kind: "Other" } : { kind: "Missing" })),
					Effect.orElseSucceed((): LinkState => ({ kind: "Other" })),
				),
			),
		)

		/** Links it as the user, which works when `/usr/local/bin` is theirs to write. */
		const linkAsUser = (binary: string, state: LinkState) =>
			Effect.gen(function* () {
				if (state.kind === "Linked") yield* fs.remove(CLI_LINK)
				yield* fs.symlink(binary, CLI_LINK)
			})

		/** Links it as an administrator, after macOS asks for the password. */
		const linkAsAdmin = (binary: string) =>
			Effect.gen(function* () {
				const output = yield* spawner
					.string(ChildProcess.make("osascript", [...adminLinkArgs(binary)]), {
						includeStderr: true,
					})
					.pipe(Effect.catch((error) => Effect.succeed(String(error))))
				const outcome = adminOutcome(output, yield* linkState, binary)
				if (outcome === "Cancelled") return yield* new CliInstallCancelled()
				if (outcome !== "Linked")
					return yield* new CliInstallFailed({
						message: `macOS did not make the link: ${outcome.failed}`,
					})
			})

		/** Links `binary` (the bundled `bark`) at `CLI_LINK`. */
		const install = Effect.fn("CommandLineTool.install")(function* (binary: string) {
			const reason = unlinkableReason(binary)
			if (reason !== null) return yield* new CliInstallFailed({ message: reason })
			if (!(yield* fs.exists(binary).pipe(Effect.orElseSucceed(() => false))))
				return yield* new CliInstallFailed({
					message: "This copy of Bark does not include the bark command.",
				})
			const state = yield* linkState
			const plan = linkPlan(state, binary)
			if (plan === "Done") return
			if (plan === "Refuse")
				return yield* new CliInstallFailed({
					message: `Something else is already installed at ${CLI_LINK}. Remove it and try again.`,
				})
			yield* linkAsUser(binary, state).pipe(Effect.catch(() => linkAsAdmin(binary)))
		})

		return { install } as const
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(NodeServices.layer))
}
