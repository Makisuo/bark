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
 * The link to a release's file, named as the packaging names it (`Bark-<version>-<rest>`): in this
 * version's release, or without the version in whichever release is latest.
 */
const assetUrl = (names: AssetNames, rest: string): string =>
	Match.value(names).pipe(
		Match.when("Versioned", () => `${RELEASES_URL}/download/v${VERSION}/Bark-${VERSION}-${rest}`),
		Match.when("Stable", () => `${RELEASES_URL}/latest/download/Bark-${rest}`),
		Match.exhaustive,
	)

export const downloadsFor = (platform: Platform, names: AssetNames): Downloads => {
	const file = (rest: string) => assetUrl(names, rest)
	return Match.value(platform).pipe(
		Match.when("Mac", () => ({
			primary: { label: "Disk image", href: file("arm64.dmg") },
			others: [],
			install: "Open the disk image, drag Bark to Applications. It keeps itself up to date after that.",
			requirements: "Apple silicon · macOS 13 or later",
		})),
		Match.when("Windows", () => ({
			primary: { label: "Installer", href: file("win-x64.exe") },
			others: [{ label: "Portable .zip", href: file("win-x64.zip") }],
			install:
				"Run the installer and open Bark from the Start menu. It keeps itself up to date after that.",
			requirements: "Windows 10 or later · 64-bit",
		})),
		Match.when("Linux", () => ({
			primary: { label: "AppImage", href: file("linux-x64.AppImage") },
			others: [
				{ label: "AppImage ARM64", href: file("linux-arm64.AppImage") },
				{ label: ".deb x64", href: file("linux-x64.deb") },
				{ label: ".deb ARM64", href: file("linux-arm64.deb") },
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

/**
 * What the download button does for the platform: download, with a label that is honest about which Macs
 * the disk image is for, or, on a Mac with an Intel chip, say that Bark is not for it yet.
 */
export type Offer =
	| { readonly _tag: "Download"; readonly label: string }
	| { readonly _tag: "Unsupported"; readonly label: string }

export const offerFor = (platform: Platform, chip: MacChip): Offer =>
	Match.value(platform).pipe(
		Match.when("Mac", () =>
			Match.value(chip).pipe(
				Match.when("AppleSilicon", (): Offer => ({ _tag: "Download", label: "Download for Mac" })),
				Match.when("Unknown", (): Offer => ({
					_tag: "Download",
					label: "Download for Apple silicon",
				})),
				Match.when("Intel", (): Offer => ({
					_tag: "Unsupported",
					label: "Apple silicon only for now",
				})),
				Match.exhaustive,
			),
		),
		Match.whenOr("Windows", "Linux", (each): Offer => ({
			_tag: "Download",
			label: `Download for ${each}`,
		})),
		Match.exhaustive,
	)
