import { generateCss } from "@mapletechlabs/tessera/css"
import { recipes } from "@mapletechlabs/tessera/style/recipes/index"
import { tokens } from "@mapletechlabs/tessera/style/tokens"
import { keys } from "../src/tessera.ts"

export { tablerLicense } from "@mapletechlabs/tessera/web/tabler"

// Run at build time so the widget only loads its own CSS, without a compiler or the full recipe catalog.
const selected = new Set<string>(keys)
export const widgetCss = generateCss(
	tokens,
	recipes.filter((recipe) => selected.has(recipe.primitive)),
)
