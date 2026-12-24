import AppKit
import BarkHost
import ImageIO
import UniformTypeIdentifiers
import WebKit

var stores = [String: WKWebsiteDataStore]()
/// Tells the shell each time a profile's cookies change in WebKit (`CookiesChanged`), which syncs them
/// with Bark's cookie store (`cookie-sync.ts`). WebKit holds its observers weakly: `cookieWatches` keeps them.
final class CookieWatch: NSObject, WKHTTPCookieStoreObserver {
  let profile: String
  private struct Key: Hashable {
    let name: String
    let domain: String
    let path: String
  }
  private var previous = [Key: [String: Any]]()
  private var cursor: String?
  private var dirty = true
  private var refreshed = Date.distantPast
  private var inFlight = false
  private var pending = [(WKHTTPCookieStore, String?, Int)]()
  func invalidate() { dirty = true }

  /// WebKit's observer invalidates the snapshot. A clean cursor needs no IPC to the network process.
  /// Serializes `getAllCookies` reads so concurrent callbacks cannot reorder and overwrite `previous`/`cursor`.
  func changes(_ jar: WKHTTPCookieStore, after: String?, serial: Int) {
    if inFlight {
      pending.append((jar, after, serial))
      return
    }
    if let cursor, cursor == after, !dirty, Date().timeIntervalSince(refreshed) < 0.25 {
      engineLine.reply(serial, ["base": cursor, "cursor": cursor, "cookies": [Object]()] as Object)
      return
    }
    inFlight = true
    dirty = false
    jar.getAllCookies { cookies in
      let base = after == self.cursor ? after : nil
      var next = [Key: Object]()
      var changes = [Object]()
      for cookie in cookies {
        let details = cookieDetails(cookie)
        if details["partitioned"] as? Bool == true { continue }
        let key = Key(name: cookie.name, domain: cookie.domain.lowercased(), path: cookie.path)
        next[key] = details
        if base == nil || (self.previous[key] as NSDictionary?)?.isEqual(to: details) != true {
          changes.append(details)
        }
      }
      if base != nil {
        for (key, var deleted) in self.previous where next[key] == nil {
          deleted["value"] = ""
          deleted["expirationDate"] = 1
          changes.append(deleted)
        }
      }
      let cursor = UUID().uuidString
      self.previous = next
      self.cursor = cursor
      self.refreshed = Date()
      self.inFlight = false
      engineLine.reply(serial, ["base": base as Any? ?? NSNull(), "cursor": cursor, "cookies": changes] as Object)
      if !self.pending.isEmpty {
        let (nextJar, nextAfter, nextSerial) = self.pending.removeFirst()
        self.changes(nextJar, after: nextAfter, serial: nextSerial)
      }
    }
  }
  init(_ profile: String) { self.profile = profile }
  func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
    invalidate()
    engineLine.emit("CookiesChanged", 0, ["profile": profile])
  }
}
var cookieWatches = [String: CookieWatch]()
/// A profile's website data: kept on disk under `store`, a UUID, from macOS 14, and in memory otherwise.
/// A profile without one is private or experimental and never shares Safari's or Electron's data.
func dataStore(_ profile: String, _ id: String?) -> WKWebsiteDataStore {
  if let existing = stores[profile] { return existing }
  var made = WKWebsiteDataStore.nonPersistent()
  if #available(macOS 14.0, *), let id, let uuid = UUID(uuidString: id) {
    made = WKWebsiteDataStore(forIdentifier: uuid)
  }
  stores[profile] = made
  let watch = CookieWatch(profile)
  made.httpCookieStore.add(watch)
  cookieWatches[profile] = watch
  return made
}
/// A cookie as both engines give and take it (`CookieDetails`): one for its host alone has no `domain`.
func cookieDetails(_ cookie: HTTPCookie) -> [String: Any] {
  let shared = cookie.domain.hasPrefix(".")
  let host = shared ? String(cookie.domain.dropFirst()) : cookie.domain
  var details: [String: Any] = [
    "url": "\(cookie.isSecure ? "https" : "http")://\(host)\(cookie.path)",
    "name": cookie.name, "value": cookie.value, "path": cookie.path,
    "secure": cookie.isSecure, "httpOnly": cookie.isHTTPOnly,
    // WebKit reads `SameSite=None` as no policy, and sends a cookie without one cross-site, as None does.
    "sameSite": cookie.sameSitePolicy == .sameSiteStrict
      ? "strict"
      : cookie.sameSitePolicy == .sameSiteLax
        ? "lax" : cookie.isSecure ? "no_restriction" : "unspecified",
  ]
  if shared { details["domain"] = cookie.domain }
  if let expires = cookie.expiresDate { details["expirationDate"] = expires.timeIntervalSince1970 }
  // One kept for the site whose page set it (CFNetwork names its partition), which Bark's store leaves out.
  if let partition = cookie.properties?[HTTPCookiePropertyKey("StoragePartition")] as? String,
    !partition.isEmpty
  {
    details["partitioned"] = true
  }
  return details
}
/// The cookie `details` describe. Without a domain it is the URL's host's alone.
func makeCookie(_ details: [String: Any]) -> HTTPCookie? {
  guard let name = details["name"] as? String, let value = details["value"] as? String,
    let url = (details["url"] as? String).flatMap({ URL(string: $0) })
  else { return nil }
  var properties: [HTTPCookiePropertyKey: Any] = [
    .name: name, .value: value, .path: details["path"] as? String ?? "/", .originURL: url,
  ]
  if let domain = details["domain"] as? String { properties[.domain] = domain }
  if details["secure"] as? Bool == true { properties[.secure] = "TRUE" }
  if details["httpOnly"] as? Bool == true { properties[HTTPCookiePropertyKey("HttpOnly")] = "TRUE" }
  if let expires = details["expirationDate"] as? Double {
    properties[.expires] = Date(timeIntervalSince1970: expires)
  }
  switch details["sameSite"] as? String {
  case "lax": properties[.sameSitePolicy] = HTTPCookieStringPolicy.sameSiteLax.rawValue
  case "strict": properties[.sameSitePolicy] = HTTPCookieStringPolicy.sameSiteStrict.rawValue
  default: break
  }
  return HTTPCookie(properties: properties)
}
/// A web page's view, which tells Bark of the keys it acts on (`PageHandlers.keyDown`). The page gets
/// them too: WebKit hands a key to the page before it can say whether the page used it.
final class PageWebView: WKWebView {
  var keyDown: ((NSEvent) -> Void)?
  override func keyDown(with event: NSEvent) {
    // A ⌘ or ⌃ key the page left can come back as a key down WebKit sends again: Bark's to run.
    if offeredAgain(event) { return }
    if let key = pressed(event) { offered = key }
    keyDown?(event)
    super.keyDown(with: event)
  }
  /// The ⌘ key WebKit is offering the page, by when it was pressed and what was pressed. WebKit offers it
  /// again once the page has left it unused, and that second offer is Bark's to run (`afterPage`): a Prefer
  /// Websites or Use Both shortcut. The second offer may come as another event, so it is matched by value.
  private var offered: (time: TimeInterval, code: UInt16, flags: UInt)?
  /// Whether the page has the keyboard: it, or a view of WebKit's inside it, is the first responder.
  private var hasKeys: Bool {
    guard let responder = window?.firstResponder as? NSView else { return false }
    return responder === self || responder.isDescendant(of: self)
  }
  /// The key as `offered` notes it, when it is a ⌘ or ⌃ key for the page with the keyboard.
  private func pressed(_ event: NSEvent) -> (time: TimeInterval, code: UInt16, flags: UInt)? {
    let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
    guard event.type == .keyDown, !flags.intersection([.command, .control]).isEmpty, hasKeys,
      !isHiddenOrHasHiddenAncestor
    else { return nil }
    return (time: event.timestamp, code: event.keyCode, flags: flags.rawValue)
  }
  /// The second offer of a key the page had, which Bark runs (`afterPage`). Whether Bark took it.
  private func offeredAgain(_ event: NSEvent) -> Bool {
    guard let key = pressed(event), let offered, offered == key else { return false }
    self.offered = nil
    return pageLeftKey(event)
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    // AppKit offers a key equivalent to every view in the window: only the page with the keyboard counts.
    if offeredAgain(event) { return true }
    let took = super.performKeyEquivalent(with: event)
    // Taken by WebKit, the key went to the page: a second offer is the page leaving it.
    if took, let key = pressed(event) { offered = key }
    return took
  }
  /// The keyboard arriving in the page, by a click or by Tab, so the pane of a split it is in
  /// becomes the focused one (`PageEvent.Focused`).
  var focused: (() -> Void)?
  override func becomeFirstResponder() -> Bool {
    let became = super.becomeFirstResponder()
    if became { focused?() }
    return became
  }
  /// WebKit's menu for what was pressed, about to open: Bark's link items go in (`LinkMenu`).
  override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
    super.willOpenMenu(menu, with: event)
    if agentClosesMenu(self, menu) { return }
    LinkMenu.shared.customise(menu)
    menuOpening?(menu, convert(event.locationInWindow, from: nil))
  }
  /// The page's menu about to open, for its profile's own items (`PageMenus`).
  var menuOpening: ((NSMenu, NSPoint) -> Void)?
  /// The page came on screen, where what it waited to say can be shown (`PageDialogs`).
  var shown: (() -> Void)?
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    shown?()
  }
  override func viewDidUnhide() {
    super.viewDidUnhide()
    shown?()
  }
}

