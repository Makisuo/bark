/**
 * Where a running Bark can be found. Each profile directory gets a `control.json` while Bark runs in it,
 * naming the Unix socket its control server listens on. Node-only, so it is its own entry point.
 */
import { Schema } from "effect"
import { createHash, randomBytes } from "node:crypto"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

/** What `control.json` holds. */
export const Discovery = Schema.Struct({
	socket: Schema.String,
	pid: Schema.Int,
	protocolVersion: Schema.Int,
})
export type Discovery = typeof Discovery.Type
export const DiscoveryJson = Schema.fromJsonString(Discovery)

/** Electron's `userData` for an app named Bark on each platform, as `app.getPath("userData")` gives it. */
export const defaultProfileDir = (platform: NodeJS.Platform = process.platform, home = homedir()): string =>
	platform === "darwin"
		? join(home, "Library", "Application Support", "Bark")
		: platform === "win32"
			? join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "Bark")
			: join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "Bark")

export const discoveryFile = (profileDir: string) => join(profileDir, "control.json")

/** What `agent.json` holds: whether the user turned agent control on in Settings ▸ Agents. */
export const AgentChoiceJson = Schema.fromJsonString(Schema.Struct({ enabled: Schema.Boolean }))
export const AGENT_CHOICE_FILE = "agent.json"
const decodeAgentChoice = Schema.decodeUnknownOption(AgentChoiceJson)

/** Whether agent control is on by the profile's `agent.json`: off until the user turns it on. */
export const agentControlOn = (text: string | undefined): boolean => {
	const choice = decodeAgentChoice(text)
	return choice._tag === "Some" && choice.value.enabled
}

/**
 * The directory the socket is in, which only its owner can enter. macOS refuses a Unix socket path over
 * 104 bytes, which a profile deep in a temp directory can reach: such a profile's socket directory goes
 * in the temp directory instead, named by a hash of the profile's path.
 */
const MAX_SOCKET_PATH = 100

export const socketDir = (profileDir: string): string => {
	const inProfile = join(profileDir, "Control")
	return Buffer.byteLength(join(inProfile, "bark-4194304.sock")) <= MAX_SOCKET_PATH
		? inProfile
		: join(tmpdir(), `bark-${createHash("sha256").update(profileDir).digest("hex").slice(0, 16)}`)
}

/**
 * The socket of the Bark process `pid`. Each process has its own: a Bark still shutting down removes
 * only its own socket, never that of the one started after it in the same profile. On Windows it is a
 * named pipe, which lives in one namespace every user of the machine shares, so its name ends in `nonce`,
 * random for each process: nobody else can guess it to take it first or to reach it, and the CLI reads it
 * from `control.json`, in the profile only its user can read.
 */
export const socketPath = (
	profileDir: string,
	pid: number,
	platform: NodeJS.Platform = process.platform,
	nonce: string = randomBytes(16).toString("hex"),
): string =>
	platform === "win32"
		? `\\\\.\\pipe\\bark-${createHash("sha256").update(profileDir).digest("hex").slice(0, 16)}-${pid}-${nonce}`
		: join(socketDir(profileDir), `bark-${pid}.sock`)

/** What `lstat` says of the socket's directory that decides whether it is safe to listen in. */
export interface DirectoryStats {
	readonly isDirectory: boolean
	readonly isSymbolicLink: boolean
	readonly uid: number
	readonly mode: number
}

/**
 * Why the socket's directory is not safe to listen in, or `null` when it is: a real directory, not a link,
 * owned by `uid`, that nobody else can enter. One in the shared temp directory could have been made by
 * someone else first, to watch the socket or stand in for it.
 */
export type SocketDirProblem =
	| "is a link"
	| "is not a directory"
	| "belongs to another user"
	| "can be entered by other users"

export const socketDirProblem = (stats: DirectoryStats, uid: number): SocketDirProblem | null => {
	if (stats.isSymbolicLink) return "is a link"
	if (!stats.isDirectory) return "is not a directory"
	if (stats.uid !== uid) return "belongs to another user"
	if ((stats.mode & 0o777) !== 0o700) return "can be entered by other users"
	return null
}

/** The pid a socket in `socketDir` belongs to, or `null` for any other file. */
export const socketPid = (file: string): number | null => {
	const match = /^bark-(\d+)\.sock$/.exec(file)
	return match === null ? null : Number(match[1])
}
