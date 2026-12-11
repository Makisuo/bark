/** Resolve an installed provider at use time. A manifest cannot name an extension id or a popup URL. */
import type { ExtensionInstall, ModView, ProfileId } from "@bark/protocol"
import type { Extensions } from "./engine/Engine.ts"

type ProviderRegistry = Pick<Extensions, "provider" | "list">

export const withProviderState = (
	mods: ReadonlyArray<ModView>,
	extensions: ProviderRegistry,
	install: ExtensionInstall | null,
): ReadonlyArray<ModView> =>
	mods.map((mod): ModView => {
		const provider = mod.manifest.provider
		if (!provider) return mod
		const id = extensions.provider(provider)?.id
		if (!id) return { ...mod, providerState: "Unsupported" }
		const installed = extensions.list().find((extension) => extension.id === id)
		if (installed) return { ...mod, providerState: "Installed", providerVersion: installed.version }
		if (install?.id === id) return { ...mod, providerState: install._tag }
		return { ...mod, providerState: "Missing" }
	})

interface Request {
	readonly profile: ProfileId
	readonly id: string
	readonly action: "Install" | "Open"
}

/** Reject stale clicks after profile switches, removal, disable, install or uninstall. */
export const providerTarget = (
	request: Request,
	active: ProfileId,
	isPrivate: boolean,
	mod: ModView | undefined,
	extensions: ProviderRegistry,
) => {
	if (
		isPrivate ||
		active !== request.profile ||
		!mod?.enabled ||
		mod.manifest.id !== request.id ||
		!mod.manifest.provider
	)
		return undefined
	const target = extensions.provider(mod.manifest.provider)
	if (!target) return undefined
	const installed = extensions.list().some((extension) => extension.id === target.id)
	return installed === (request.action === "Open") ? target : undefined
}