/// Where a page is in WebKit's own Back and Forward, as the shell was last told.
///
/// WebKit moves along its list without being asked: a swipe, the page's `history.back()`, a
/// `pushState`. Each time the page is somewhere new, `step` says how it got there from where it was,
/// in terms that hold whatever the shell's own list has that WebKit's lacks (a tab woken with a
/// saved history).
final class Trail {
  private var items = [WKBackForwardListItem]()
  private var position = -1
  private var address: URL?

  /// How the list moved since it was last read, as an event's fields: `Push` for a new entry after
  /// the one it was on, `Replace` for one in that entry's place, `Move` `by` so many entries along
  /// those there were. `nil` when it is where it was.
  func step(_ list: WKBackForwardList) -> Object? {
    guard let current = list.currentItem else { return nil }
    let back = list.backList
    let was = (items, position, address)
    items = back + [current] + list.forwardList
    position = back.count
    address = current.url
    if let at = was.0.firstIndex(where: { $0 === current }) {
      if at != was.1 { return ["entry": "Move", "by": at - was.1] }
      return current.url == was.2 ? nil : ["entry": "Replace"]
    }
    // The entry it was on, now just behind this one, was pushed past. Asked first: a list WebKit
    // keeps full (100 entries) drops its oldest for a new one, which leaves as many behind it.
    if was.1 >= 0, was.1 < was.0.count, back.last === was.0[was.1] { return ["entry": "Push"] }
    // An entry WebKit put where the last one was (`location.replace`) leaves as many behind it.
    return ["entry": was.1 >= 0 && back.count == was.1 ? "Replace" : "Push"]
  }
}

