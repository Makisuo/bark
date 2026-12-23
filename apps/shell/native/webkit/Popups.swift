import BarkHost
import AppKit
import WebKit

private final class PopupWindow: NSWindow {
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if event.modifierFlags.intersection([.command, .option, .control, .shift]) == .command,
      event.charactersIgnoringModifiers == "w"
    {
      performClose(nil)
      return true
    }
    return super.performKeyEquivalent(with: event)
  }
}

// Feature-sized windows need WebKit's supplied configuration to keep window.opener
// and the page's profile. Ordinary target=_blank links still go through Bark's tab/Peek policy.
final class PagePopups: NSObject, WKUIDelegate, WKNavigationDelegate, NSWindowDelegate {
  private let id: Int
  private var windows: [NSWindow: NSKeyValueObservation] = [:]
  /// What the page and its windows say with `alert`, `confirm` and `prompt`.
  let dialogs = PageDialogs()
  init(_ id: Int) { self.id = id }

  @objc(_webView:willCloseLocalInspector:)
  func willCloseInspector(_ view: WKWebView, inspector: NSObject) {
    if let tab = pages[id], tab.view === view { tab.inspectorClosed() }
  }

  func webView(
    _ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures features: WKWindowFeatures
  ) -> WKWebView? {
    guard action.targetFrame == nil, let url = action.request.url else { return nil }
    guard
      features.width != nil || features.height != nil
        || features.toolbarsVisibility?.boolValue == false
    else {
      // A place chosen in the page's menu, or the one the link was pressed for: a tab in front
      // unless a modifier or the middle button says otherwise.
      if !LinkMenu.shared.take(id, url) {
        engineLine.emit(
          "Open", id,
          ["url": url.absoluteString, "disposition": linkDisposition(action) ?? "ForegroundTab"])
      }
      return nil
    }
    guard ["https", "http", "about"].contains(url.scheme ?? "") else { return nil }
    return window(
      configuration, beside: view,
      NSSize(
        width: CGFloat(features.width?.doubleValue ?? 540),
        height: CGFloat(features.height?.doubleValue ?? 640)))
  }

  /// A window of the page's own for `url`, with no tie to the page: a link pressed for a window.
  func open(_ url: URL, beside view: WKWebView) {
    guard ["https", "http", "about"].contains(url.scheme ?? ""),
      let configuration = view.configuration.copy() as? WKWebViewConfiguration
    else { return }
    window(configuration, beside: view, NSSize(width: 1000, height: 720)).load(URLRequest(url: url))
  }

  @discardableResult
  private func window(
    _ configuration: WKWebViewConfiguration, beside view: WKWebView, _ wanted: NSSize
  ) -> WKWebView {
    let screen = view.window?.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? view.frame
    let size = NSSize(
      width: min(screen.width, max(320, wanted.width)),
      height: min(screen.height - 40, max(240, wanted.height)))
    let frame = NSRect(origin: .zero, size: size)
    let window = PopupWindow(
      contentRect: frame, styleMask: [.titled, .closable, .resizable, .miniaturizable],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.contentMinSize = NSSize(width: 320, height: 240)
    let page = WKWebView(frame: frame, configuration: configuration)
    page.uiDelegate = self
    page.navigationDelegate = self
    window.contentView = page
    windows[window] = page.observe(\.url, options: [.initial, .new]) { [weak window] page, _ in
      window?.title = page.url?.host ?? "Bark"
    }
    window.center()
    window.makeKeyAndOrderFront(nil)
    return page
  }

  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    // A window the page opened asks as its page does: of a link for another app, and of one
    // pressed for a tab; and it waits, as its page does, for the site's cookies.
    let policy = pagePolicy(id, view, action) ?? (action.shouldPerformDownload ? .download : .allow)
    guard policy == .allow else { return decisionHandler(policy) }
    beforeNavigating(id, action) { decisionHandler($0 ? .allow : .cancel) }
  }

  func webView(
    _ view: WKWebView, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) { answerChallenge(id, view, challenge, navigating: nil, completionHandler) }

  func webView(
    _ view: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
  ) {
    if agentAsks(id, "alert", message, nil, { _, _ in completionHandler() }) { return }
    dialogs.ask(view, frame, message, buttons: ["OK"]) { _ in completionHandler() }
  }

