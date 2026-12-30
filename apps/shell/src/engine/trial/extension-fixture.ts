/**
 * The smoke run's extensions: one with a side panel (`checkExtensionSidePanel`), and one with a popup
 * about the size of 1Password's (600 by 450), unpacked in
 * the throwaway profile's extensions folder before Bark starts, so that Chromium loads it as the profile's
 * extensions start (`extensionPackages`). `checkExtensionPopup` pins it and opens its popup from
 * the button, and from the keys it asks for (⇧⌘X).
 */
import { createHash, generateKeyPairSync } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** The extension's name, which the check finds it by. */
export const POPUP_CHECK_EXTENSION = "Bark Popup Check"

/** The size its popup's page asks for. */
export const POPUP_CHECK_SIZE = { width: 600, height: 450 } as const

/** Chrome's id for a public key: its SHA-256's first 32 hex digits, each written `a` to `p`. */
const idOf = (publicKey: Buffer) =>
	[...createHash("sha256").update(publicKey).digest("hex").slice(0, 32)]
		.map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
		.join("")

/** The name of the extension with a side panel, which `checkExtensionSidePanel` finds it by. */
export const PANEL_CHECK_EXTENSION = "Bark Panel Check"

/**
 * What the side panel's button shows once the panel has found the tab beside it: how long the tab's
 * address is. The panel asks for the tab as Chrome's own do, by the window it is in.
 */
export const panelBadge = (url: string) => String(url.length)

const PANEL_SCRIPT = `const show=async()=>{
	const own=await chrome.tabs.getCurrent();
	const here=await chrome.windows.getCurrent();
	const [tab]=await chrome.tabs.query({active:true,windowId:here.id});
	await chrome.action.setBadgeText({text:own?"tab":String(tab?.url?.length??"none")});
};
chrome.tabs.onActivated.addListener(show);
chrome.tabs.onUpdated.addListener(show);
show();`

/**
 * Writes an extension into the default profile's folder of `profile` (`<profile>/Extensions/<id>/<version>`),
 * with its key, so Chrome gives it the id its folder is named for.
 */
const writeExtension = (
	profile: string,
	manifest: Readonly<Record<string, unknown>>,
	files: Readonly<Record<string, string>>,
) => {
	const { publicKey } = generateKeyPairSync("rsa", {
		modulusLength: 2048,
		publicKeyEncoding: { type: "spki", format: "der" },
		privateKeyEncoding: { type: "pkcs8", format: "pem" },
	})
	const id = idOf(publicKey)
	const folder = join(profile, "Extensions", id, "1.0_0")
	mkdirSync(folder, { recursive: true })
	writeFileSync(
		join(folder, "manifest.json"),
		JSON.stringify({
			manifest_version: 3,
			version: "1.0",
			key: publicKey.toString("base64"),
			...manifest,
		}),
	)
	for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text)
	return id
}

/** Writes the extension with a popup. */
export const writeExtensionFixture = (profile: string) =>
	writeExtension(
		profile,
		{
			name: POPUP_CHECK_EXTENSION,
			action: { default_popup: "popup.html", default_title: POPUP_CHECK_EXTENSION },
			commands: { _execute_action: { suggested_key: { default: "Ctrl+Shift+X" } } },
		},
		{
			"popup.html": `<!doctype html><html><body style="margin:0"><div style="width:${POPUP_CHECK_SIZE.width}px;height:${POPUP_CHECK_SIZE.height}px;background:#246">${POPUP_CHECK_EXTENSION}</div></body></html>`,
		},
	)

/** Writes the extension whose button toggles its side panel. */
export const writePanelFixture = (profile: string) =>
	writeExtension(
		profile,
		{
			name: PANEL_CHECK_EXTENSION,
			permissions: ["sidePanel", "tabs"],
			action: { default_title: PANEL_CHECK_EXTENSION },
			side_panel: { default_path: "panel.html" },
			background: { service_worker: "worker.js" },
		},
		{
			"worker.js": "chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true})",
			"panel.html": `<!doctype html><html><body>${PANEL_CHECK_EXTENSION}<script src="panel.js"></script></body></html>`,
			"panel.js": PANEL_SCRIPT,
		},
	)