final class Tab: NSObject, WKNavigationDelegate, WKScriptMessageHandler,
  WKScriptMessageHandlerWithReply
{
  let id: Int
  lazy var popups = PagePopups(id)
  var iconNavigation = 0
  let host = PageState()
  private let trail = Trail()
  /// A new document is on its way and has not committed: until it does, what changes is its doing,
  /// not the shown page moving within itself.
  private var provisional = false
  /// The shell sent the page along its list (`travel`), and WebKit has yet to say whether that is
  /// a new document or a move within this one.
  private var travelling = false
  private var loading: NSKeyValueObservation?
  /// How far the load the shell was told of (`Start`) is: it hears the end of every one.
  private enum Load { case none, started, committed }
  private var load = Load.none
  /// Stop Loading was asked for, and the shell has yet to hear that the load is over.
  var stopping = false
  private var watchingSound = false
  let view: WKWebView
  // WebKit can release named worlds between evaluations. Keep each one for the tab's lifetime
  // so isolated scripts can observe their own state across calls, including video frame counts.
  private var worlds = [Int: WKContentWorld]()
  func scriptWorld(_ id: Int?) -> WKContentWorld {
    guard let id else { return .page }
    if let world = worlds[id] { return world }
    let world = WKContentWorld.world(name: "Bark-\(id)")
    worlds[id] = world
    return world
  }
  /// The world the shell's scripts run in each frame (`runFrames`): apart from the page's, which can neither
  /// call them nor see what they keep.
  private let framesWorld = WKContentWorld.world(name: "BarkFrames")
  /// The page's frames with a document now, each by the name its document gave itself in `framesWorld`.
  private var frames = [String: WKFrameInfo]()
  var title: NSKeyValueObservation?
  var address: NSKeyValueObservation?
  private var keySerial = 0
  private var keyReply: ((Any?, String?) -> Void)?
  /// The scripts its documents run from the start: the security key's and the media player's, given
  /// as it is made, and the ad and tracker blocking's, which `Blocking` changes.
  private let keyScript: String?
  private let mediaScript: String?
  /// Bark's isolated world's script (`isolated-page.ts`), given as it is made.
  private let isolatedScript: String?
  private var sessionScript: WKUserScript?
  func prepareSession(_ code: String) {
    discardSessionScript()
    let script = WKUserScript(
      source: code, injectionTime: .atDocumentStart, forMainFrameOnly: true,
      in: WKContentWorld.world(name: "BarkTabStorage"))
    sessionScript = script
    view.configuration.userContentController.addUserScript(script)
  }
  func discardSessionScript() {
    guard let script = sessionScript else { return }
    sessionScript = nil
    let controller = view.configuration.userContentController
    if !WebKitPrivate.removeUserScript(controller, script) {
      controller.removeAllUserScripts()
      addScripts()
      for script in blockingScripts { controller.addUserScript(script) }
    }
  }
  /// The profile it is in, whose paused sites are its.
  private let profile: String
  /// The host whose blocking its content-blocker lists and scripts are set for (`blockLoads`), those
  /// lists, and those scripts.
  private var blockingHost: String?
  private var blockingLists = [WKContentRuleList]()
  private var blockingScripts = [WKUserScript]()
  /// Scripts agent control gives its documents (`Agent.swift`), kept when it sets its own again.
  private var addedScripts = [WKUserScript]()
  init(
    _ id: Int, _ profile: String, _ storeId: String?, _ keyScript: String?, _ mediaScript: String?,
    _ isolatedScript: String?, _ extensions: Bool
  ) {
    self.id = id
    self.profile = profile
    self.keyScript = keyScript
    self.mediaScript = mediaScript
    self.isolatedScript = isolatedScript
    let config = WKWebViewConfiguration()
    // EZDRM selects its public FairPlay demo by user agent. Only the opt-in test needs this.
    let environment = ProcessInfo.processInfo.environment
    if environment["BARK_TRIAL_FAIRPLAY"] == "1" {
      config.applicationNameForUserAgent = "Bark/1.0 Safari/605.1.15"
    }
    config.websiteDataStore = dataStore(profile, storeId)
    if #available(macOS 15.4, *), extensions {
      config.webExtensionController = ExtensionHost.get(profile, storeId)?.controller
    }
    // Without it a video's full screen button, and `requestFullscreen`, do nothing.
    config.preferences.isElementFullscreenEnabled = true
    pagePreferences(config.preferences)
    // A page's source, which WebKit has no page of its own for (`SourcePages`).
    if !WKWebView.handlesURLScheme("view-source") {
      config.setURLSchemeHandler(sourcePages, forURLScheme: "view-source")
    }
    if config.applicationNameForUserAgent?.contains("Safari/") != true {
      config.applicationNameForUserAgent = safariToken
    }
    let page = PageWebView(
      frame: NSRect(x: 0, y: 0, width: 900, height: 700), configuration: config)
    view = page
    super.init()
    // A headless run's window is under whatever the person has open, and WebKit holds a covered page's
    // request for the camera, and its drawing, until it is seen. Chromium is told the same (`app.rs`).
    if headless { WebKitPrivate.setBool(page, "_setWindowOcclusionDetectionEnabled:", false) }
    // Two fingers swiped go Back and Forward, and pinched or double-tapped zoom, as in Safari.
    page.allowsBackForwardNavigationGestures = true
    page.allowsMagnification = true
    // WebKit's inspector opens in the window (`openInspector`), and Safari's Develop menu lists
    // the page too.
    if #available(macOS 13.3, *) { page.isInspectable = true }
    if keyScript != nil {
      config.userContentController.addScriptMessageHandler(
        self, contentWorld: .page, name: "securityKey")
    }
    if mediaScript != nil {
      config.userContentController.add(self, contentWorld: .page, name: "barkMedia")
    }
    // Each frame's document names itself in Bark's own world, where the page cannot, as it comes and goes,
    // and back from the back-forward cache: the frames the shell's scripts run in (`runFrames`).
    config.userContentController.add(self, contentWorld: framesWorld, name: "barkFrames")
    // Bark's isolated world (`isolated-page.ts`): its handler is that world's alone, so the page's own
    // scripts can neither call it nor make the events its scripts trust. Its script is `addScripts`'.
    if isolatedScript != nil {
      config.userContentController.add(self, contentWorld: isolatedWorld, name: "barkIsolated")
    }
    addScripts()
    blockLoads(nil)
    // Escape closes what Bark lays over the page (Peek, a permission prompt), as it does over Chromium's.
    page.keyDown = { [weak self] event in
      if let self, event.keyCode == 53 { engineLine.emit("KeyDown", self.id, ["key": "Escape"]) }
    }
    page.focused = { [weak self] in
      if let self { engineLine.emit("Focus", self.id) }
    }
    page.shown = { [weak self] in self?.popups.dialogs.advance() }
    page.menuOpening = { [weak self] menu, point in
      self?.routeInspector(menu, at: point)
      if let self { PageMenus.shared.customise(menu, page: self.id, profile: profile) }
    }
    watchFullscreen()
    view.uiDelegate = popups
    view.navigationDelegate = self
    view.wantsLayer = true
    view.layer?.masksToBounds = true
    // A page moves within its document (`pushState`, a fragment, Back to either) with no word to
    // the navigation delegate: only its address, and its place in the list, say so.
    address = view.observe(\.url, options: .new) { [weak self] view, _ in
      guard let self, !self.provisional, !self.travelling else { return }
      // A page that is not loading moved within itself. One that is may be a new document just
      // starting, whose address WebKit shows before it tells the delegate, in the same turn.
      if !view.isLoading {
        self.movedWithin()
        return
      }
      DispatchQueue.main.async { [weak self] in
        if let self, !self.provisional, !self.travelling { self.movedWithin() }
      }
    }
    loading = view.observe(\.isLoading, options: .new) { [weak self] view, _ in
      guard let self, !view.isLoading else { return }
      // A move along the list that the shell asked for and no document followed has ended
      // within the page once WebKit is done with it. One that went nowhere was stopped.
      if self.travelling {
        self.travelling = false
        if !self.provisional && !self.movedWithin() { self.stopped() }
      }
      // WebKit is done before it tells the delegate, in the same turn. Asked after that turn, a
      // load nobody ended is one WebKit will say no more of: a page back from its cache as it
      // was left mid-load never finishes, and a load that was stopped is not said to have failed.
      DispatchQueue.main.async { [weak self] in self?.settle() }
    }
    // WebKit empties the title as the next document commits, before it says that it has: that is
    // not the page being left losing its name.
    title = view.observe(\.title, options: .new) { [weak self] view, _ in
      if let self, !self.provisional, let text = view.title {
        engineLine.emit("Title", self.id, ["title": text])
      }
    }
    watchSound()
  }
  /// Its own documents' scripts from the start, as it is made. A browser extension's content scripts go in
  /// the same controller (`ExtensionHost`), so it removes none but its blocking scripts after.
  func addScripts() {
    let controller = view.configuration.userContentController
    if let keyScript {
      controller.addUserScript(
        WKUserScript(source: keyScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    // The sidebar's media player and Picture in Picture's back-to-tab button (`media-page.ts`), in the
    // page's world, where its Media Session is, and in every frame.
    if let mediaScript {
      controller.addUserScript(
        WKUserScript(source: mediaScript, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    }
    // Each frame's document names itself in Bark's own world (`barkFrames`, added as the page is made).
    controller.addUserScript(
      WKUserScript(
        source: """
          (() => {
            // Not crypto.randomUUID, which an http: page has none of.
            const name = [...crypto.getRandomValues(new Uint32Array(4))].map((n) => n.toString(36)).join("-")
            const say = (state) => window.webkit.messageHandlers.barkFrames.postMessage({ name, state })
            say("new")
            addEventListener("pageshow", (event) => { if (event.persisted) say("back") })
            addEventListener("pagehide", () => say("gone"))
          })()
          """,
        injectionTime: .atDocumentStart, forMainFrameOnly: false, in: framesWorld))
    // Bark's isolated world (`isolated-page.ts`), in every frame.
    if let isolatedScript {
      controller.addUserScript(
        WKUserScript(
          source: isolatedScript, injectionTime: .atDocumentStart, forMainFrameOnly: false,
          in: isolatedWorld))
    }
    if let sessionScript { controller.addUserScript(sessionScript) }
    for script in addedScripts { controller.addUserScript(script) }
  }
  /// Its documents' blocking scripts from the next on (`page-script.ts`): none on a paused site. The
  /// scriptlets run in the page's world, where what they change is; the hiding in Bark's own, where the
  /// page sees none of its rules. A document already loaded keeps the ones it ran.
  private func setBlockingScripts(paused: Bool) {
    let controller = view.configuration.userContentController
    let wanted = paused ? [] : Blocking.shared.scripts
    guard wanted != blockingScripts else { return }
    if WebKitPrivate.answers(controller, "_removeUserScript:") {
      for script in blockingScripts { _ = WebKitPrivate.removeUserScript(controller, script) }
    } else {
      // No way to take out one script: all go, and its own come back.
      controller.removeAllUserScripts()
      addScripts()
    }
    blockingScripts = wanted
    for script in wanted { controller.addUserScript(script) }
  }
  /// A script for its documents from the start, beside its own.
  func addScript(_ script: WKUserScript) {
    addedScripts.append(script)
    view.configuration.userContentController.addUserScript(script)
  }
  /// Sets its content-blocker lists and scripts for a page on `host`: none for a site its profile paused,
  /// or a site under it. Lists others gave it (agent control's script host) stay.
  func blockLoads(_ host: String?) {
    blockingHost = host
    let paused = host.map { Blocking.shared.isPaused(profile, $0) } == true
    setBlockingScripts(paused: paused)
    let controller = view.configuration.userContentController
    let lists = paused ? [] : Blocking.shared.lists
    guard lists != blockingLists else { return }
    for list in blockingLists { controller.remove(list) }
    blockingLists = lists
    for list in blockingLists { controller.add(list) }
  }
  /// The blocking changed: the lists from now on, and the scripts from the next document.
  func blockingChanged() {
    blockLoads(blockingHost ?? view.url?.host?.lowercased())
  }
  func answerKey(_ serial: Int? = nil, _ value: String = "null") {
    guard serial == nil || serial == keySerial else { return }
    let reply = keyReply
    keyReply = nil
    reply?(value, nil)
  }
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping (Any?, String?) -> Void
  ) {
    let source = message.frameInfo.securityOrigin
    guard message.webView === view, message.frameInfo.isMainFrame,
      message.name == "securityKey", let request = message.body as? String,
      request.utf8.count <= 262144, source.protocol == "https", !source.host.isEmpty
    else {
      replyHandler("null", nil)
      return
    }
    let port = source.port == 0 || source.port == 443 ? "" : ":\(source.port)"
    let origin = "https://\(source.host)\(port)"
    if request.isEmpty {
      answerKey()
      replyHandler("null", nil)
    } else {
      // A certificate the person chose to go past must never let its site ask for a credential.
      if certificateFailed(source.host, source.port) {
        replyHandler("null", nil)
        return
      }
      guard keyReply == nil, view.window?.isKeyWindow == true, !view.isHiddenOrHasHiddenAncestor,
        let url = view.url, url.scheme == "https", url.host == source.host,
        (url.port ?? 443) == (source.port == 0 ? 443 : source.port)
      else {
        replyHandler("null", nil)
        return
      }
      keyReply = replyHandler
    }
    keySerial += 1
    engineLine.emit("SecurityKey", id, ["serial": keySerial, "origin": origin, "request": request])
  }
  func dispose() {
    closeInspector()
    answerKey()
    view.configuration.userContentController.removeScriptMessageHandler(
      forName: "barkMedia", contentWorld: .page)
    view.configuration.userContentController.removeScriptMessageHandler(
      forName: "barkIsolated", contentWorld: isolatedWorld)
    view.configuration.userContentController.removeScriptMessageHandler(
      forName: "securityKey", contentWorld: .page)
    // The controller keeps its handlers, and this tab with them, until they are taken away.
    view.configuration.userContentController.removeScriptMessageHandler(
      forName: "barkFrames", contentWorld: framesWorld)
    view.configuration.userContentController.removeScriptMessageHandler(
      forName: "barkCall", contentWorld: .page)
    view.configuration.userContentController.removeScriptMessageHandler(
      forName: "barkConsole", contentWorld: .page)
    frames.removeAll()
    popups.closeAll()
    keepPage(id, view)
    host.watching = nil
    forgetQuestions(of: id)
    unwatchSound()
    loading = nil
    address = nil
    title = nil
    view.navigationDelegate = nil
    view.stopLoading()
    removeView()
  }
  /// What a page says of its media (`media-page.ts`), as `Message` on the shell's channel for it: a report
  /// from the main frame, a frame's own few words from any other, and that a video went back to its tab
  /// from any. The page's own script can
  /// say either too, so the shell decodes what it says before using it.
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    if message.webView === view, message.name == "barkFrames" {
      return heardFrame(message)
    }
    guard message.webView === view, let body = message.body as? [String: Any],
      let channel = body["channel"] as? String
    else { return }
    // Bark's isolated world says what a person did on the page: the link under the pointer, or a click
    // Bark answers itself (`link-page.ts`), from any frame; or a link dropped at the page's edge for Split
    // View (`split-link-page.ts`), from the main frame alone.
    if message.name == "barkIsolated" {
      guard message.world == isolatedWorld,
        channel == "link" || (channel == "splitLink" && message.frameInfo.isMainFrame),
        let report = body["payload"] as? [String: Any], JSONSerialization.isValidJSONObject(report),
        let data = try? JSONSerialization.data(withJSONObject: report), data.count <= 65536
      else { return }
      let said = channel == "link" ? "bark:link" : "bark:split-link"
      return engineLine.emit("Message", id, ["channel": said, "payload": report])
    }
    guard message.name == "barkMedia" else { return }
    switch channel {
    case "media":
      guard message.frameInfo.isMainFrame, let report = body["payload"] as? [String: Any],
        JSONSerialization.isValidJSONObject(report),
        let data = try? JSONSerialization.data(withJSONObject: report), data.count <= 65536
      else { return }
      engineLine.emit("Message", id, ["channel": "bark:media", "payload": report])
    case "frameMedia":
      // A frame inside the page says only whether it plays something a player is for, and whether its
      // video is in Picture in Picture: a small object, decoded by the shell.
      guard !message.frameInfo.isMainFrame, let report = body["payload"] as? [String: Any],
        JSONSerialization.isValidJSONObject(report),
        let data = try? JSONSerialization.data(withJSONObject: report), data.count <= 1024
      else { return }
      engineLine.emit("Message", id, ["channel": "bark:frame-media", "payload": report])
    case "backToTab":
      engineLine.emit("Message", id, ["channel": "bark:back-to-tab", "payload": NSNull()])
    default: return
    }
  }
  /// A frame's document named itself, went, or came back (`barkFrames`). A new document in the main frame
  /// is a new page: the frames of the one before are gone with it.
  private func heardFrame(_ message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let name = body["name"] as? String,
      let state = body["state"] as? String
    else { return }
    if state == "gone" {
      frames[name] = nil
      return
    }
    if state == "new", message.frameInfo.isMainFrame { frames.removeAll() }
    // A page that makes frames without end: past the first 256 standing, a new one is not run in.
    if frames.count >= 256, frames[name] == nil { return }
    frames[name] = message.frameInfo
  }
  /// Runs `code`, an expression, in every frame of the page, in `framesWorld`, as if the person had clicked,
  /// and gives each frame's result, or `NSNull` where it could not run: one answer a frame.
  /// WebKit runs every script an app runs as if the person had clicked: there is no running it in a frame
  /// without. It replies as the last frame answers. WebKit gives no word of a frame that never will (one
  /// gone mid-run, or hung), so a frame that has not answered in three seconds answers `NSNull`: the
  /// three seconds are a deadline, and a page whose frames all answer never waits on them.
  func runFrames(_ code: String, _ done: @escaping ([Any]) -> Void) {
    let each = Array(frames.values)
    if each.isEmpty { return done([]) }
    var results = [Any](repeating: NSNull(), count: each.count)
    var left = each.count
    var replied = false
    let reply = {
      if replied { return }
      replied = true
      done(results)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: reply)
    for (index, frame) in each.enumerated() {
      view.callAsyncJavaScript(
        "return (\n\(code)\n)", arguments: [:], in: frame, in: framesWorld
      ) { result in
        if replied { return }
        if case .success(let value) = result, JSONSerialization.isValidJSONObject([value]) {
          results[index] = value
        }
        left -= 1
        if left == 0 { reply() }
      }
    }
  }
  /// Runs one of the media player's buttons in the page, as if the person had clicked: a page's handler
  /// may play, which WebKit lets only a click do.
  func mediaAction(_ action: String) {
    guard ["play", "pause", "previoustrack", "nexttrack"].contains(action) else { return }
    view.callAsyncJavaScript(
      "const act = window[Symbol.for('bark.mediaAction')]; if (typeof act === 'function') act(action)",
      arguments: ["action": action], in: nil, in: .page, completionHandler: nil)
  }
  /// The media player's progress bar: seeks the page's media to `seconds` in (`media-page.ts`).
  func mediaSeek(_ seconds: Double) {
    guard seconds.isFinite, seconds >= 0 else { return }
    view.callAsyncJavaScript(
      "const seek = window[Symbol.for('bark.mediaSeek')]; if (typeof seek === 'function') seek(seconds)",
      arguments: ["seconds": seconds], in: nil, in: .page, completionHandler: nil)
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    let mainFrame = action.targetFrame?.isMainFrame == true
    if mainFrame {
      host.navigating = siteKey(url.host ?? "", url.port, secure: url.scheme != "http")
    }
    if let policy = pagePolicy(id, webView, action) {
      decisionHandler(policy)
      return
    }
    if !["https", "http", "about", "data", "blob"].contains(url.scheme ?? "") {
      decisionHandler(.cancel)
    } else if action.shouldPerformDownload {
      // A link with the `download` attribute: its file is kept, whatever it is.
      decisionHandler(.download)
    } else {
      beforeNavigating(id, action) { [weak self] allowed in
        // WebKit asks about a load even once it was stopped. Let go on, that one never starts and
        // never ends.
        let go = allowed && !(mainFrame && self?.stopping == true)
        // What the page loads is blocked as its new site's blocking says, before it asks for any of it;
        // a navigation that does not go on leaves the page's own as they were.
        if go, mainFrame { self?.blockLoads(url.host?.lowercased()) }
        decisionHandler(go ? .allow : .cancel)
      }
    }
  }
  /// Tells the shell where the page is now, if it moved within its document. Whether it had.
  @discardableResult
  private func movedWithin() -> Bool {
    guard var moved = trail.step(view.backForwardList),
      let url = view.backForwardList.currentItem?.url
    else { return false }
    moved["url"] = url.absoluteString
    engineLine.emit("InPage", id, moved)
    return true
  }
  /// WebKit is done loading: ends the load it said nothing more of, if there is one.
  private func settle() {
    guard !view.isLoading else { return }
    if stopping && load != .committed {
      // Stopped before its document was on its way, a load ends with no word from WebKit at all.
      provisional = false
      return stopped()
    }
    guard !provisional else { return }
    if load == .committed {
      finished()
    } else if load == .started {
      stopped()
    }
  }
  /// Stop Loading. The shell hears that the load ended whatever WebKit says of it.
  func stop() {
    stopping = true
    view.stopLoading()
    DispatchQueue.main.async { [weak self] in self?.settle() }
  }
  /// The shell hears that the load it waits for was stopped, with nothing to show for it.
  private func stopped() {
    load = .none
    stopping = false
    engineLine.emit(
      "Failed", id,
      ["message": "Stopped", "domain": NSURLErrorDomain, "code": NSURLErrorCancelled])
  }
  /// The page has loaded: once for each load, whether or not WebKit said so itself.
  private func finished() {
    // A response can set cookies without an observer callback before the next sync.
    cookieWatches[profile]?.invalidate()
    load = .none
    stopping = false
    if let title = view.title, !title.isEmpty { engineLine.emit("Title", id, ["title": title]) }
    engineLine.emit("Finish", id)
    resolveIcon()
  }
  /// Goes to an entry of WebKit's own list. Whether that is a new document is WebKit's to say.
  func travel(to item: WKBackForwardListItem) {
    travelling = true
    view.go(to: item)
  }
  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    answerKey()
    provisional = true
    travelling = false
    load = .started
    iconNavigation += 1
    engineLine.emit("Start", id)
  }
  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    discardSessionScript()
    answerKey()
    provisional = false
    // The same entry again is the page loaded again.
    var committed: Object =
      trail.step(webView.backForwardList) ?? ["entry": "Move", "by": 0]
    committed["url"] = webView.url?.absoluteString ?? ""
    // A new site may be drawn by another process than the last (WebKit swaps them as a page goes).
    if let pid = webProcessId(webView) { committed["pid"] = pid }
    load = .committed
    engineLine.emit("Commit", id, committed)
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finished() }
  func fail(_ error: Error) {
    provisional = false
    let failure = error as NSError
    // A load that was stopped is often one the next has taken the place of: whether anything is
    // left to say of it is known once WebKit has settled (`loading`).
    if failure.code != NSURLErrorCancelled {
      load = .none
      stopping = false
      // The domain and code say which failure it is, where the message is only for reading.
      engineLine.emit(
        "Failed", id,
        ["message": error.localizedDescription, "domain": failure.domain, "code": failure.code])
    }
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    fail(error)
  }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    discardSessionScript()
    // The page stays where it was, and so does its site's blocking.
    blockLoads(view.url?.host?.lowercased())
    fail(error)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { terminated("crashed") }
  /// The same, with why (`WKProcessTerminationReason`), which WebKit asks instead of the method
  /// above wherever it has this one: over its memory or its processor's limit, ended by Bark, or a crash.
  @objc(_webView:webContentProcessDidTerminateWithReason:)
  func webView(_ webView: WKWebView, contentProcessTerminatedWith reason: Int) {
    terminated(reason == 0 ? "oom" : reason == 1 || reason == 2 ? "killed" : "crashed")
  }
  private func terminated(_ reason: String) {
    discardSessionScript()
    answerKey()
    // The page's frames went with its process; the next documents name themselves again.
    frames.removeAll()
    provisional = false
    travelling = false
    load = .none
    popups.dialogs.dismiss()
    engineLine.emit("Crash", id, ["reason": reason])
  }
}
var pages = [Int: Tab]()

