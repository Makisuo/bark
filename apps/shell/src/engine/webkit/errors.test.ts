import { describe, expect, it } from "vitest"
import { problemText } from "../../../../ui/src/page-problem.ts"
import { ABORTED, certificateError, netError } from "./errors.ts"

const url = (code: number) => netError("NSURLError", "NSURLErrorDomain", code)

describe("netError", () => {
	it("names WebKit's network failures as the net errors the error page has words for", () => {
		expect(url(-1009).code).toBe(-106)
		expect(url(-1004).code).toBe(-102)
		expect(url(-1001).code).toBe(-118)
		expect(url(-1005).code).toBe(-101)
		expect(url(-1100).code).toBe(-6)
		const page = (code: number) =>
			problemText({ _tag: "LoadFailed", code: url(code).code, description: "" }).title
		expect(page(-1003)).toBe("This site can’t be found")
		expect(page(-1009)).toBe("You’re offline")
		expect(page(-1202)).toBe("This site’s connection isn’t private")
	})

	it("keeps the host's words, and calls what it has no name for a plain failure", () => {
		expect(url(-1003)).toEqual({ code: -105, message: "NSURLError" })
		expect(url(-3007)).toEqual({ code: -2, message: "NSURLError" })
		expect(netError("Unknown", undefined, undefined)).toEqual({ code: -2, message: "Unknown" })
		expect(netError("Other", "NSCocoaErrorDomain", -1003)).toEqual({ code: -2, message: "Other" })
	})

	it("keeps a code the host sent without a domain, as it is Chromium's already", () => {
		expect(netError("Not found", undefined, -105)).toEqual({ code: -105, message: "Not found" })
		expect(netError("Stopped", undefined, ABORTED).code).toBe(ABORTED)
	})

	it("is no failure when WebKit's player took the load, or it became a download", () => {
		expect(netError("Plug-in handled load", "WebKitErrorDomain", 204).code).toBe(ABORTED)
		expect(netError("Frame load interrupted", "WebKitErrorDomain", 102).code).toBe(ABORTED)
		expect(netError("Not allowed to use restricted network port", "WebKitErrorDomain", 103).code).toBe(-2)
	})

	it("is no failure when the load was stopped", () => {
		expect(url(-999).code).toBe(ABORTED)
	})
})

describe("certificateError", () => {
	it("names what is wrong with a certificate as the browser's warning does", () => {
		expect(certificateError(-67818)).toBe("net::ERR_CERT_DATE_INVALID")
		expect(certificateError(-67819)).toBe("net::ERR_CERT_DATE_INVALID")
		expect(certificateError(-67602)).toBe("net::ERR_CERT_COMMON_NAME_INVALID")
		expect(certificateError(-67820)).toBe("net::ERR_CERT_REVOKED")
		expect(certificateError(-67843)).toBe("net::ERR_CERT_AUTHORITY_INVALID")
		expect(certificateError(-25318)).toBe("net::ERR_CERT_AUTHORITY_INVALID")
	})

	it("calls a fault it has no name for, or was told nothing of, an invalid certificate", () => {
		expect(certificateError(-1)).toBe("net::ERR_CERT_INVALID")
		expect(certificateError(undefined)).toBe("net::ERR_CERT_INVALID")
	})
})
