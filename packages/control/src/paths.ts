/**
 * Where a running Bark can be found. Each profile directory gets a `control.json` while Bark runs in it,
 * naming the Unix socket its control server listens on. Node-only, so it is its own entry point.
 */
import { Schema } from "effect"
import { createHash } from "node:crypto"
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
 * only its own socket, never that of the one started after it in the same profile.
 */
export const socketPath = (
	profileDir: string,
	pid: number,
	platform: NodeJS.Platform = process.platform,
): string =>
	platform === "win32"
		? `\\\\.\\pipe\\bark-${createHash("sha256").update(profileDir).digest("hex").slice(0, 16)}-${pid}`
		: join(socketDir(profileDir), `bark-${pid}.sock`)

/** The pid a socket in `socketDir` belongs to, or `null` for any other file. */
export const socketPid = (file: string): number | null => {
	const match = /^bark-(\d+)\.sock$/.exec(file)
	return match === null ? null : Number(match[1])
}