/// The process the view's page is drawn in (`_webProcessIdentifier`), or `nil` before it has one.
func webProcessId(_ view: WKWebView) -> Int? {
  guard let pid = WebKitPrivate.int32(view, "_webProcessIdentifier"), pid > 0 else { return nil }
  return Int(pid)
}

/// Whether the view paints a sheet of its own under the page (`_setDrawsBackground:`). Without it a
/// page that paints no background stays white.
func setDrawsBackground(_ view: WKWebView, _ draws: Bool) {
  WebKitPrivate.setBool(view, "_setDrawsBackground:", draws)
}

// A page's sound (`_setPageMuted:`, `_mediaMutedState`, `_isPlayingAudio`). Without them the page
// plays whatever the tab says, and reads as silent.

private let playingKey = "_isPlayingAudio"
extension Tab {
  func watchSound() {
    guard WebKitPrivate.answers(view, playingKey) else { return }
    view.addObserver(self, forKeyPath: playingKey, options: .new, context: nil)
    watchingSound = true
  }
  func unwatchSound() {
    if watchingSound { view.removeObserver(self, forKeyPath: playingKey) }
    watchingSound = false
  }
  override func observeValue(
    forKeyPath keyPath: String?, of object: Any?, change: [NSKeyValueChangeKey: Any]?,
    context: UnsafeMutableRawPointer?
  ) {
    guard keyPath == playingKey, let playing = change?[.newKey] as? Bool else { return }
    engineLine.emit("Audio", id, ["audible": playing])
  }
  func setMuted(_ muted: Bool) {
    guard let current = WebKitPrivate.uint(view, "_mediaMutedState") else { return }
    // The first bit is the page's sound. Its camera and its screen sharing keep theirs.
    let others = current & ~1
    WebKitPrivate.setUInt(view, "_setPageMuted:", muted ? others | 1 : others)
  }

