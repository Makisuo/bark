import {
	DEFAULT_PROFILE_ID,
	type ExtensionInstall,
	type ModView,
	ONE_PASSWORD_MOD,
	ProfileId,
	modProblem,
	parseMod,
	providerControl,
} from "@bark/protocol"
import { Result } from "effect"
import { expect, it } from "vitest"
import { providerTarget, withProviderState } from "./mod-provider.ts"

const mod: ModView = { enabled: true, manifest: ONE_PASSWORD_MOD, rows: [], status: "Ready" }
const extension = { id: "official", name: "1Password", version: "8.12.48.25" }
const target = { id: extension.id, setupPage: "bark-test://setup", helpUrl: "https://example.com/" }
const registry = (installed: boolean) => ({
	provider: () => target,
	list: () => [{ ...extension, id: "same-name" }, ...(installed ? [extension] : [])],
})
const unsupported = { ...registry(true), provider: () => undefined }
const view = (installed: boolean, install: ExtensionInstall | null = null) =>
	withProviderState([mod], registry(installed), install)[0]!

it("reserves the provider name and disallows executable contributions and user-selected IDs", () => {
	expect(modProblem(mod.manifest)).toBeNull()
	for (const change of [
		{ name: "Unofficial" },
		{ id: "other" },
		{ commands: [{ title: "Open", url: "https://example.com/" }] },
		{ sidebar: { rows: [{ text: "Unlock" }] } },
		{ content: { host: "example.com", js: "alert()" } },
	])
		expect(modProblem({ ...mod.manifest, ...change })).toBeTruthy()
	for (const change of [{ extensionId: "other" }, { provider: "unknown" }])
		expect(Result.isFailure(parseMod(JSON.stringify({ ...mod.manifest, ...change })))).toBe(true)
	expect(
		modProblem({
			manifestVersion: 1,
			id: "other",
			name: "1password",
			sidebar: { rows: [{ text: "Test" }] },
		}),
	).toBeTruthy()
})

it("shows only the available action as the official extension is installed, removed or retried", () => {
	const installing = { _tag: "Installing", id: extension.id } as const
	expect(providerControl(view(false))?.action).toBe("Install")
	expect(providerControl(view(false, { ...installing, id: "other" }))?.action).toBe("Install")
	expect(providerControl(view(false, installing))?.action).toBeNull()
	expect(
		providerControl(view(false, { _tag: "Failed", id: extension.id, message: "offline" }))?.title,
	).toBe("Retry installing 1Password")
	expect(view(true, installing).providerVersion).toBe(extension.version)
	expect(providerControl(view(true))?.action).toBe("Open")
	expect(view(false).providerState).toBe("Missing")
	expect(providerControl({ ...view(true), enabled: false })).toBeNull()
	expect(providerControl(withProviderState([mod], unsupported, null)[0]!)?.action).toBeNull()
})

it("rechecks profile, enabled state, engine and install state before launching", () => {
	const profile = DEFAULT_PROFILE_ID
	const open = { profile, id: ONE_PASSWORD_MOD.id, action: "Open" } as const
	const install = { ...open, action: "Install" } as const
	const installed = registry(true)
	expect(providerTarget(open, profile, false, mod, installed)).toBe(target)
	expect(providerTarget(install, profile, false, mod, registry(false))).toBe(target)
	expect(providerTarget(open, profile, false, mod, registry(false))).toBeUndefined()
	expect(providerTarget(install, profile, false, mod, installed)).toBeUndefined()
	expect(providerTarget(open, profile, false, mod, unsupported)).toBeUndefined()
	expect(providerTarget(open, profile, true, mod, installed)).toBeUndefined()
	expect(providerTarget(open, ProfileId.make("other"), false, mod, installed)).toBeUndefined()
	expect(providerTarget(open, profile, false, undefined, installed)).toBeUndefined()
	expect(providerTarget(open, profile, false, { ...mod, enabled: false }, installed)).toBeUndefined()
	expect(providerTarget({ ...open, id: "other" }, profile, false, mod, installed)).toBeUndefined()
})
