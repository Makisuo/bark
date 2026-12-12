import type { ProfileId } from "@bark/protocol"
/** The persistent session partition the profile's tabs and extensions live in. */
export const profilePartition = (id: ProfileId) => (id === "default" ? "persist:bark" : `persist:bark-${id}`)
/**
 * Its session's partition. Without `persist:` Chromium keeps the session's cookies, storage and cache in
 * memory alone, and a new id is a new, empty session.
 */
export const privatePartition = (id: ProfileId) => `bark-${id}`