  /// Draws the page dark or not with WebKit's Adaptive Dark Mode, Safari's from macOS 27.3
  /// (`_axCustomColorModeEnabled`), the site controls' Dark Mode. The preference is the page's own: each
  /// page makes its configuration, and WebKit applies a change at once, with no reload. A WebKit built
  /// without the mode keeps the setter as a stub that does nothing, so it is read back and said once.
  func setAdaptiveDark(_ dark: Bool) {
    let preferences = view.configuration.preferences
    WebKitPrivate.setBool(preferences, "_setAXCustomColorModeEnabled:", dark)
    if dark, WebKitPrivate.bool(preferences, "_axCustomColorModeEnabled") == false,
      !Tab.adaptiveDarkMissing
    {
      Tab.adaptiveDarkMissing = true
      FileHandle.standardError.write(
        Data("WebKit has no Adaptive Dark Mode on this system: WebKit sites stay light\n".utf8))
    }
  }
  private static var adaptiveDarkMissing = false
}

// MARK: - Find
//
// WebKit says only whether the text is on the page. How often, and which match it stopped on, is
// counted here from the page's own text the way WebKit searches it: what is shown, a word run
// through inline elements, the text in fields, and the page's frames after the page. It is a second
// reading of the page, so where it cannot place WebKit's match among its own it gives no count at
// all rather than a wrong one.

private let matchCount = """
  const squash = (value) => value.replace(/\\s+/g, " ").toLowerCase()
  const needle = squash(text)
  if (!needle.trim()) return null
  const inline = new Set("A ABBR B BDI BDO BIG CITE CODE DEL DFN EM FONT I INS KBD LABEL MARK NOBR Q S SAMP SMALL SPAN STRIKE STRONG SUB SUP TIME TT U VAR".split(" "))
  const typed = new Set(["text", "search", "url", "tel", "email", "number"])
  const visible = (element) =>
    element.checkVisibility
      ? element.checkVisibility({ visibilityProperty: true })
      : element.getClientRects().length > 0
  const count = (hay) => {
    let found = 0
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) found++
    return found
  }
  let budget = 4000000
  const scan = (doc) => {
    if (!doc.body) return { total: 0, active: 0 }
    const selection = doc.getSelection()
    const range =
      selection.rangeCount && squash(selection.toString()) === needle ? selection.getRangeAt(0) : null
    const start = range && range.startContainer
    const field = start && start.nodeType === 1 ? start.childNodes[range.startOffset] : null
    const shown = new Map()
    const isShown = (element) => {
      let answer = shown.get(element)
      if (answer === undefined) {
        answer = !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE|OPTION|TEXTAREA)$/.test(element.tagName) && visible(element)
        shown.set(element, answer)
      }
      return answer
    }
    let all = "", before = -1, block = null
    const frames = []
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      let parent = node.parentElement
      if (!parent || !isShown(parent)) continue
      if (node.nodeType === 1) {
        const tag = node.tagName
        if (tag === "IFRAME" || tag === "FRAME") frames.push(node)
        if ((tag !== "TEXTAREA" && !(tag === "INPUT" && typed.has(node.type))) || !visible(node)) continue
        all += "\\u0001"
        block = node
        if (node === field) before = all.length + (node.selectionStart || 0)
        all += node.value
      } else {
        while (parent.parentElement && inline.has(parent.tagName)) parent = parent.parentElement
        if (parent !== block) all += "\\u0001"
        block = parent
        if (node === start) before = all.length + range.startOffset
        all += node.data
      }
      if (all.length > budget) return null
    }
    budget -= all.length
    let total = count(squash(all))
    let active = before < 0 ? 0 : count(squash(all.slice(0, before))) + 1
    for (const frame of frames) {
      let inner = null
      try { inner = frame.contentDocument } catch {}
      if (!inner) continue
      const within = scan(inner)
      if (!within) return null
      if (within.active) active = total + within.active
      total += within.total
    }
    return { total, active }
  }
  const found = scan(document)
  return found && found.active >= 1 && found.active <= found.total ? [found.total, found.active] : null
  """

// MARK: - Downloads
//
// A link to a file, an answer sent as an attachment or of a kind the page cannot show, and a download
// the shell asks for itself each become a `WKDownload`. It waits for the shell to say where it goes
// (`downloadTo`), then says what arrived until it ends (`portable/downloads.ts` is the other side).

/// One download: WebKit's while it arrives, or what picks it up again while it is paused.
final class Transfer {
  let id: Int
  /// The store it is in, where a pause picks it up again.
  let store: WKWebsiteDataStore
  /// The page it came from, or none for one the shell started.
  let page: Int?
  var download: WKDownload?
  /// WebKit's question of where it goes, until the shell answers it.
  var place: ((URL?) -> Void)?
  var destination: URL?
  /// What the shell last asked for. WebKit follows as it can (`Transfers.settle`).
  var paused = false
  var resumeData: Data?
  var watching: NSKeyValueObservation?
  var reported: CFTimeInterval = 0
  init(_ id: Int, _ store: WKWebsiteDataStore, _ page: Int?) {
    self.id = id
    self.store = store
    self.page = page
  }
}

/// Whether what the server answered with is a file to keep rather than a page to show: one sent as
/// an attachment, or of a kind WebKit cannot show.
func keptAsFile(_ response: WKNavigationResponse) -> Bool {
  if !response.canShowMIMEType { return true }
  guard let http = response.response as? HTTPURLResponse,
    let disposition = http.value(forHTTPHeaderField: "Content-Disposition")
  else { return false }
  return disposition.trimmingCharacters(in: .whitespaces).lowercased().hasPrefix("attachment")
}

