/**
 * Being the default browser off macOS. Windows lets no app make itself the default for web links: an app
 * says it is a browser in the registry (`StartMenuInternet` with its `Capabilities`, a ProgID for its
 * links, and a line in `RegisteredApplications`), and the user picks it in Settings ▸ Default apps, which
 * Bark opens at its own page. The installer writes the same keys (`scripts/installer.nsh`); Bark writes
 * them again for this user before it asks, so a zip or a moved install points at where it is now. On
 * Linux, `xdg-settings` makes the app of a `.desktop` file the default. Pure, so it is tested without them.
 */

/** The name Bark is registered under, which Settings' `registeredAppUser` names. */
const REGISTERED_NAME = "Bark"

/** The ProgID Windows opens Bark's links with, which its choice for https names once Bark is picked. */
const LINK_PROG_ID = "BarkURL"

/** Settings ▸ Default apps, at Bark's page on Windows 11, and at the list of apps on Windows 10. */
export const DEFAULT_APPS_URI = `ms-settings:defaultapps?registeredAppUser=${REGISTERED_NAME}`

const CLIENT_KEY = `Software\\Clients\\StartMenuInternet\\${REGISTERED_NAME}`

/** A string as a `.reg` file writes it: in quotes, its backslashes and quotes escaped. */
const quoted = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`

/** A command line with each part in quotes, as Windows reads one. */
const commandLine = (parts: ReadonlyArray<string>) => parts.map((part) => `"${part}"`).join(" ")

/**
 * The command that opens a link: `--` ends Chromium's switches before it, so a link made to look like one
 * (`" --gpu-launcher=…`) is only ever a link.
 */
const linkCommandLine = (exe: string, args: ReadonlyArray<string>) => `${commandLine([exe, ...args])} -- "%1"`

/**
 * The `.reg` file that registers Bark as a browser for this user: `exe` is the app, and `args` what goes
 * before the link (the app's folder when it is Electron run from the workspace). `reg import` reads it.
 */
export const registryFileOf = (exe: string, args: ReadonlyArray<string> = []) => {
	const icon = `${exe},0`
	const keys: ReadonlyArray<
		readonly [key: string, values: ReadonlyArray<readonly [name: string, value: string]>]
	> = [
		[CLIENT_KEY, [["@", REGISTERED_NAME]]],
		[
			`${CLIENT_KEY}\\Capabilities`,
			[
				["ApplicationName", REGISTERED_NAME],
				["ApplicationDescription", "A Chromium browser in the spirit of Arc"],
				["ApplicationIcon", icon],
			],
		],
		[`${CLIENT_KEY}\\Capabilities\\StartMenu`, [["StartMenuInternet", REGISTERED_NAME]]],
		[
			`${CLIENT_KEY}\\Capabilities\\URLAssociations`,
			[
				["http", LINK_PROG_ID],
				["https", LINK_PROG_ID],
			],
		],
		[`${CLIENT_KEY}\\DefaultIcon`, [["@", icon]]],
		[`${CLIENT_KEY}\\shell\\open\\command`, [["@", commandLine([exe, ...args])]]],
		[
			`Software\\Classes\\${LINK_PROG_ID}`,
			[
				["@", `${REGISTERED_NAME} URL`],
				["URL Protocol", ""],
			],
		],
		[`Software\\Classes\\${LINK_PROG_ID}\\DefaultIcon`, [["@", icon]]],
		[`Software\\Classes\\${LINK_PROG_ID}\\shell\\open\\command`, [["@", linkCommandLine(exe, args)]]],
		["Software\\RegisteredApplications", [[REGISTERED_NAME, `${CLIENT_KEY}\\Capabilities`]]],
	]
	const sections = keys.map(([key, values]) =>
		[
			`[HKEY_CURRENT_USER\\${key}]`,
			...values.map(([name, value]) => `${name === "@" ? "@" : quoted(name)}=${quoted(value)}`),
		].join("\r\n"),
	)
	return `Windows Registry Editor Version 5.00\r\n\r\n${sections.join("\r\n\r\n")}\r\n`
}

/** The `.reg` file as `reg import` reads it: UTF-16, little end first, after its byte order mark. */
export const registryBytesOf = (text: string) => Buffer.from(`﻿${text}`, "utf16le")

/** The query that says which app the user picked for https links. */
export const USER_CHOICE_QUERY = [
	"query",
	"HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice",
	"/v",
	"ProgId",
] as const

/** Whether `reg query`'s answer to `USER_CHOICE_QUERY` names Bark's links. */
export const isBarkChoice = (output: string) =>
	output.split(/\r?\n/).some((line) => /^\s*ProgId\s+REG_SZ\s+(\S+)\s*$/i.exec(line)?.[1] === LINK_PROG_ID)

/**
 * The `.desktop` file Bark was installed with on Linux: Electron is told its name in `CHROME_DESKTOP`, and
 * electron-builder names it after the package, `bark.desktop`.
 */
export const desktopFileOf = (env: NodeJS.ProcessEnv) => env["CHROME_DESKTOP"] ?? "bark.desktop"
