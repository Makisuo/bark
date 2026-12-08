/**
 * The picture the Dock shows for the app icon chosen in Settings ▸ Appearance. The shell's build renders
 * each icon's Icon Composer document (`assets/brand`) to a PNG in `dist/dock-icons` (`scripts/build.ts`),
 * and the Mac app carries them in its Resources (`scripts/pack-mac.sh`).
 */
import type { AppIcon, Scheme } from "@bark/protocol"

/** Where the rendered icons are, beside the shell's bundle and in the packed app's Resources. */
export const DOCK_ICONS_DIR = "dock-icons"

/**
 * The PNG to put in the Dock for `icon`, or `null` to leave the Dock with the app's own icon, which macOS
 * draws in the appearance the user picked (light, dark, clear or tinted).
 *
 * A packaged Bark carries its own icon in its bundle, so Bark's own needs no picture, until another was
 * shown this launch: a picture stays until another replaces it, so Bark's own comes back as one too, in
 * the system's light or dark. Run as `electron .`, the bundle is Electron's, so Bark's own is always set.
 */
export const dockIconFile = (options: {
	readonly icon: AppIcon
	readonly scheme: Scheme
	readonly changed: boolean
	readonly packaged: boolean
}): string | null =>
	options.icon !== "Default"
		? `${options.icon}.png`
		: options.packaged && !options.changed
			? null
			: `Default-${options.scheme}.png`