/// A view out of sight in a profile's store, for the downloads no page carries: the shell's own, and
/// one picked up after a pause, whose page may be gone.
///
/// It goes to the address as a tab would and keeps what answers as a file, so the site is its own
/// first party and gets its cookies: WebKit sends none with a download started outside a navigation.
/// A second address would stop one still on its way to becoming a download, so they take turns.
final class Carrier: NSObject, WKNavigationDelegate {
  private(set) var view: WKWebView
  private let store: WKWebsiteDataStore
  private var waiting = [URL]()
  private var address: URL?
  private var navigation: WKNavigation?
  private static func blank(_ store: WKWebsiteDataStore) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = store
    return WKWebView(frame: .zero, configuration: config)
  }
  init(_ store: WKWebsiteDataStore) {
    self.store = store
    view = Carrier.blank(store)
    super.init()
    view.navigationDelegate = self
  }
  /// Starts over with a view that has shown nothing. From a page WebKit moves the next address to
  /// another process, and drops the download it becomes there.
  private func renew() {
    view.navigationDelegate = nil
    view = Carrier.blank(store)
    view.navigationDelegate = self
  }
  func download(_ url: URL) {
    waiting.append(url)
    advance()
  }
  private func advance() {
    guard address == nil, !waiting.isEmpty else { return }
    let url = waiting.removeFirst()
    address = url
    // Only what a server sends can be asked for again: a page's `blob:` went with the page.
    guard ["http", "https"].contains(url.scheme ?? "") else {
      refused("This address can’t be downloaded again.")
      return
    }
    navigation = view.load(URLRequest(url: url))
  }
  private func settled() {
    address = nil
    navigation = nil
    advance()
  }
  /// The address gave no file: the shell hears of a download that was cut off at once.
  private func refused(_ message: String) {
    if let address { transfers.refused(address, in: store, message) }
    settled()
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    // A server's page about what went wrong is not the file that was asked for.
    if let status = (response.response as? HTTPURLResponse)?.statusCode, status >= 400 {
      decisionHandler(.cancel)
      refused(HTTPURLResponse.localizedString(forStatusCode: status).capitalized)
    } else {
      decisionHandler(.download)
    }
  }
  func webView(
    _ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) {
    transfers.adopt(download, from: webView, page: nil)
    settled()
  }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    // WebKit says so of the load that is becoming a download too ("Frame load interrupted", 102).
    let failure = error as NSError
    let becameDownload = failure.domain == "WebKitErrorDomain" && failure.code == 102
    if navigation === self.navigation, !becameDownload { refused(error.localizedDescription) }
  }
  // WebKit showed a page of its own in place of an answer (a port it does not talk to), or the
  // view's process went: either way no file is coming, and the next address must not wait on it.
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard navigation === self.navigation else { return }
    renew()
    refused("The server sent no file.")
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    guard navigation === self.navigation else { return }
    renew()
    refused(error.localizedDescription)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    renew()
    if address != nil { refused("The download could not start.") }
  }
}

final class Transfers: NSObject, WKDownloadDelegate {
  private var next = 0
  private var byId = [Int: Transfer]()
  private var byDownload = [ObjectIdentifier: Transfer]()
  private var carriers = [ObjectIdentifier: Carrier]()

  private func carrier(_ store: WKWebsiteDataStore) -> Carrier {
    let key = ObjectIdentifier(store)
    if let carrier = carriers[key] { return carrier }
    let carrier = Carrier(store)
    carriers[key] = carrier
    return carrier
  }

  /// The profile's store is let go: nothing more is downloaded in it.
  func retire(_ store: WKWebsiteDataStore) { carriers[ObjectIdentifier(store)] = nil }

  /// Takes a download WebKit started in `view`: a page's, a popup's or a carrier's.
  func adopt(_ download: WKDownload, from view: WKWebView, page: Int?) {
    next += 1
    let transfer = Transfer(next, view.configuration.websiteDataStore, page)
    byId[next] = transfer
    attach(download, to: transfer)
  }

  /// A download the shell asked for that never began: it hears that it started, and was cut off.
  func refused(_ url: URL, in store: WKWebsiteDataStore, _ message: String) {
    guard let profile = stores.first(where: { $0.value === store })?.key else { return }
    next += 1
    let name = url.lastPathComponent
    engineLine.emit(
      "Download", next,
      [
        "profile": profile, "name": name.isEmpty || name == "/" ? "download" : name,
        "url": url.absoluteString,
      ])
    engineLine.emit("DownloadDone", next, ["state": "Interrupted", "message": message])
  }

  private func attach(_ download: WKDownload, to transfer: Transfer) {
    transfer.download = download
    byDownload[ObjectIdentifier(download)] = transfer
    download.delegate = self
  }

  private func detach(_ transfer: Transfer) {
    transfer.watching = nil
    if let download = transfer.download { byDownload[ObjectIdentifier(download)] = nil }
    transfer.download = nil
  }

  private func end(_ transfer: Transfer, _ state: String, _ message: String? = nil) {
    detach(transfer)
    byId[transfer.id] = nil
    var fields: Object = ["state": state]
    if let message { fields["message"] = message }
    engineLine.emit("DownloadDone", transfer.id, fields)
  }

  private func report(_ transfer: Transfer) {
    guard let progress = transfer.download?.progress else { return }
    engineLine.emit(
      "DownloadProgress", transfer.id,
      ["received": progress.completedUnitCount, "total": max(0, progress.totalUnitCount)])
  }

  /// Says what arrived as it arrives, at most ten times a second.
  private func watch(_ transfer: Transfer) {
    guard let progress = transfer.download?.progress else { return }
    transfer.watching = progress.observe(\.completedUnitCount) { [weak self, weak transfer] _, _ in
      // Foundation says so on whichever thread the bytes arrived on.
      DispatchQueue.main.async {
        guard let self, let transfer, self.byId[transfer.id] === transfer else { return }
        let now = CACurrentMediaTime()
        guard now - transfer.reported >= 0.1 else { return }
        transfer.reported = now
        self.report(transfer)
      }
    }
  }

  /// Brings WebKit to what the shell last asked for. WebKit has no pause: it lets go of the download
  /// and hands back what picks it up again, and both take a moment in which the shell may ask anew.
  private func settle(_ transfer: Transfer) {
    if transfer.paused {
      guard let download = transfer.download, transfer.place == nil else { return }
      detach(transfer)
      download.cancel { [weak self] data in
        guard let self, self.byId[transfer.id] === transfer else { return }
        guard let data else {
          self.end(transfer, "Interrupted", "This download can’t be resumed.")
          return
        }
        transfer.resumeData = data
        self.settle(transfer)
      }
    } else if let data = transfer.resumeData {
      transfer.resumeData = nil
      carrier(transfer.store).view.resumeDownload(fromResumeData: data) { [weak self] download in
        guard let self, self.byId[transfer.id] === transfer else {
          download.cancel { _ in }
          return
        }
        self.attach(download, to: transfer)
        self.watch(transfer)
        self.settle(transfer)
      }
    }
  }

  /// What the shell says of a download; any other command is not this one's.
  func command(_ op: String, _ cmd: Object) {
    if op == "download" {
      guard let profile = cmd["profile"] as? String,
        let url = (cmd["url"] as? String).flatMap({ URL(string: $0) })
      else { return }
      carrier(dataStore(profile, cmd["store"] as? String)).download(url)
      return
    }
    guard let transfer = byId[cmd["download"] as? Int ?? 0] else { return }
    switch op {
    case "downloadTo":
      guard let place = transfer.place, let path = cmd["path"] as? String else { return }
      let destination = URL(fileURLWithPath: path)
      transfer.place = nil
      transfer.destination = destination
      place(destination)
      watch(transfer)
    case "downloadPause":
      transfer.paused = true
      settle(transfer)
    case "downloadResume":
      transfer.paused = false
      settle(transfer)
    case "downloadCancel":
      if let place = transfer.place {
        transfer.place = nil
        place(nil)
        end(transfer, "Cancelled")
      } else if let download = transfer.download {
        detach(transfer)
        // Its file is the shell's to take away once WebKit has let go of it.
        download.cancel { [weak self] _ in self?.end(transfer, "Cancelled") }
      } else {
        end(transfer, "Cancelled")
      }
    default: break
    }
  }

  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse,
    suggestedFilename: String, completionHandler: @escaping (URL?) -> Void
  ) {
    guard let transfer = byDownload[ObjectIdentifier(download)] else {
      completionHandler(nil)
      return
    }
    // One picked up after a pause goes on where it was.
    if let destination = transfer.destination {
      completionHandler(destination)
      return
    }
    // A profile that closed meanwhile keeps nothing.
    guard let profile = stores.first(where: { $0.value === transfer.store })?.key else {
      detach(transfer)
      byId[transfer.id] = nil
      completionHandler(nil)
      return
    }
    transfer.place = completionHandler
    var fields: Object = [
      "profile": profile, "name": suggestedFilename,
      "url": (response.url ?? download.originalRequest?.url)?.absoluteString ?? "",
    ]
    if let page = transfer.page { fields["page"] = page }
    if response.expectedContentLength > 0 { fields["total"] = response.expectedContentLength }
    engineLine.emit("Download", transfer.id, fields)
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let transfer = byDownload[ObjectIdentifier(download)] else { return }
    report(transfer)
    end(transfer, "Completed")
  }

  // What WebKit hands back to pick a failed download up again is not kept: the shell's Retry
  // downloads it again from the start, under a name of its own.
  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    guard let transfer = byDownload[ObjectIdentifier(download)] else { return }
    let cancelled = (error as NSError).code == NSURLErrorCancelled
    end(transfer, cancelled ? "Cancelled" : "Interrupted", error.localizedDescription)
  }
}
let transfers = Transfers()

