import { ControlRpcs } from "@bark/control"
import { TabId } from "@bark/protocol"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { withoutUndefined } from "./client.ts"

describe("withoutUndefined", () => {
	const click = Schema.encodeUnknownSync(ControlRpcs.requests.get("click")!.payloadSchema)
	const payload = { tab: undefined, ref: "e12", button: undefined, double: false }

	it("drops the keys a caller left undefined, and keeps false, null and 0", () => {
		expect(withoutUndefined({ a: undefined, b: false, c: null, d: 0 })).toEqual({
			b: false,
			c: null,
			d: 0,
		})
	})

	it("turns a payload with unset flags into one its request encodes", () => {
		expect(() => click(payload)).toThrow()
		expect(click(withoutUndefined(payload))).toEqual({ ref: "e12", double: false })
	})

	it("keeps the keys that are set", () => {
		expect(withoutUndefined({ ...payload, tab: TabId.make("3") }).tab).toBe("3")
	})
})