  func webView(
    _ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) {
    if agentAsks(id, "confirm", message, nil, { accepted, _ in completionHandler(accepted) }) { return }
    dialogs.ask(view, frame, message, buttons: ["OK", "Cancel"], completionHandler)
  }

  func webView(
    _ view: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
    defaultText: String?, initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (String?) -> Void
  ) {
    if agentAsks(id, "prompt", prompt, defaultText ?? "", { accepted, text in
      completionHandler(accepted ? (text ?? defaultText ?? "") : nil)
    }) { return }
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
    field.stringValue = defaultText ?? ""
    dialogs.ask(view, frame, prompt, buttons: ["OK", "Cancel"], field: field) { accepted in
      completionHandler(accepted ? field.stringValue : nil)
    }
  }

  /// `window.close()`, where WebKit lets a page close itself. A window the page opened closes; the
  /// page's own view is in the browser's window, which is not the page's to close: its tab is.
  func webViewDidClose(_ view: WKWebView) {
    if let window = view.window, windows[window] != nil {
      window.close()
    } else if view === pages[id]?.view {
      engineLine.emit("Close", id)
    }
  }

  // WebKit shows no panel of its own: without this a page's file input does nothing.
  func webView(
    _ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    // Files an agent staged for the page (`DOM.setFileInputFiles`), in place of the panel.
    if let staged = agentFiles(id) { return completionHandler(staged) }
    guard let window = view.window else {
      completionHandler(nil)
      return
    }
    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.beginSheetModal(for: window) { response in
      completionHandler(response == .OK ? panel.urls : nil)
    }
  }

  /// A page's own Print button (`window.print()`), whose script waits until the person is done with it. The
  /// frame that asked is what prints: a receipt is often in one of its own. A page that asks again and again
  /// is stopped as one that keeps alerting is, and nobody is there to print a page an agent works in.
  @objc(_webView:printFrame:pdfFirstPageSize:completionHandler:)
  func printFrame(
    _ view: WKWebView, frame: NSObject, pdfFirstPageSize: CGSize, completionHandler: @escaping () -> Void
  ) {
    guard !agentWorks(id, view), dialogs.mayAsk() else { return completionHandler() }
    printPage(view, frame: frame) { [dialogs] in
      dialogs.ended()
      completionHandler()
    }
  }

  // The camera, the microphone and the location, which the site's settings or its tab's prompt
  // answer (`askPermission`), for the page and the windows it opened alike.

  @available(macOS 12.0, *)
  func webView(
    _ view: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    let permissions: [String]
    switch type {
    case .camera: permissions = ["Camera"]
    case .microphone: permissions = ["Microphone"]
    case .cameraAndMicrophone: permissions = ["Camera", "Microphone"]
    @unknown default: permissions = []
    }
    askPermission(id, permissions, origin, frame) { decisionHandler($0 ? .grant : .deny) }
  }

  @available(macOS 27.0, *)
  func webView(
    _ view: WKWebView, requestGeolocationPermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    askPermission(id, ["Location"], origin, frame) { decisionHandler($0 ? .grant : .deny) }
  }

  /// The location before macOS 27, which has no public delegate for it: WebKit's own name, asked
  /// only where WebKit still has it (`docs/engines.md`).
  @objc(_webView:requestGeolocationPermissionForFrame:decisionHandler:)
  func geolocation(
    _ view: WKWebView, frame: WKFrameInfo, decisionHandler: @escaping (Bool) -> Void
  ) {
    askPermission(id, ["Location"], frame.securityOrigin, frame, decisionHandler)
  }

  func windowWillClose(_ notification: Notification) {
    guard let window = notification.object as? NSWindow else { return }
    windows.removeValue(forKey: window)
    (window.contentView as? WKWebView)?.stopLoading()
    window.contentView = nil
  }

  func closeAll() {
    dialogs.dismiss()
    for window in Array(windows.keys) { window.close() }
  }
}

// A popup's downloads are its opener's page's: they go where a tab's do (`webkit/Pages.swift`).
extension PagePopups {
  func webView(
    _ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    decisionHandler(keptAsFile(response) ? .download : .allow)
  }
  func webView(
    _ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) { transfers.adopt(download, from: view, page: id) }
  func webView(
    _ view: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) { transfers.adopt(download, from: view, page: id) }
  @objc(_webView:contextMenuDidCreateDownload:)
  func contextMenu(_ view: WKWebView, didCreate download: WKDownload) {
    transfers.adopt(download, from: view, page: id)
  }
}
