import { UI as Tessera } from "@mapletechlabs/tessera"
import { makeWebHost } from "@mapletechlabs/tessera/web/host"
import { registerIcons } from "@mapletechlabs/tessera/web/icons"
import { makeRegistry } from "@mapletechlabs/tessera/web/primitives"
import { primitive as badge } from "@mapletechlabs/tessera/web/primitives/content/badge"
import { primitive as progress } from "@mapletechlabs/tessera/web/primitives/content/progress"
import { primitive as text } from "@mapletechlabs/tessera/web/primitives/content/text"
import { primitive as button } from "@mapletechlabs/tessera/web/primitives/controls/button"
import { primitive as toggle } from "@mapletechlabs/tessera/web/primitives/controls/toggle"
import { primitive as divider } from "@mapletechlabs/tessera/web/primitives/layout/divider"
import { primitive as spacer } from "@mapletechlabs/tessera/web/primitives/layout/spacer"
import { primitive as stack } from "@mapletechlabs/tessera/web/primitives/layout/stack"

const glyph = (path: string) =>
	`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`
registerIcons({
	check: glyph("M3 8l3 3 7-7"),
	minus: glyph("M3 8h10"),
	close: glyph("M4 4l8 8m0-8-8 8"),
})

// One list defines the available builders, DOM renderers and generated theme.
const controls = [badge, progress, text, button, toggle, divider, spacer, stack]
export const keys = controls.map((control) => control.key)
export const UI = { component: Tessera.subset(keys) }
export type Elements = Tessera.Subset<(typeof keys)[number]>
export const host = makeWebHost(makeRegistry(controls))
