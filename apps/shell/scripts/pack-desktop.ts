/** Package a completed native build on its target OS. Run with Bun, after `bun run build`. */
import { execFileSync } from "node:child_process"
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { join, resolve } from "node:path"
import shell from "../package.json" with { type: "json" }

const win = process.platform === "win32"
if (!win && process.platform !== "linux") throw new Error("Package on Windows or Linux")
const root = resolve(import.meta.dirname, "..")
const output = join(root, "dist")
const dist = join(output, "rune")
const release = join(dist, "release")
const native = join(root, "native/desktop")
/** The shell, compiled ahead of time with Bun's runtime in it (`scripts/rune.ts`). */
const shellExecutable = win ? "bark-shell.exe" : "bark-shell"
if (!existsSync(join(dist, shellExecutable))) throw new Error("Build Bark first: no " + shellExecutable)
const stage = mkdtempSync(join(output, "package-"))
const app = join(stage, win ? "Bark" : "opt/bark")
const version = shell.version
try {
	mkdirSync(join(app, "release"), { recursive: true })
	copyFileSync(join(dist, shellExecutable), join(app, shellExecutable))
	copyFileSync(join(root, "../../LICENSE"), join(app, "LICENSE"))
	copyFileSync(join(root, "src/blocking/NOTICE.md"), join(app, "NOTICE-blocking.md"))
	copyFileSync(join(root, "../ui/public/browser-icons/NOTICE.md"), join(app, "NOTICE-browser-icons.md"))
	writeFileSync(join(app, "installed"), version)
	for (const name of [
		"intro.mp3",
		"welcome.mp3",
		"intro-specks-1.png",
		"intro-specks-2.png",
		"intro-specks-3.png",
		"shot-stage.js",
		"widget.js",
		win ? "widget.exe" : "widget",
		win ? "desktop.ps1" : "desktop.py",
	]) {
		copyFileSync(join(dist, name), join(app, name))
	}
	// Include the complete CEF runtime, excluding Cargo caches, headers and build products.
	const files = readdirSync(release)
	for (const name of [
		"icudtl.dat",
		"resources.pak",
		"CREDITS.html",
		...(win ? ["bark-rune.exe", "bark-rune.dll", "libcef.dll"] : ["bark-rune", "libcef.so"]),
	]) {
		if (!files.includes(name)) throw new Error("Missing " + name)
	}
	for (const name of files) {
		if (
			/^(bark-rune(\.exe)?|CREDITS\.html|vk_swiftshader_icd\.json)$|\.(dll|pak|dat|bin|so(\.\d+)?)$/i.test(
				name,
			)
		)
			copyFileSync(join(release, name), join(app, "release", name))
	}
	cpSync(join(release, "locales"), join(app, "release/locales"), { recursive: true })
	if (win) {
		execFileSync(
			"rustc",
			["--edition=2024", "-O", join(native, "launcher.rs"), "-o", join(app, "Bark.exe")],
			{ stdio: "inherit" },
		)
		execFileSync(
			process.env.ISCC ?? "iscc",
			[
				"/O" + output,
				"/DVersion=" + version,
				"/DArch=" + process.arch,
				"/DPayload=" + app,
				...(process.env.BARK_INSTALLER_COMPRESSION
					? ["/DCompression=" + process.env.BARK_INSTALLER_COMPRESSION]
					: []),
				join(native, "bark.iss"),
			],
			{ stdio: "inherit" },
		)
	} else {
		const arch = execFileSync("dpkg", ["--print-architecture"], { encoding: "utf8" }).trim()
		mkdirSync(join(stage, "DEBIAN"))
		writeFileSync(
			join(stage, "DEBIAN/control"),
			[
				"Package: bark",
				"Version: " + version,
				"Architecture: " + arch,
				"Maintainer: Bark <noreply@users.noreply.github.com>",
				"Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libgbm1, libxkbcommon-x11-0, libvulkan1, python3-gi, gir1.2-gtk-3.0, gir1.2-secret-1, xdg-utils, libnotify-bin",
				"Description: Bark web browser",
				"",
			].join("\n"),
		)
		const desktop = join(stage, "usr/share/applications")
		mkdirSync(desktop, { recursive: true })
		copyFileSync(join(root, "../../assets/brand/mark-color.svg"), join(app, "bark.svg"))
		writeFileSync(
			join(desktop, "bark.desktop"),
			[
				"[Desktop Entry]",
				"Type=Application",
				"Name=Bark",
				"Exec=/opt/bark/bark-shell %u",
				"Icon=/opt/bark/bark.svg",
				"Terminal=false",
				"Categories=Network;WebBrowser;",
				"MimeType=x-scheme-handler/http;x-scheme-handler/https;",
				"",
			].join("\n"),
		)
		// Preserve only the executable bits needed at runtime, independent of the build umask.
		chmodSync(stage, 0o755)
		for (const entry of readdirSync(stage, { recursive: true, withFileTypes: true })) {
			const path = join(entry.parentPath, entry.name)
			if (entry.isSymbolicLink()) throw new Error("Unexpected link in the package")
			chmodSync(
				path,
				entry.isDirectory() ||
					entry.name === "widget" ||
					entry.name === "bark-shell" ||
					entry.name === "bark-rune"
					? 0o755
					: 0o644,
			)
		}
		execFileSync(
			"dpkg-deb",
			[
				"--root-owner-group",
				"-Zzstd",
				"-z3",
				"--build",
				stage,
				join(output, "bark_" + version + "_" + arch + ".deb"),
			],
			{ stdio: "inherit" },
		)
	}
} finally {
	rmSync(stage, { recursive: true, force: true })
}
