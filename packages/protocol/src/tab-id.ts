import { Schema } from "effect"

/** A tab, for as long as the browser runs: ids are not reused and not saved. */
export const TabId = Schema.String.pipe(Schema.brand("TabId"))
export type TabId = typeof TabId.Type