extension Tab {
  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    decisionHandler(keptAsFile(response) ? .download : .allow)
  }
  func webView(
    _ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) { transfers.adopt(download, from: webView, page: id) }
  func webView(
    _ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) { transfers.adopt(download, from: webView, page: id) }
  /// "Download Linked File" and "Download Image" in WebKit's own menu. WebKit names no public
  /// method for them, and without this one their download has nobody to say where it goes.
  @objc(_webView:contextMenuDidCreateDownload:)
  func contextMenu(_ webView: WKWebView, didCreate download: WKDownload) {
    transfers.adopt(download, from: webView, page: id)
  }
}
// Retain the immutable pixels, not the WebKit view. A serial worker bounds
// concurrent encodes when several tabs are switched in quick succession.
private let snapshotQueue = DispatchQueue(label: "bark.snapshots", qos: .userInitiated)
private func encodedSnapshot(_ image: CGImage, jpeg: Bool) -> String? {
  let bytes = NSMutableData()
  let type = jpeg ? UTType.jpeg : UTType.png
  guard
    let destination = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil)
  else { return nil }
  CGImageDestinationAddImage(destination, image, nil)
  guard CGImageDestinationFinalize(destination) else { return nil }
  return bytes.base64EncodedString()
}

private func pageView(_ id: Int) -> WKWebView? {
  if let tab = pages[id] { return tab.view }
  if #available(macOS 15.4, *) {
    return MainActor.assumeIsolated { ExtensionHost.popup(id) }
  }
  return nil
}

private func applyScript(_ cmd: Object, tab: Tab?, view: WKWebView?, serial: Int) {
  guard let view, let code = cmd["code"] as? String else {
    engineLine.reply(serial, nil, invalid)
    return
  }
  if cmd["nextDocument"] as? Bool == true {
    guard let tab else { return engineLine.reply(serial, nil, invalid) }
    if code.isEmpty { tab.discardSessionScript() } else { tab.prepareSession(code) }
    engineLine.reply(serial)
    return
  }
  if cmd["frames"] as? Bool == true {
    guard let tab else {
      engineLine.reply(serial, nil, invalid)
      return
    }
    tab.runFrames(code) { engineLine.reply(serial, $0) }
    return
  }
  let world = tab?.scriptWorld(cmd["world"] as? Int) ?? .page
  let answer = { (result: Result<Any, Error>) in
    switch result {
    case .success(let value): engineLine.reply(serial, value)
    case .failure(let error):
      let message = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String
      engineLine.reply(
        serial, nil,
        message.map {
          NSError(domain: "Script", code: 1, userInfo: [NSLocalizedDescriptionKey: $0])
        } ?? error)
    }
  }
  // An expression run as a person's click whose promise is waited for: Picture in Picture and
  // playing media ask for both.
  if cmd["gesture"] as? Bool == true || cmd["awaitPromise"] as? Bool == true {
    view.callAsyncJavaScript(
      "return (\n\(code)\n)", arguments: [:], in: nil, in: world, completionHandler: answer)
  } else {
    view.evaluateJavaScript(code, in: nil, in: world, completionHandler: answer)
  }
}

private func applyCapture(_ cmd: Object, view: WKWebView?, serial: Int) {
  guard let view else {
    engineLine.reply(serial, nil, invalid)
    return
  }
  let settings = WKSnapshotConfiguration()
  if let limit = cmd["maxWidth"] as? NSNumber, limit.doubleValue > 0 {
    // WebKit expects points. The engine's cap is in pixels and a small
    // page should never be enlarged just to take a tab snapshot.
    let scale = view.window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 1
    let width = min(view.bounds.width, floor(limit.doubleValue / scale))
    settings.snapshotWidth = NSNumber(value: max(1, width))
  }
  let jpeg = settings.snapshotWidth != nil
  view.takeSnapshot(with: settings) { image, error in
    guard let pixels = image?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
      engineLine.reply(serial, nil, error)
      return
    }
    if smokeRun {
      FileHandle.standardError.write(
        Data("Snapshot \(pixels.width) x \(pixels.height) jpeg=\(jpeg)\n".utf8))
    }
    snapshotQueue.async {
      let data = encodedSnapshot(pixels, jpeg: jpeg)
      DispatchQueue.main.async { engineLine.reply(serial, data, error) }
    }
  }
}

private func applyCaptureTop(_ cmd: Object, view: WKWebView?, serial: Int) {
  // The page's top strip, as it shows, for the top bar over it to take its colour from.
  guard let view, !view.isHiddenOrHasHiddenAncestor, view.bounds.height > 0 else {
    engineLine.reply(serial)
    return
  }
  let settings = WKSnapshotConfiguration()
  settings.rect = CGRect(
    x: 0, y: 0, width: view.bounds.width,
    height: min(view.bounds.height, max(1, cmd.number("height"))))
  view.takeSnapshot(with: settings) { image, error in
    guard let strip = image?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
      engineLine.reply(serial, nil, error)
      return
    }
    snapshotQueue.async {
      let pixels = bgraPixels(strip, width: strip.width, height: strip.height)
      DispatchQueue.main.async { engineLine.reply(serial, pixels?.base64EncodedString()) }
    }
  }
}

private func applyClear(_ cmd: Object, profile: String?, serial: Int) {
  guard let profile else {
    engineLine.reply(serial)
    return
  }
  let store = dataStore(profile, cmd["store"] as? String)
  cookieWatches[profile]?.invalidate()
  let cache: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache]
  let types =
    (cmd["cache"] as? Bool) == true
    ? cache : WKWebsiteDataStore.allWebsiteDataTypes().subtracting(cache)
  if let origin = cmd["origin"] as? String {
    guard let host = URL(string: origin)?.host else {
      engineLine.reply(serial, nil, invalid)
      return
    }
    store.fetchDataRecords(ofTypes: types) { records in
      // A record is named for its site (`netflix.com`), which the host may be a subdomain of.
      let site = records.filter { host == $0.displayName || host.hasSuffix("." + $0.displayName) }
      store.removeData(ofTypes: types, for: site) {
        engineLine.reply(serial)
      }
    }
  } else {
    store.removeData(ofTypes: types, modifiedSince: .distantPast) { engineLine.reply(serial) }
  }
}

private func applySetCookies(_ cmd: Object, profile: String?, serial: Int) {
  guard let profile, let list = cmd["cookies"] as? [[String: Any]] else {
    engineLine.reply(serial)
    return
  }
  // One that does not convert fails the request, rather than reading as set.
  let cookies = list.compactMap(makeCookie)
  guard cookies.count == list.count else {
    engineLine.reply(serial, nil, invalid)
    return
  }
  let jar = dataStore(profile, cmd["store"] as? String).httpCookieStore
  let group = DispatchGroup()
  // One already expired is the store's sign-out (`removal` in `cookie-store.ts`): the cookie of its
  // key is deleted, rather than left for WebKit to judge.
  let now = Date()
  let removed = cookies.filter { ($0.expiresDate ?? .distantFuture) <= now }
  for cookie in cookies where (cookie.expiresDate ?? .distantFuture) > now {
    group.enter()
    jar.setCookie(cookie) { group.leave() }
  }
  if !removed.isEmpty {
    group.enter()
    jar.getAllCookies { all in
      let gone = all.filter { have in
        removed.contains {
          $0.name == have.name && $0.domain.lowercased() == have.domain.lowercased()
            && $0.path == have.path
        }
      }
      for cookie in gone {
        group.enter()
        jar.delete(cookie) { group.leave() }
      }
      group.leave()
    }
  }
  group.notify(queue: .main) {
    cookieWatches[profile]?.invalidate()
    engineLine.reply(serial)
  }
}

