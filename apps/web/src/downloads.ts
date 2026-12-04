/**
 * What the page offers each platform, under the names the releases publish them as: the Mac's disk image
 * from `scripts/release.sh`, and the Windows and Linux builds from `apps/shell/scripts/package.ts`
 * (`Bark-<version>-<os>-<arch>.<ext>`). And which platform a visitor is on, from what the browser says.
 */
import { Match, Schema } from "effect"
import type { Glyph } from "./Icon.ts"
import { RELEASES_URL, VERSION } from "./release.ts"

export const Platform = Schema.Literals(["Mac", "Windows", "Linux"])
export type Platform = typeof Platform.Type

export const PLATFORMS: ReadonlyArray<Platform> = ["Mac", "Windows", "Linux"]

/** Each platform's mark, beside its name. */
export const glyphOf = (platform: Platform): Glyph =>
	Match.value(platform).pipe(
		Match.when("Mac", () => "apple" as const),
		Match.when("Windows", () => "windows" as const),
		Match.when("Linux", () => "linux" as const),
		Match.exhaustive,
	)

interface Download {
	readonly label: string
	readonly href: string
}

interface Downloads {
	/** What the big button downloads. */
	readonly primary: Download
	/** The platform's other files, linked under it. */
	readonly others: ReadonlyArray<Download>
	/** How to install it, a sentence. */
	readonly install: string
	/** What it runs on. */
	readonly requirements: string
}

const file = (name: string): string => `${RELEASES_URL}/download/v${VERSION}/${name}`
const packed = (os: "win" | "linux", arch: "x64" | "arm64", ext: string) =>
	file(`Bark-${VERSION}-${os}-${arch}.${ext}`)

export const downloadsFor = (platform: Platform): Downloads =>
	Match.value(platform).pipe(
		Match.when("Mac", () => ({
			primary: { label: "Disk image", href: file(`Bark-${VERSION}-arm64.dmg`) },
			others: [],
			install: "Open the disk image, drag Bark to Applications. It keeps itself up to date after that.",
			requirements: "Apple Silicon · macOS 13 or later",
		})),
		Match.when("Windows", () => ({
			primary: { label: "Installer", href: packed("win", "x64", "exe") },
			others: [{ label: "Portable .zip", href: packed("win", "x64", "zip") }],
			install:
				"Run the installer and open Bark from the Start menu. It keeps itself up to date after that.",
			requirements: "Windows 10 or later · 64-bit",
		})),
		Match.when("Linux", () => ({
			primary: { label: "AppImage", href: packed("linux", "x64", "AppImage") },
			others: [
				{ label: "AppImage ARM64", href: packed("linux", "arm64", "AppImage") },
				{ label: ".deb x64", href: packed("linux", "x64", "deb") },
				{ label: ".deb ARM64", href: packed("linux", "arm64", "deb") },
				{ label: ".tar.gz x64", href: packed("linux", "x64", "tar.gz") },
				{ label: ".tar.gz ARM64", href: packed("linux", "arm64", "tar.gz") },
			],
			install:
				"Make the AppImage executable and run it, or install the .deb. Either keeps itself up to date.",
			requirements: "64-bit Intel and AMD, or ARM64",
		})),
		Match.exhaustive,
	)

/**
 * The platform a browser runs on, from `navigator.userAgentData.platform` where there is one (Chromium's,
 * which says the platform truly) and the user agent otherwise. Phones and tablets get `null`, since Bark is for computers: the page keeps the Mac.
 */
export const detectPlatform = (userAgent: string, hint: string | undefined): Platform | null => {
	const said = hint === undefined || hint === "" ? userAgent : hint
	if (/Android|iPhone|iPad|CrOS/i.test(said)) return null
	if (/Win/i.test(said)) return "Windows"
	if (/Mac/i.test(said)) return "Mac"
	if (/Linux|X11/i.test(said)) return "Linux"
	return null
}
