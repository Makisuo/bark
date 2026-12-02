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
 * The socket sits alone in a directory only its owner can enter. macOS refuses a Unix socket path over
 * 104 bytes, which a profile deep in a temp directory can reach: such a profile's socket directory goes
 * in the temp directory instead, named by a hash of the profile's path.
 */
const MAX_SOCKET_PATH = 100

export const socketPath = (profileDir: string, platform: NodeJS.Platform = process.platform): string => {
	const hash = createHash("sha256").update(profileDir).digest("hex").slice(0, 16)
	if (platform === "win32") return `\\\\.\\pipe\\bark-${hash}`
	const inProfile = join(profileDir, "Control", "bark.sock")
	return Buffer.byteLength(inProfile) <= MAX_SOCKET_PATH
		? inProfile
		: join(tmpdir(), `bark-${hash}`, "bark.sock")
}
