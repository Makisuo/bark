/**
 * What the page offers each platform, under the names the releases publish them as: the Mac's disk image
 * from `scripts/pack-mac.sh`, and the Windows and Linux builds from `apps/shell/scripts/package.ts`
 * (`Bark-<version>-<os>-<arch>.<ext>`), or the same names without the version once releases carry those
 * too (`ASSET_NAMES` in `release.ts`). And which platform a visitor is on, and on a Mac which chip, from
 * what the browser says.
 */
import { Match, Schema } from "effect"
import type { Glyph } from "./Icon.ts"
import { type AssetNames, RELEASES_URL, VERSION } from "./release.ts"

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

/**
 * The link to a release's file, named as the packaging names it (`Bark-<version>-<rest>`) in this
 * version's release, or by its `stable` name, which the Release workflow gives each installer, in whichever
 * release is latest. A file with no stable name is always linked in this version's release.
 */
const assetUrl = (names: AssetNames, rest: string, stable?: string): string =>
	Match.value(names).pipe(
		Match.when("Stable", () =>
			stable === undefined
				? `${RELEASES_URL}/download/v${VERSION}/Bark-${VERSION}-${rest}`
				: `${RELEASES_URL}/latest/download/${stable}`,
		),
		Match.when("Versioned", () => `${RELEASES_URL}/download/v${VERSION}/Bark-${VERSION}-${rest}`),
		Match.exhaustive,
	)

/** The files for the platform; on a Mac, the disk image for its chip first, and the other one under it. */
export const downloadsFor = (platform: Platform, names: AssetNames, chip: MacChip = "Unknown"): Downloads => {
	const file = (rest: string, stable?: string) => assetUrl(names, rest, stable)
	const appleSilicon = {
		label: "Disk image for Apple silicon",
		href: file("arm64.dmg", "Bark-mac-arm64.dmg"),
	}
	const intel = { label: "Disk image for Intel", href: file("x64.dmg", "Bark-mac-x64.dmg") }
	return Match.value(platform).pipe(
		Match.when("Mac", () => ({
			primary: chip === "Intel" ? intel : appleSilicon,
			others: [chip === "Intel" ? appleSilicon : intel],
			install: "Open the disk image, drag Bark to Applications. It keeps itself up to date after that.",
			requirements: "Apple silicon or Intel · macOS 12 or later",
		})),
		Match.when("Windows", () => ({
			primary: { label: "Installer", href: file("win-x64.exe", "Bark-windows-x64.exe") },
			others: [{ label: "Portable .zip", href: file("win-x64.zip") }],
			install:
				"Run the installer and open Bark from the Start menu. It keeps itself up to date after that.",
			requirements: "Windows 10 or later · 64-bit",
		})),
		Match.when("Linux", () => ({
			primary: { label: "AppImage", href: file("linux-x64.AppImage", "Bark-linux-x64.AppImage") },
			others: [
				{ label: "AppImage ARM64", href: file("linux-arm64.AppImage", "Bark-linux-arm64.AppImage") },
				{ label: ".deb x64", href: file("linux-x64.deb", "Bark-linux-x64.deb") },
				{ label: ".deb ARM64", href: file("linux-arm64.deb", "Bark-linux-arm64.deb") },
				{ label: ".tar.gz x64", href: file("linux-x64.tar.gz") },
				{ label: ".tar.gz ARM64", href: file("linux-arm64.tar.gz") },
			],
			install:
				"Make the AppImage executable and run it, or install the .deb. Either keeps itself up to date.",
			requirements: "64-bit Intel and AMD, or ARM64",
		})),
		Match.exhaustive,
	)
}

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

/**
 * Which chip a Mac has, as far as the browser lets on. Every Mac's user agent says "Intel", so it is
 * `Unknown` unless something else says.
 */
export const MacChip = Schema.Literals(["AppleSilicon", "Intel", "Unknown"])
export type MacChip = typeof MacChip.Type

/** What a browser may say about the chip under it. */
export interface ChipClues {
	/** Chromium's `userAgentData.getHighEntropyValues(["architecture"])`: `arm` or `x86`. */
	readonly architecture: string | undefined
	/** The graphics card WebGL names: an Apple silicon Mac's is the chip itself (`Apple M2`). */
	readonly renderer: string | undefined
}

/**
 * The Mac's chip from what its browser says. Chromium names the architecture; elsewhere the graphics card
 * WebGL names tells, unless the browser hides it (Safari says `Apple GPU` on every Mac), which leaves it
 * `Unknown`.
 */
export const macChipOf = ({ architecture, renderer }: ChipClues): MacChip => {
	if (architecture === "arm") return "AppleSilicon"
	if (architecture === "x86") return "Intel"
	if (renderer === undefined) return "Unknown"
	if (/\bApple M\d/i.test(renderer)) return "AppleSilicon"
	if (/Intel|AMD|Radeon|NVIDIA|GeForce/i.test(renderer)) return "Intel"
	return "Unknown"
}

/** What the download button says for the platform: on a Mac, which chip its disk image is for. */
export const offerLabelFor = (platform: Platform, chip: MacChip): string =>
	Match.value(platform).pipe(
		Match.when("Mac", () =>
			Match.value(chip).pipe(
				Match.when("AppleSilicon", () => "Download for Mac"),
				Match.when("Intel", () => "Download for Intel Mac"),
				Match.when("Unknown", () => "Download for Apple silicon"),
				Match.exhaustive,
			),
		),
		Match.whenOr("Windows", "Linux", (each) => `Download for ${each}`),
		Match.exhaustive,
	)
