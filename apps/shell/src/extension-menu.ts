/**
 * The menu of an extension's toolbar button, on a right click: what Chrome's has that Bark does itself. The
 * items an extension adds to its button's menu (`contextMenus` for `action`) are Chrome's own toolbar's, which
 * Bark's build of Chromium does not hand over yet, so they are not in it.
 */
import { MenuItem } from "@bark/engine/desktop"

export const extensionMenu = (
	extension: {
		readonly name: string
		readonly pinned: boolean
		/** The address of its options page, when its manifest names one. */
		readonly options: string | undefined
		/** Whether this profile can remove it: a private one only borrows another's. */
		readonly removable: boolean
	},
	runs: {
		readonly openStorePage: () => void
		readonly openOptions: (url: string) => void
		readonly togglePinned: () => void
		readonly manage: () => void
		readonly remove: () => void
	},
): ReadonlyArray<MenuItem> => {
	const { name, pinned, options, removable } = extension
	return [
		MenuItem.Action({ label: name, run: runs.openStorePage }),
		MenuItem.Separator(),
		...(options === undefined
			? []
			: [MenuItem.Action({ label: "Options", run: () => runs.openOptions(options) })]),
		MenuItem.Action({
			label: pinned ? "Unpin from the Address Bar" : "Pin to the Address Bar",
			run: runs.togglePinned,
		}),
		MenuItem.Separator(),
		MenuItem.Action({ label: "Manage Extensions…", run: runs.manage }),
		...(removable ? [MenuItem.Action({ label: "Remove from Bark…", run: runs.remove })] : []),
	]
}
