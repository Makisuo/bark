import { describe, expect, it } from "vitest"
import { cefCallbacks, problems, readTable, webKitCallbacks } from "./page-features.ts"

describe("cefCallbacks", () => {
	it("names each callback of each handler a file implements, and not its client's getters", () => {
		const source = `
wrap_client! {
    struct BarkClient;
    impl Client {
        fn load_handler(&self) -> Option<LoadHandler> { None }
    }
}
wrap_jsdialog_handler! {
    struct BarkDialogs;
    impl JsdialogHandler {
        fn on_jsdialog(&self, message: Option<&CefString>) -> c_int {
            let text = "fn not_a_callback() {";
            1
        }
        fn on_before_unload_dialog(&self) -> c_int { 1 }
    }
}`
		expect(cefCallbacks(source)).toEqual([
			"JsdialogHandler.on_jsdialog",
			"JsdialogHandler.on_before_unload_dialog",
		])
	})
})

describe("webKitCallbacks", () => {
	it("names a delegate method by its labels and type, or by the selector it says it is", () => {
		const source = `
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {}
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {}
  func webView(
    _ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) {}
  func webViewDidClose(_ view: WKWebView) {}
  @objc(_webView:requestGeolocationPermissionForFrame:decisionHandler:)
  func geolocation(_ view: WKWebView, frame: WKFrameInfo) {}`
		expect(webKitCallbacks(source)).toEqual([
			"webView:decidePolicyFor:WKNavigationAction",
			"webView:didFinish:WKNavigation",
			"webView:navigationAction:WKNavigationAction",
			"webViewDidClose",
			"_webView:requestGeolocationPermissionForFrame:decisionHandler:",
		])
	})
})

describe("problems", () => {
	const files = new Map([
		["apps/shell/src/engine/trial/pages.ts", `export const checkPages = Effect.fn("Trial.checkPages")`],
		[
			"apps/shell/src/engine/trial/features.ts",
			`export const checkUnrun = Effect.fn("Trial.checkUnrun")`,
		],
		["apps/shell/src/rune/Rune.ts", `yield* checkPages(page)\nconsole.log("Popup closed from script")`],
		["apps/ui/src/Downloads.play.test.ts", `it("cancels a partial download", () => {})`],
	])
	const sources = {
		implemented: new Map([
			["chromium", ["JsdialogHandler.on_jsdialog", "FindHandler.on_find_result"]],
			["webkit", ["webViewDidClose"]],
		]),
		read: (file: string) => files.get(file),
	}
	const table = (...rows: ReadonlyArray<string>) => readTable(rows.join("\n"))

	it("passes a table with a row for every callback, each naming a test that is there", () => {
		const rows = table(
			"# engine\tcallback\tcovered\truns\twhat",
			"chromium\tJsdialogHandler.on_jsdialog\ttrial checkPages\thidden\talert",
			"chromium\tFindHandler.on_find_result\tplay apps/ui/src/Downloads.play.test.ts::cancels a partial download\t-\tfind",
			'webkit\twebViewDidClose\tsmoke "Popup closed from script"\thidden\twindow.close()',
			"chromium\tPrintHandler.on_print_dialog\tgap: not implemented\t-\twindow.print()",
		)
		expect(problems(rows, sources)).toEqual([])
	})

	it("fails a callback with no row, and a row whose test is not there or not run", () => {
		const rows = table(
			"chromium\tJsdialogHandler.on_jsdialog\ttrial checkUnrun\thidden\talert",
			"chromium\tFindHandler.on_find_result\tplay apps/ui/src/Downloads.play.test.ts::finds\t-\tfind",
		)
		expect(problems(rows, sources)).toEqual([
			"line 1: chromium JsdialogHandler.on_jsdialog: the trial check checkUnrun is not run by apps/shell/src/rune/Rune.ts",
			'line 2: chromium FindHandler.on_find_result: no test named "finds" in apps/ui/src/Downloads.play.test.ts',
			"webkit webViewDidClose is implemented but has no row in tests/page-features.tsv",
		])
	})

	it("fails a row that gives no reason, or says it runs in a window when nothing checks it there", () => {
		const rows = table(
			"chromium\tJsdialogHandler.on_jsdialog\tn/a:\t-\talert",
			"chromium\tFindHandler.on_find_result\tgap: untested\thidden\tfind",
			'webkit\twebViewDidClose\tsmoke "Popup closed"\t-\twindow.close()',
		)
		expect(problems(rows, sources)).toEqual([
			"line 1: chromium JsdialogHandler.on_jsdialog names no test, and no `n/a: why` or `gap: why`",
			"line 2: chromium FindHandler.on_find_result runs `hidden`: say `-` for no trial check",
			"line 3: webkit webViewDidClose runs `-`: say `hidden` or `visible` for a trial check",
		])
	})
})