private func applyFind(_ cmd: Object, id: Int, view: WKWebView?) {
  let options = WKFindConfiguration()
  options.backwards = cmd["backwards"] as? Bool ?? false
  let text = cmd["text"] as? String ?? ""
  var found: Object = ["found": false, "request": cmd["request"] ?? 0]
  view?.find(text, configuration: options) { result in
    found["found"] = result.matchFound
    guard result.matchFound, let view = pages[id]?.view else { return engineLine.emit("Found", id, found) }
    view.callAsyncJavaScript(matchCount, arguments: ["text": text], in: nil, in: .defaultClient) {
      counted in
      if case .success(let value) = counted, let pair = value as? [Int], pair.count == 2 {
        found["matches"] = pair[0]
        found["active"] = pair[1]
      }
      engineLine.emit("Found", id, found)
    }
  }
}

private func apply(_ cmd: Object) {
  guard let op = cmd["op"] as? String, let id = cmd["id"] as? Int else { return }
  let tab = pages[id]
  let view = pageView(id)
  let value = cmd["value"] as? Bool ?? false
  let serial = cmd["serial"] as? Int ?? 0
  let profile = cmd["profile"] as? String
  switch op {
  case "extensions", "extensionTab":
    if #available(macOS 15.4, *), let profile, let action = cmd["action"] as? String {
      MainActor.assumeIsolated {
        guard let host = ExtensionHost.get(profile, cmd["store"] as? String) else {
          if serial != 0 { engineLine.reply(serial, [String]()) }
          return
        }
        if action == "reconcile" {
          host.reconcile(cmd["packages"] as? [[String: String]] ?? [], removed: cmd["removed"] as? String, serial: serial)
        } else if let page = cmd["page"] as? Int, let window = cmd["window"] as? Int {
          host.tab(action, page, window)
        }
      }
    } else if serial != 0 { engineLine.reply(serial) }
  case "create":
    guard let profile else { return }
    if let popup = cmd["extensionPopup"] as? Object {
      if #available(macOS 15.4, *) {
        MainActor.assumeIsolated {
          guard let host = ExtensionHost.get(profile, cmd["store"] as? String) else {
            return ExtensionHost.failed(id)
          }
          host.openPopup(id, popup)
        }
      } else { engineLine.emit("Failed", id, ["message": "WebKit extensions require macOS 15.4"]) }
      return
    }
    pages[id] = Tab(
      id, profile, cmd["store"] as? String, cmd["keyScript"] as? String,
      cmd["mediaScript"] as? String, cmd["isolatedScript"] as? String, cmd["extensionTab"] as? Bool == true)
    Blocking.shared.pageOpened()
    engineLine.emit("Ready", id)
  case "securityKey": tab?.answerKey(serial, cmd["value"] as? String ?? "null")
  case "blocking": Blocking.shared.apply(cmd)
  case "blockingPaused": Blocking.shared.applyPaused(cmd)
  case "mediaAction": if let action = cmd["value"] as? String { tab?.mediaAction(action) }
  case "mediaSeek": if let seconds = (cmd["value"] as? NSNumber)?.doubleValue { tab?.mediaSeek(seconds) }
  case "dispose":
    if #available(macOS 15.4, *), tab == nil { MainActor.assumeIsolated { ExtensionHost.dispose(id) } }
    agentForget(id)
    pages.removeValue(forKey: id)?.dispose()
  case "retire":
    if #available(macOS 15.4, *), let profile { MainActor.assumeIsolated { ExtensionHost.retire(profile) } }
    if let profile, let store = stores.removeValue(forKey: profile) {
      if let watch = cookieWatches.removeValue(forKey: profile) { store.httpCookieStore.remove(watch) }
      transfers.retire(store)
    }
  case "bounds":
    if let tab, tab.holds(frame: cmd.rect) { return }
    (tab?.surface ?? view)?.frame = cmd.rect
  case "visible": (tab?.surface ?? view)?.isHidden = !value
  case "radius":
    if let tab, tab.holds(radius: cmd.number("value")) { return }
    squircle((tab?.surface ?? view)?.layer, radius: cmd.number("value"))
  case "mute": tab?.setMuted(value)
  case "autoDark": tab?.setAdaptiveDark(value)
  case "background": if let color = cmd["value"] as? String { tab?.setBackground(color) }
  case "popup":
    if let tab, let url = (cmd["url"] as? String).flatMap({ URL(string: $0) }) {
      tab.popups.open(url, beside: tab.view)
    }
  case "credentials", "trust", "external", "permission", "navigating": _ = answerPage(op, cmd)
  case "devtools":
    tab?.openInspector(at: (cmd["inspect"] as? Object).map { NSPoint(x: $0.number("x"), y: $0.number("y")) })
  case "pageMenu": if let profile { PageMenus.shared.set(profile, cmd) }
  case "agent": agentRequest(id, cmd, serial)
  case "testClick": tab?.testClick(cmd)
  case "focus": view?.window?.makeFirstResponder(view)
  case "zoom": view?.pageZoom = cmd.number("value")
  case "reload":
    tab?.stopping = false
    if cmd["fromOrigin"] as? Bool == true { view?.reloadFromOrigin() } else { view?.reload() }
  case "stop": tab?.stop()
  case "navigate":
    guard let tab, let raw = cmd["url"] as? String,
      let url = URL(string: raw)
    else {
      engineLine.emit("Failed", id, ["message": "Invalid navigation"])
      return
    }
    tab.stopping = false
    // A page that slept, or closed and is back: as it was, where WebKit kept that.
    if let kept = cmd["state"] as? String, restorePage(kept, to: url, in: tab.view) { return }
    if tab.loadsItself(url) { return }
    // A sleeping tab can have a saved history that predates this native view.
    if let offset = cmd["offset"] as? Int, offset != 0,
      let item = tab.view.backForwardList.item(at: offset), item.url == url
    {
      tab.travel(to: item)
    } else {
      tab.view.load(URLRequest(url: url))
    }
  case "script": applyScript(cmd, tab: tab, view: view, serial: serial)
  case "capture": applyCapture(cmd, view: view, serial: serial)
  case "captureTop": applyCaptureTop(cmd, view: view, serial: serial)
  case "clear": applyClear(cmd, profile: profile, serial: serial)
  case "cookies":
    guard let profile else {
      engineLine.reply(serial, [Any]())
      return
    }
    let jar = dataStore(profile, cmd["store"] as? String).httpCookieStore
    if cmd["after"] != nil, let watch = cookieWatches[profile] {
      watch.changes(jar, after: cmd["after"] as? String, serial: serial)
    } else {
      jar.getAllCookies { cookies in engineLine.reply(serial, cookies.map(cookieDetails)) }
    }
  case "setCookies": applySetCookies(cmd, profile: profile, serial: serial)
  case "find": applyFind(cmd, id: id, view: view)
  case "stopFind":
    // WebKit marks the match it found as the page's selection, and marks nothing else: ending a
    // search leaves that selected, as Chrome does, and clearing one takes the selection away.
    if cmd["clear"] as? Bool == true {
      view?.evaluateJavaScript("getSelection().removeAllRanges()", in: nil, in: .defaultClient) {
        _ in
      }
    }
  case "print":
    if let view { printPage(view) }
  default: transfers.command(op, cmd)
  }
}

/// WebKit's side of the native line (`EngineLine`), which the desktop gives `WebKitPages`: everything
/// WebKit's pages say is said on it.
var engineLine: EngineLine!
/// Bark's isolated world in each frame (`isolated-page.ts`), whose handler the page's scripts cannot reach.
let isolatedWorld = WKContentWorld.world(name: "bark-isolated")

public struct WebKitPages: PageHost {
  public func processIds() -> Set<Int> { Set(pages.values.compactMap { webProcessId($0.view) }) }
  public init(line: EngineLine) { engineLine = line }
  public func view(_ id: Int) -> NSView? { pages[id]?.surface ?? pageView(id) }
  public func isPage(_ view: NSView) -> Bool { view is WKWebView || view is InspectorSplit }
  public func receive(_ command: Object) { apply(command) }
  public func deferStack(_ window: Int, pages: [Int], resume: @escaping () -> Void) -> Bool {
    holdsStack(window, pages, resume)
  }
  public func pressed(_ view: NSView, _ keys: NSEvent.ModifierFlags) -> Bool {
    guard let id = pageId(view, { view in pages.first { $0.value.view === view }?.key }) else {
      return false
    }
    engineLine.emit("Pressed", id, pressKeys(keys))
    return true
  }
  public func captureView(_ view: NSView, done: @escaping (CGImage?) -> Void) -> Bool {
    guard let webView = ((view as? InspectorSplit)?.arrangedSubviews.first ?? view) as? WKWebView else { return false }
    webView.takeSnapshot(with: WKSnapshotConfiguration()) { image, _ in
      done(image?.cgImage(forProposedRect: nil, context: nil, hints: nil))
    }
    return true
  }
}
