import { UI as Tessera } from "@mapletechlabs/tessera"
import { makeWebHost } from "@mapletechlabs/tessera/web/host"
import { registerIcons } from "@mapletechlabs/tessera/web/icons"
import { tablerIcons } from "@mapletechlabs/tessera/web/tabler"
import { makeRegistry } from "@mapletechlabs/tessera/web/primitives"
import { primitive as badge } from "@mapletechlabs/tessera/web/primitives/content/badge"
import { primitive as progress } from "@mapletechlabs/tessera/web/primitives/content/progress"
import { primitive as text } from "@mapletechlabs/tessera/web/primitives/content/text"
import { primitive as button } from "@mapletechlabs/tessera/web/primitives/controls/button"
import { primitive as toggle } from "@mapletechlabs/tessera/web/primitives/controls/toggle"
import { primitive as divider } from "@mapletechlabs/tessera/web/primitives/layout/divider"
import { primitive as spacer } from "@mapletechlabs/tessera/web/primitives/layout/spacer"
import { primitive as stack } from "@mapletechlabs/tessera/web/primitives/layout/stack"

registerIcons(tablerIcons)

// One list defines the available builders, DOM renderers and generated theme.
const controls = [badge, progress, text, button, toggle, divider, spacer, stack]
export const keys = controls.map((control) => control.key)
type Key = (typeof keys)[number]
export const UI = {
	component: Tessera.subset(keys),
	subset: <K extends Key>(names: readonly K[]) => Tessera.subset(names),
}
// A screen may require fewer controls than Bark provides.
export type Elements = Tessera.Requires<Key>
export const host = makeWebHost(makeRegistry(controls))
