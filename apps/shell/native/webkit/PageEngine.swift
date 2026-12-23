import BarkHost
import AppKit
import CryptoKit
import WebKit

// What a page asks of the browser around it beside showing itself: a link that opens elsewhere or in
// another app, signing in, a certificate that is not trusted, full screen, and its menu. The shell
// answers each (`portable/platform.ts`); a page's own tab and the windows it opened ask alike.

/// What the adapter keeps of a page beside WebKit's own state.
final class PageState {
  /// The site (`host:port`) the page itself is going to, which tells its own certificate from that of
  /// something it loads.
  var navigating: String?
  /// WebKit has the view in a window of its own, for an element shown full screen.
  var fullscreen = false
  var inspector: PageInspector?
  var watching: NSKeyValueObservation?
  /// Where the shell put the page while it was full screen, for when it is back.
  var frame: NSRect?
  var radius: CGFloat = 0
  /// The window the page was last laid out in.
  var window: Int?
  /// The `view-source:` address the shell sent the page to, which only it may go to.
  var source: URL?
  /// The folder of the web page on disk the shell opened in the page, which its links may stay in.
  var files: URL?
}

// MARK: - Identity

extension Tab {
  /// Finds the loaded page's icon and tells the shell: the picture, or none for a page without
  /// one, so a tab never keeps the icon of the site it left. The page only says where its icon
  /// is; fetching it here reads an icon on another site's server too, which the page may not.
  func resolveIcon() {
    guard let url = view.url, ["http", "https"].contains(url.scheme) else { return }
    let generation = iconNavigation
    view.callAsyncJavaScript(iconCandidates, arguments: [:], in: nil, in: .defaultClient) {
      [weak self] result in
      guard let self, self.iconNavigation == generation, case .success(let value) = result,
        let candidates = value as? [String]
      else { return }
      fetchIcon(candidates.filter { $0.utf8.count <= 65536 }) { [weak self] picture in
        guard let self, self.iconNavigation == generation, self.view.url?.host == url.host
        else { return }
        engineLine.emit("Favicon", self.id, ["icon": picture ?? ""])
      }
    }
  }
}

// MARK: - Pages kept as they close

/// What the last pages to close were, by the page's id: WebKit's own account of each
/// (`interactionState`: its Back and Forward, and the scroll and form of each entry), for a tab that
/// sleeps and wakes or is closed and brought back. In memory only, and only so many: a page not kept
/// loads afresh at its address.
private var keptPages = [String: (state: Any, url: URL?)]()
private var keptOrder = [String]()
private let keptLimit = 64

func keepPage(_ id: Int, _ view: WKWebView) {
  guard let current = view.backForwardList.currentItem, let state = view.interactionState else { return }
  let key = String(id)
  keptPages[key] = (state, current.url)
  keptOrder.append(key)
  while keptOrder.count > keptLimit { keptPages[keptOrder.removeFirst()] = nil }
}

/// Puts the page `kept` names in `view`, if it is still kept and was at `url`. Whether it did.
func restorePage(_ kept: String, to url: URL, in view: WKWebView) -> Bool {
  guard let page = keptPages.removeValue(forKey: kept) else { return false }
  keptOrder.removeAll { $0 == kept }
  // A page kept at another address is not put in: its Back and Forward would stay under the load
  // that goes there instead.
  guard page.url == url else { return false }
  view.interactionState = page.state
  // WebKit takes only a state it can read, and then goes to the entry the page was on.
  return view.backForwardList.currentItem?.url == url
}

// MARK: - Links

/// Where a link opens when it was pressed with a modifier or the middle button, as in Chrome: ⌘ or
/// the middle button a tab behind this one, with ⇧ a tab in front, and ⇧ alone a window. `nil` is a
/// plain press.
func linkDisposition(_ action: WKNavigationAction) -> String? {
  let flags = action.modifierFlags
  // WebKit gives the middle button as 4, a mask, and AppKit numbers it 2. A link is only ever
  // activated by the left or the middle button, so either is the middle one here.
  let middle = action.buttonNumber == 4 || action.buttonNumber == 2
  if flags.contains(.command) || middle {
    return flags.contains(.shift) ? "ForegroundTab" : "BackgroundTab"
  }
  return flags.contains(.shift) ? "NewWindow" : nil
}

private let webSchemes: Set<String> = ["https", "http", "about", "data", "blob"]

/// Whether a person's press or key began `action`, where WebKit says: `nil` where it does not. Its
/// name is WebKit's own (`docs/engines.md`), asked for first so a system without it costs only
/// this check.
func userInitiated(_ action: WKNavigationAction) -> Bool? {
  WebKitPrivate.bool(action, "_isUserInitiated")
}

/// When each page last opened a link elsewhere, the latest last. However they were pressed, a few
/// a second is as fast as anyone opens links: more is the page, and is dropped.
private var recentOpens = [Int: [CFTimeInterval]]()
private let opensAllowed = 6
private let opensWindow: CFTimeInterval = 2

private func mayOpen(_ id: Int) -> Bool {
  let now = CACurrentMediaTime()
  var times = (recentOpens[id] ?? []).filter { now - $0 < opensWindow }
  defer { recentOpens[id] = times }
  guard times.count < opensAllowed else { return false }
  times.append(now)
  return true
}

/// What a page's navigation comes to before WebKit's own answer, or `nil` to leave it to WebKit: a
/// link for another app is asked about and a link pressed for a tab or a window opens there, the
/// page staying where it is either way.
func pagePolicy(_ id: Int, _ view: WKWebView, _ action: WKNavigationAction) -> WKNavigationActionPolicy? {
  guard let url = action.request.url else { return .cancel }
  if let host = pages[id]?.host, shellOpened(url, host, action) { return .allow }
  if !webSchemes.contains(url.scheme?.lowercased() ?? "") {
    askToOpenElsewhere(id, view, url, action)
    return .cancel
  }
  // A link whose file is to be kept is kept, however it was pressed. A click the page's script
  // made, modifiers and all, is no press of a person's: it goes where the page sends it.
  if action.navigationType == .linkActivated, action.targetFrame != nil,
    !action.shouldPerformDownload, userInitiated(action) != false,
    let disposition = linkDisposition(action)
  {
    if mayOpen(id) { engineLine.emit("Open", id, ["url": url.absoluteString, "disposition": disposition]) }
    return .cancel
  }
  return nil
}

// MARK: - Pages only the shell opens

/// Whether `url` is a page the shell itself sent this page to that WebKit would not show otherwise: the
/// `view-source:` page it asked for, loaded again or gone back to, or a web page in the folder on disk it
/// opened (a file another app handed Bark). No page can send itself to either.
private func shellOpened(_ url: URL, _ host: PageState, _ action: WKNavigationAction) -> Bool {
  guard action.targetFrame?.isMainFrame == true else { return false }
  if url.scheme?.lowercased() == "view-source" {
    return url == host.source || [.reload, .backForward].contains(action.navigationType)
  }
  guard url.isFileURL, let folder = host.files else { return false }
  return url.standardizedFileURL.path.hasPrefix(folder.standardizedFileURL.path + "/")
}

extension Tab {
  /// Readies the page for an address the shell sends it to. Whether the load was started here: a web
  /// page on disk is read from its folder, which WebKit must be given leave to read.
  func loadsItself(_ url: URL) -> Bool {
    if url.scheme?.lowercased() == "view-source" { host.source = url }
    guard url.isFileURL else { return false }
    let folder = url.deletingLastPathComponent()
    host.files = folder
    view.loadFileURL(url, allowingReadAccessTo: folder)
    return true
  }
}

// MARK: - Links for other apps

private var lastQuestion = 0
private var externals = [Int: (page: Int, url: URL)]()
/// When each page's last question about another app was answered. Until a few seconds after, the
/// page asks no other: a page that asks again as soon as it hears no would ask forever.
private var externalAnswered = [Int: CFTimeInterval]()
private let externalQuiet: CFTimeInterval = 3

/// A link another app opens (`mailto:`, `tel:`, an app's own scheme). The shell decides, asking the
/// person as it does of Chromium's pages; the link opened is the one kept here, never one sent back.
private func askToOpenElsewhere(_ id: Int, _ view: WKWebView, _ url: URL, _ action: WKNavigationAction) {
  // A link nothing opens goes nowhere, and one question at a time is enough of any page. An
  // embedded page asks only when a person pressed something in it.
  let mainFrame = action.targetFrame?.isMainFrame ?? true
  guard mainFrame || userInitiated(action) != false,
    CACurrentMediaTime() - (externalAnswered[id] ?? -.infinity) >= externalQuiet,
    let app = NSWorkspace.shared.urlForApplication(toOpen: url),
    !externals.values.contains(where: { $0.page == id })
  else { return }
  lastQuestion += 1
  externals[lastQuestion] = (id, url)
  // The header says a navigation always has the frame it came from. Some have none.
  let source = (action.value(forKey: "sourceFrame") as? WKFrameInfo)?.request.url ?? view.url
  engineLine.emit(
    "External", id,
    [
      "serial": lastQuestion, "url": url.absoluteString,
      "app": FileManager.default.displayName(atPath: app.path),
      "source": source?.absoluteString ?? "",
      "mainFrame": mainFrame,
    ])
}

// MARK: - Signing in, and certificates

private typealias Answer = (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
private var signIns = [Int: (page: Int, answer: Answer)]()
private var trusts = [Int: (page: Int, trust: SecTrust, answer: Answer)]()
/// The sites (`host:port`) whose certificate failed since Bark started. One of them is not secure
/// even once the person chose to visit it, so it is never given a security key (`Tab`).
private var distrusted = Set<String>()

func certificateFailed(_ host: String, _ port: Int) -> Bool {
  distrusted.contains("\(host):\(port == 0 ? 443 : port)")
}

private func fingerprint(_ trust: SecTrust) -> String {
  guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first
  else { return "" }
  return "sha256/" + Data(SHA256.hash(data: SecCertificateCopyData(leaf) as Data)).base64EncodedString()
}

/// A site as `host:port` with the scheme's own port filled in, as `Tab` keeps `navigating`.
func siteKey(_ host: String, _ port: Int?, secure: Bool) -> String {
  "\(host.lowercased()):\(port.flatMap { $0 == 0 ? nil : $0 } ?? (secure ? 443 : 80))"
}

/// Whether `space` is the site of the page itself, where it is going or where it is, rather than
/// that of something it loads.
private func pageOwns(_ space: URLProtectionSpace, _ view: WKWebView, _ navigating: String?) -> Bool {
  let key = siteKey(space.host, space.port, secure: space.protocol != "http")
  let shown = view.url.map { siteKey($0.host ?? "", $0.port, secure: $0.scheme != "http") }
  return navigating == key || shown == key
}

/// A server's challenge to a page's load. A name and password is asked of the shell, and so is a
/// certificate the system does not trust; everything else is the system's to answer.
func answerChallenge(
  _ id: Int, _ view: WKWebView, _ challenge: URLAuthenticationChallenge, navigating: String?,
  _ answer: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
) {
  let space = challenge.protectionSpace
  switch space.authenticationMethod {
  case NSURLAuthenticationMethodHTTPBasic, NSURLAuthenticationMethodHTTPDigest,
    NSURLAuthenticationMethodNTLM:
    // Only the page's own site, or a proxy everything goes through, asks a person to sign in:
    // something another site's page loads goes on without, as a browser blocks its prompt.
    guard space.isProxy() || pageOwns(space, view, navigating) else {
      return answer(.performDefaultHandling, nil)
    }
    lastQuestion += 1
    signIns[lastQuestion] = (id, answer)
    engineLine.emit(
      "SignIn", id,
      [
        "serial": lastQuestion,
        "host": space.isProxy()
          ? "\(space.host):\(space.port)"
          : site(space.host, space.port, secure: space.protocol != "http"),
        "realm": space.realm ?? "", "proxy": space.isProxy(),
      ])
  case NSURLAuthenticationMethodServerTrust:
    guard let trust = space.serverTrust else { return answer(.performDefaultHandling, nil) }
    let key = "\(space.host):\(space.port == 0 ? 443 : space.port)"
    let own = pageOwns(space, view, navigating)
    // Checking a certificate can wait on the network.
    DispatchQueue.global(qos: .userInitiated).async { [weak view] in
      var failure: CFError?
      let trusted = SecTrustEvaluateWithError(trust, &failure)
      let print = trusted ? "" : fingerprint(trust)
      DispatchQueue.main.async {
        // The page closed meanwhile: nothing is left to ask, and its questions are already
        // forgotten (`forgetQuestions`), so this one is not kept.
        guard view != nil, pages[id] != nil else { return answer(.cancelAuthenticationChallenge, nil) }
        if trusted { return answer(.performDefaultHandling, nil) }
        if own { distrusted.insert(key) }
        lastQuestion += 1
        trusts[lastQuestion] = (id, trust, answer)
        engineLine.emit(
          "Certificate", id,
          [
            "serial": lastQuestion, "url": "https://\(site(space.host, space.port))/",
            "error": failure.map { CFErrorCopyDescription($0) as String } ?? "Not trusted",
            "code": failure.map { CFErrorGetCode($0) } ?? 0,
            "fingerprint": print, "mainFrame": own,
          ])
      }
    }
  default: answer(.performDefaultHandling, nil)
  }
}

/// The question `serial` asks, taken from `asked` only when the page it is the answer for asked it: an
/// answer meant for a page of another engine, or for one that closed, never settles another's question.
private func taken<Value>(_ asked: inout [Int: Value], _ serial: Int, _ page: Int?, _ of: (Value) -> Int)
  -> Value?
{
  guard let found = asked[serial], of(found) == page else { return nil }
  asked[serial] = nil
  return found
}

/// The shell's answers. Whether it handled `op`.
func answerPage(_ op: String, _ cmd: Object) -> Bool {
  let serial = cmd["serial"] as? Int ?? 0
  let page = cmd["id"] as? Int
  let allowed = cmd["value"] as? Bool ?? false
  switch op {
  case "credentials":
    guard let asked = taken(&signIns, serial, page, { $0.page }) else { return true }
    if let name = cmd["username"] as? String, let password = cmd["password"] as? String {
      // Kept for the session, as a browser does, and never in the keychain.
      asked.answer(.useCredential, URLCredential(user: name, password: password, persistence: .forSession))
    } else {
      // Nobody signs in: the load goes on without, to the server's own page for that.
      asked.answer(.performDefaultHandling, nil)
    }
  case "trust":
    guard let asked = taken(&trusts, serial, page, { $0.page }) else { return true }
    if allowed {
      SecTrustSetExceptions(asked.trust, SecTrustCopyExceptions(asked.trust))
      asked.answer(.useCredential, URLCredential(trust: asked.trust))
    } else {
      // Refused, the load fails as it would have, with the certificate's own error.
      asked.answer(.performDefaultHandling, nil)
    }
  case "external":
    guard let asked = taken(&externals, serial, page, { $0.page }) else { return true }
    externalAnswered[asked.page] = CACurrentMediaTime()
    if allowed { NSWorkspace.shared.open(asked.url) }
  case "permission":
    taken(&permissionAsks, serial, page, { $0.page })?.decide(allowed)
  case "navigating":
    taken(&navigatingAsks, serial, page, { $0.page })?.go(true)
  default: return false
  }
  return true
}

/// The page is gone: what it waited on is answered as refused, since WebKit must hear an answer.
func forgetQuestions(of id: Int) {
  for (serial, asked) in signIns where asked.page == id {
    signIns[serial] = nil
    asked.answer(.cancelAuthenticationChallenge, nil)
  }
  for (serial, asked) in trusts where asked.page == id {
    trusts[serial] = nil
    asked.answer(.cancelAuthenticationChallenge, nil)
  }
  for (serial, asked) in permissionAsks where asked.page == id {
    permissionAsks[serial] = nil
    asked.decide(false)
  }
  for (serial, asked) in navigatingAsks where asked.page == id {
    navigatingAsks[serial] = nil
    asked.go(false)
  }
  externals = externals.filter { $0.value.page != id }
  externalAnswered[id] = nil
  recentOpens[id] = nil
}

extension Tab {
  func webView(
    _ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    answerChallenge(id, webView, challenge, navigating: host.navigating, completionHandler)
  }
}

// MARK: - Cookies before a page goes to a site

/// A page's navigation waiting for the shell to give WebKit the site's cookies from Bark's store.
private var navigatingAsks = [Int: (page: Int, go: (Bool) -> Void)]()
/// How long a navigation waits for them at most: past it, the page goes on without.
private let navigatingWait: TimeInterval = 3

/// Lets a page's main frame go to a web address once the shell has synced the site's cookies with
/// Bark's store (`Navigating`, answered by `navigating`), and at once otherwise. A redirect asks again
/// for its own address. Subframes go on at once: WebKit blocks the cookies of another site's frame.
/// `go` hears exactly once: whether the page may go, which it may unless it closed meanwhile.
func beforeNavigating(_ id: Int, _ action: WKNavigationAction, _ go: @escaping (Bool) -> Void) {
  guard action.targetFrame?.isMainFrame == true, let url = action.request.url,
    ["http", "https"].contains(url.scheme?.lowercased() ?? "")
  else { return go(true) }
  lastQuestion += 1
  let serial = lastQuestion
  navigatingAsks[serial] = (id, go)
  engineLine.emit("Navigating", id, ["serial": serial, "url": url.absoluteString])
  DispatchQueue.main.asyncAfter(deadline: .now() + navigatingWait) {
    navigatingAsks.removeValue(forKey: serial)?.go(true)
  }
}

// MARK: - Site permissions

/// A page's question about the camera, the microphone or the location, until the shell answers it.
private var permissionAsks = [Int: (page: Int, decide: (Bool) -> Void)]()


/// The origin a frame's request comes from, as the site controls name a site.
private func originOf(_ origin: WKSecurityOrigin) -> String {
  guard !origin.host.isEmpty else { return "" }
  let secure = origin.protocol != "http"
  let port = origin.port == 0 || origin.port == (secure ? 443 : 80) ? "" : ":\(origin.port)"
  return "\(origin.protocol)://\(origin.host)\(port)"
}

/// Asks the shell whether the page `id` (or a window it opened) may have `permissions`, which the site's
/// settings answer or its tab's prompt (`portable/questions.ts`). `decide` hears exactly once.
func askPermission(
  _ id: Int, _ permissions: [String], _ origin: WKSecurityOrigin, _ frame: WKFrameInfo,
  _ decide: @escaping (Bool) -> Void
) {
  guard pages[id] != nil, !permissions.isEmpty, permissions.allSatisfy(described) else {
    return decide(false)
  }
  lastQuestion += 1
  permissionAsks[lastQuestion] = (id, decide)
  engineLine.emit(
    "Permission", id,
    [
      "serial": lastQuestion, "permissions": permissions, "source": originOf(origin),
      "mainFrame": frame.isMainFrame,
    ])
}

// MARK: - Names WebKit keeps to itself
//
// What follows has no public API in the macOS SDK (checked against 26 and 27.3), so it is done as every
// WebKit browser does it, by a private name. RISK: WebKit may rename or drop any of them in a system
// update. Every private selector is asked for through `WebKitPrivate` before it is called by IMP
// (avoiding KVC `NSUndefinedKeyException` crashes), so the cost is the feature and never a crash, and
// the first time one is missing it is said on stderr. `scripts/webkit-spi.ts` and `docs/engines.md`
// keep the complete list in step with this code.

/// WebKit's private names, asked for in one place: where a system update took one away, Bark says so
/// once, on stderr, and goes on without what it gave, rather than degrading in silence.
/// `BARK_WEBKIT_DISABLE_PRIVATE` (`all` or comma-separated selector names) forces matching names off so
/// degradation paths can be exercised in tests without waiting for a macOS update.
enum WebKitPrivate {
  /// The names found missing, said once each.
  private static var missing = Set<String>()
  /// Selectors forced unavailable by `BARK_WEBKIT_DISABLE_PRIVATE`.
  private static let disabled: Set<String> = {
    guard let raw = ProcessInfo.processInfo.environment["BARK_WEBKIT_DISABLE_PRIVATE"], !raw.isEmpty
    else { return [] }
    return Set(raw.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty })
  }()

  private static func isDisabled(_ name: String) -> Bool {
    disabled.contains("all") || disabled.contains(name)
  }

  /// Whether `object` answers the private `name` (a selector); said once when it does not.
  static func answers(_ object: NSObject, _ name: String) -> Bool {
    if isDisabled(name) { return false }
    if object.responds(to: NSSelectorFromString(name)) { return true }
    if missing.insert(name).inserted {
      FileHandle.standardError.write(
        Data("WebKit has no \(name) on this system: what Bark uses it for is off\n".utf8))
    }
    return false
  }

  /// The private method `name` of `type`, when it has it; said once when it does not.
  static func method(_ type: AnyClass, _ name: String) -> Method? {
    if isDisabled(name) { return nil }
    if let method = class_getInstanceMethod(type, NSSelectorFromString(name)) { return method }
    if missing.insert(name).inserted {
      FileHandle.standardError.write(
        Data("WebKit has no \(name) on this system: what Bark uses it for is off\n".utf8))
    }
    return nil
  }

  /// Calls a private `BOOL` setter (`_setFoo:`) by IMP rather than KVC.
  static func setBool(_ object: NSObject, _ setter: String, _ value: Bool) {
    let selector = NSSelectorFromString(setter)
    guard answers(object, setter), let method = object.method(for: selector) else { return }
    typealias Setter = @convention(c) (AnyObject, Selector, ObjCBool) -> Void
    unsafeBitCast(method, to: Setter.self)(object, selector, ObjCBool(value))
  }

  /// Calls a private `NSUInteger` setter (`_setPageMuted:`) by IMP rather than KVC.
  static func setUInt(_ object: NSObject, _ setter: String, _ value: UInt) {
    let selector = NSSelectorFromString(setter)
    guard answers(object, setter), let method = object.method(for: selector) else { return }
    typealias Setter = @convention(c) (AnyObject, Selector, UInt) -> Void
    unsafeBitCast(method, to: Setter.self)(object, selector, value)
  }

  /// Calls a private `CGFloat` setter (`_setOverrideDeviceScaleFactor:`) by IMP rather than KVC.
  static func setCGFloat(_ object: NSObject, _ setter: String, _ value: CGFloat) {
    let selector = NSSelectorFromString(setter)
    guard answers(object, setter), let method = object.method(for: selector) else { return }
    typealias Setter = @convention(c) (AnyObject, Selector, CGFloat) -> Void
    unsafeBitCast(method, to: Setter.self)(object, selector, value)
  }

  /// Reads a private `BOOL` getter (`_isUserInitiated`) by IMP rather than KVC.
  static func bool(_ object: NSObject, _ getter: String) -> Bool? {
    let selector = NSSelectorFromString(getter)
    guard answers(object, getter), let method = object.method(for: selector) else { return nil }
    typealias Getter = @convention(c) (AnyObject, Selector) -> ObjCBool
    return unsafeBitCast(method, to: Getter.self)(object, selector).boolValue
  }

  /// Reads a private `pid_t` / `int32_t` getter (`_webProcessIdentifier`) by IMP rather than KVC.
  static func int32(_ object: NSObject, _ getter: String) -> Int32? {
    let selector = NSSelectorFromString(getter)
    guard answers(object, getter), let method = object.method(for: selector) else { return nil }
    typealias Getter = @convention(c) (AnyObject, Selector) -> Int32
    return unsafeBitCast(method, to: Getter.self)(object, selector)
  }

  /// Reads a private `NSUInteger` getter (`_mediaMutedState`) by IMP rather than KVC.
  static func uint(_ object: NSObject, _ getter: String) -> UInt? {
    let selector = NSSelectorFromString(getter)
    guard answers(object, getter), let method = object.method(for: selector) else { return nil }
    typealias Getter = @convention(c) (AnyObject, Selector) -> UInt
    return unsafeBitCast(method, to: Getter.self)(object, selector)
  }

  /// Reads a private getter returning an unowned Objective-C object (`_inspector`, `childFrames`,
  /// `info`), avoiding KVC exceptions.
  static func object(_ target: NSObject, _ getter: String) -> AnyObject? {
    let selector = NSSelectorFromString(getter)
    guard answers(target, getter) else { return nil }
    return target.perform(selector)?.takeUnretainedValue()
  }

  /// Calls a private method of two objects that returns one it does not own
  /// (`_printOperationWithPrintInfo:forFrame:`).
  static func object(_ target: NSObject, _ name: String, _ first: AnyObject, _ second: AnyObject) -> AnyObject? {
    guard answers(target, name) else { return nil }
    return target.perform(NSSelectorFromString(name), with: first, with: second)?.takeUnretainedValue()
  }

  /// Calls a zero-argument private method (`connect`, `close`) by IMP. Returns whether the selector existed.
  @discardableResult
  static func callVoid(_ target: NSObject, _ name: String) -> Bool {
    let selector = NSSelectorFromString(name)
    guard answers(target, name), let method = target.method(for: selector) else { return false }
    typealias Call = @convention(c) (AnyObject, Selector) -> Void
    unsafeBitCast(method, to: Call.self)(target, selector)
    return true
  }

  /// Calls a private method taking a `() -> Void` completion block (`_doAfterProcessingAllPendingMouseEvents:`).
  @discardableResult
  static func callCompletion(_ target: NSObject, _ name: String, _ done: @escaping () -> Void) -> Bool {
    let selector = NSSelectorFromString(name)
    guard answers(target, name), let method = target.method(for: selector) else { return false }
    typealias Call = @convention(c) (AnyObject, Selector, @escaping @convention(block) () -> Void) -> Void
    unsafeBitCast(method, to: Call.self)(target, selector, done)
    return true
  }

  /// Calls a private method taking an `(AnyObject?) -> Void` completion block (`_frames:`).
  @discardableResult
  static func callObjectCompletion(
    _ target: NSObject, _ name: String, _ done: @escaping (AnyObject?) -> Void
  ) -> Bool {
    let selector = NSSelectorFromString(name)
    guard answers(target, name), let method = target.method(for: selector) else { return false }
    typealias Call =
      @convention(c) (AnyObject, Selector, @escaping @convention(block) (AnyObject?) -> Void) -> Void
    unsafeBitCast(method, to: Call.self)(target, selector, done)
    return true
  }

  /// Calls a method taking a pre-allocated Objective-C block object by IMP (used for macOS 15's
  /// `closeAllMediaPresentationsWithCompletionHandler:` retain-count workaround).
  static func callBlock(
    _ target: NSObject, _ name: String, _ block: @escaping @convention(block) () -> Void
  ) {
    let selector = NSSelectorFromString(name)
    guard let impl = method(type(of: target), name) else { return }
    typealias Call = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
    // SAFETY: the method's implementation has this C signature (`self`, `_cmd`, a block), and the block
    // passed is an Objective-C object that lives as long as the app.
    let call = unsafeBitCast(method_getImplementation(impl), to: Call.self)
    call(target, selector, unsafeBitCast(block, to: AnyObject.self))
  }

  /// Calls `WKUserContentController._removeUserScript:` by IMP. Returns whether the selector existed.
  static func removeUserScript(_ controller: WKUserContentController, _ script: WKUserScript) -> Bool {
    let selector = NSSelectorFromString("_removeUserScript:")
    guard answers(controller, "_removeUserScript:"), let method = controller.method(for: selector)
    else { return false }
    typealias Remove = @convention(c) (AnyObject, Selector, WKUserScript) -> Void
    unsafeBitCast(method, to: Remove.self)(controller, selector, script)
    return true
  }
}

// MARK: - Preferences WebKit keeps to itself

/// A page's preferences beside the public ones: WebKit's inspector from the page's menu ("Inspect
/// Element"), and a video's Picture in Picture, which WebKit leaves off in a view of an app's own.
/// Protected media plays through FairPlay with WebKit's own defaults, the legacy API included.
func pagePreferences(_ preferences: WKPreferences) {
  WebKitPrivate.setBool(preferences, "_setDeveloperExtrasEnabled:", true)
  WebKitPrivate.setBool(preferences, "_setAllowsPictureInPictureMediaPlayback:", true)
}

// MARK: - Page source

/// The longest page whose source is shown, and how long it is waited for.
private let sourceLimit = 16 << 20
private let sourceWait: TimeInterval = 30

/// `view-source:` pages: the page at the address fetched again, as the profile's pages would with its
/// cookies, and shown as its text with each line numbered, as Chromium shows it. Nothing in it runs.
final class SourcePages: NSObject, WKURLSchemeHandler {
  private var running = Set<ObjectIdentifier>()
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieAcceptPolicy = .never
    config.httpShouldSetCookies = false
    config.timeoutIntervalForRequest = sourceWait
    config.timeoutIntervalForResource = sourceWait
    return URLSession(configuration: config)
  }()

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard let address = task.request.url, let page = sourceAddress(address) else {
      task.didFailWithError(invalid)
      return
    }
    let key = ObjectIdentifier(task)
    running.insert(key)
    webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
      guard let self else { return }
      var request = URLRequest(url: page)
      request.httpShouldHandleCookies = false
      for (field, value) in HTTPCookie.requestHeaderFields(with: cookies.filter { sends($0, to: page) }) {
        request.setValue(value, forHTTPHeaderField: field)
      }
      request.setValue(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) \(safariToken)",
        forHTTPHeaderField: "User-Agent")
      self.session.dataTask(with: request) { data, response, error in
        DispatchQueue.main.async {
          guard self.running.remove(key) != nil else { return }
          if let error { return task.didFailWithError(error) }
          guard let data, data.count <= sourceLimit else { return task.didFailWithError(invalid) }
          let text = sourceText(data, response?.textEncodingName)
          let body = Data(sourcePage(page.absoluteString, text).utf8)
          task.didReceive(
            URLResponse(
              url: address, mimeType: "text/html", expectedContentLength: body.count,
              textEncodingName: "utf-8"))
          task.didReceive(body)
          task.didFinish()
        }
      }.resume()
    }
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
    running.remove(ObjectIdentifier(task))
  }
}
let sourcePages = SourcePages()

/// The web address a `view-source:` address shows the source of; only one on the web.
private func sourceAddress(_ address: URL) -> URL? {
  let text = address.absoluteString
  guard text.lowercased().hasPrefix("view-source:"),
    let page = URL(string: String(text.dropFirst("view-source:".count))),
    ["http", "https"].contains(page.scheme?.lowercased() ?? "")
  else { return nil }
  return page
}

/// Whether the profile's pages would send `cookie` with a request for `url`.
private func sends(_ cookie: HTTPCookie, to url: URL) -> Bool {
  guard let host = url.host?.lowercased() else { return false }
  if let expires = cookie.expiresDate, expires < Date() { return false }
  if cookie.isSecure && url.scheme?.lowercased() != "https" { return false }
  let domain = cookie.domain.lowercased()
  let matches =
    domain.hasPrefix(".")
    ? host == domain.dropFirst() || host.hasSuffix(domain) : host == domain
  let path = url.path.isEmpty ? "/" : url.path
  return matches && (path == cookie.path || path.hasPrefix(cookie.path.hasSuffix("/") ? cookie.path : cookie.path + "/"))
}

/// The page's bytes as text, in the encoding its server named, or UTF-8 and then Latin-1.
private func sourceText(_ data: Data, _ encoding: String?) -> String {
  if let name = encoding {
    let found = CFStringConvertIANACharSetNameToEncoding(name as CFString)
    if found != kCFStringEncodingInvalidId,
      let text = String(data: data, encoding: String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(found)))
    {
      return text
    }
  }
  return String(data: data, encoding: .utf8) ?? String(decoding: data, as: UTF8.self)
}

/// The source as a page: each line numbered, wrapped, in the system's light or dark.
private func sourcePage(_ address: String, _ text: String) -> String {
  func escaped(_ value: String) -> String {
    value.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
  }
  let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map {
    "<li>\(escaped(String($0.hasSuffix("\r") ? $0.dropLast() : $0)))</li>"
  }
  return """
    <!doctype html><html><head><meta charset="utf-8">\
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">\
    <meta name="color-scheme" content="light dark"><title>view-source:\(escaped(address))</title>\
    <style>body{margin:0;font:12px/1.5 ui-monospace,Menlo,monospace}\
    ol{margin:0;padding:8px 16px 8px 6em}li{white-space:pre-wrap;overflow-wrap:anywhere;padding-left:1em}\
    li::marker{color:GrayText;font-size:11px}</style></head><body><ol>\(lines.joined())</ol></body></html>
    """
}

// MARK: - Dialogs

extension PageDialogs {
  /// A dialog of `frame` in the WebKit page `view`, titled as browsers title what a page says.
  func ask(
    _ view: WKWebView, _ frame: WKFrameInfo, _ message: String, buttons: [String],
    field: NSTextField? = nil, _ done: @escaping (Bool) -> Void
  ) {
    let origin = frame.securityOrigin
    let title = PageDialogs.title(
      host: origin.host, port: origin.port, secure: origin.protocol != "http",
      mainFrame: frame.isMainFrame)
    ask(view, title: title, message, buttons: buttons, field: field, done)
  }
}

// MARK: - Full screen

/// Where each window's pages were last stacked, kept while one of them is full screen.
private var heldStacks = [Int: () -> Void]()

extension Tab {
  /// WebKit shows an element full screen (a video's button, `requestFullscreen`) in a window of its
  /// own, leaving a placeholder where the page was. Until it is back the page is left as WebKit has
  /// it: moving it, rounding it or restacking its window would pull it out from under WebKit.
  func watchFullscreen() {
    host.watching = view.observe(\.fullscreenState, options: .new) { [weak self] view, _ in
      guard let self else { return }
      let full = view.fullscreenState != .notInFullscreen
      if full == self.host.fullscreen { return }
      self.host.fullscreen = full
      if full {
        view.layer?.cornerRadius = 0
        return
      }
      squircle(self.surface.layer, radius: self.host.radius)
      if let frame = self.host.frame { self.surface.frame = frame }
      self.host.frame = nil
      if let window = self.host.window { heldStacks.removeValue(forKey: window)?() }
    }
  }

  /// Whether the page's place waits for it to leave full screen.
  func holds(frame: NSRect) -> Bool {
    if host.fullscreen { host.frame = frame }
    return host.fullscreen
  }

  func holds(radius: CGFloat) -> Bool {
    host.radius = radius
    return host.fullscreen
  }
}

// MARK: - Closing in full screen

/// What a page that closes does about WebKit's full screen, by its `fullscreenState`: one
/// on its way in or out waits for WebKit to settle, one in full screen is taken out of it first, and any
/// other goes at once. Taking the view away while WebKit moves it between windows crashes WebKit
/// (`WebFullScreenManagerProxy::beganEnterFullScreen`).
enum FullscreenClose: Equatable {
  case removeNow, wait, leave

  init(_ state: WKWebView.FullscreenState) {
    switch state {
    case .enteringFullscreen, .exitingFullscreen: self = .wait
    case .inFullscreen: self = .leave
    default: self = .removeNow
    }
  }
}

/// The longest a closed page waits for WebKit's full screen to settle before its view goes anyway.
let fullscreenSettleLimit: TimeInterval = 5

/// The closed pages whose view waits for WebKit's full screen to settle, by the page's id.
private var settling = [Int: FullscreenSettle]()

/// A closed page's view, taken away once WebKit's full screen lets it go (`FullscreenClose`).
private final class FullscreenSettle {
  let view: WKWebView
  let id: Int
  /// The window the page was stacked in, whose restacking waits for the view to go (`holdsStack`).
  let window: Int?
  var watch: NSKeyValueObservation?
  var askedToLeave = false
  var done = false

  init(_ view: WKWebView, _ id: Int, _ window: Int?) {
    self.view = view
    self.id = id
    self.window = window
  }

  func step(giveUp: Bool) {
    guard !done else { return }
    switch giveUp ? .removeNow : FullscreenClose(view.fullscreenState) {
    case .wait: return
    case .leave:
      if !askedToLeave {
        askedToLeave = true
        closeMediaPresentations(view)
      }
    case .removeNow:
      done = true
      watch?.invalidate()
      watch = nil
      view.removeFromSuperview()
      settling[id] = nil
      // A restacking held for this view is done now, unless another page of the window still holds it.
      if let window, !stackHeld(window, []) { heldStacks.removeValue(forKey: window)?() }
    }
  }
}

extension Tab {
  /// Takes the closed page's view away, at once unless WebKit's full screen has it (`FullscreenClose`):
  /// then the view is hidden where it is, and goes once full screen settles, or after
  /// `fullscreenSettleLimit` at the latest.
  func removeView() {
    if FullscreenClose(view.fullscreenState) == .removeNow {
      view.removeFromSuperview()
      // A restacking held for this page, as it left full screen, is done now it has gone.
      if let window = host.window, !stackHeld(window, []) { heldStacks.removeValue(forKey: window)?() }
      return
    }
    view.isHidden = true
    let settle = FullscreenSettle(view, id, host.window)
    settling[id] = settle
    // `settling` keeps it until it is done; neither the observer nor the limit keeps it longer.
    settle.watch = view.observe(\.fullscreenState, options: [.new]) { [weak settle] _, _ in
      DispatchQueue.main.async { settle?.step(giveUp: false) }
    }
    settle.step(giveUp: false)
    DispatchQueue.main.asyncAfter(deadline: .now() + fullscreenSettleLimit) { [weak settle] in
      settle?.step(giveUp: true)
    }
  }
}

/// What `closeAllMediaPresentations` is given to call once done. macOS 15's WebKit keeps it without
/// retaining it and calls it later, as Picture in Picture closes or the view goes: a block made for one
/// call would be freed by then. This one lives as long as the app.
private let presentationsClosed: @convention(block) () -> Void = {}

/// Ends the page's full screen and Picture in Picture. On macOS 26+ uses the public API with a `nil`
/// handler directly; on older systems (macOS 15's WebKit kept the completion block unretained), hands
/// WebKit the process-lifetime block via IMP so Swift does not wrap it in an ephemeral closure.
func closeMediaPresentations(_ view: WKWebView) {
  if #available(macOS 26.0, *) {
    view.closeAllMediaPresentations(completionHandler: nil)
    return
  }
  WebKitPrivate.callBlock(view, "closeAllMediaPresentationsWithCompletionHandler:", presentationsClosed)
}

/// Whether a window's `stack` waits for a page of its to leave full screen. It is kept, and done then.
func holdsStack(_ window: Int, _ order: [Int], _ resume: @escaping () -> Void) -> Bool {
  if stackHeld(window, order) {
    heldStacks[window] = resume
    return true
  }
  heldStacks[window] = nil
  for key in order { pages[key]?.host.window = window }
  return false
}

/// Whether a page of the window's, or one about to be stacked in it, is full screen, or a closed one's view
/// still waits there for full screen to settle (`FullscreenSettle`): restacking would pull it out.
private func stackHeld(_ window: Int, _ order: [Int]) -> Bool {
  pages.values.contains(where: {
    $0.host.fullscreen && ($0.host.window == window || order.contains($0.id))
  }) || settling.values.contains(where: { $0.window == window })
}

// MARK: - Background

extension Tab {
  /// The colour under a page that paints none of its own: `#rrggbb`, or `#rrggbbaa` whose alpha of
  /// zero is no colour at all, so what Bark draws under a page shows until the page has painted
  /// rather than a white sheet.
  func setBackground(_ hex: String) {
    let digits = hex.dropFirst()
    guard hex.hasPrefix("#"), digits.count == 6 || digits.count == 8, UInt64(digits, radix: 16) != nil
    else { return }
    setDrawsBackground(view, !(digits.count == 8 && digits.hasSuffix("00")))
  }
}

// MARK: - The page's menu

private enum LinkPlace { case tab, split, little }

private final class LinkChoice: NSObject {
  let place: LinkPlace
  /// WebKit's own "Open Link in New Window", which knows the link.
  let original: NSMenuItem
  init(_ place: LinkPlace, _ original: NSMenuItem) {
    self.place = place
    self.original = original
  }
}

/// Bark's places for a link in WebKit's menu. WebKit does not say which link its menu is for, so a
/// choice is made through WebKit's own item: that asks for a window (`PagePopups`), which is given
/// the chosen place instead.
final class LinkMenu: NSObject {
  static let shared = LinkMenu()
  private var chosen: (place: LinkPlace, at: CFTimeInterval)?

  @objc fileprivate func open(_ sender: NSMenuItem) {
    guard let choice = sender.representedObject as? LinkChoice, let action = choice.original.action
    else { return }
    chosen = (choice.place, CACurrentMediaTime())
    NSApp.sendAction(action, to: choice.original.target, from: choice.original)
  }

  /// Where the link WebKit now asks a window for goes. Whether a menu's choice took it: a tab behind
  /// this one is the shell's to open, and a split or a Little Arc the host's.
  func take(_ id: Int, _ url: URL) -> Bool {
    // WebKit asks at once or not at all: a choice it never asked about is not the next window's.
    guard let chosen, CACurrentMediaTime() - chosen.at < 1 else { return false }
    self.chosen = nil
    switch chosen.place {
    case .tab: engineLine.emit("Open", id, ["url": url.absoluteString, "disposition": "BackgroundTab"])
    case .split: writeLine("link split \(id) \(url.absoluteString)")
    case .little: writeLine("link little \(id) \(url.absoluteString)")
    }
    return true
  }

  /// Puts Bark's link items where WebKit's "Open Link in New Window" was, and names for a tab what
  /// else opens in one here. The rest of the menu (Copy Link, Copy Image, spelling) is WebKit's.
  func customise(_ menu: NSMenu) {
    for item in menu.items
    where [
      "WKMenuItemIdentifierOpenImageInNewWindow", "WKMenuItemIdentifierOpenFrameInNewWindow",
      "WKMenuItemIdentifierOpenMediaInNewWindow",
    ].contains(item.identifier?.rawValue ?? "") {
      item.title = item.title.replacingOccurrences(of: "New Window", with: "New Tab")
    }
    guard
      let index = menu.items.firstIndex(where: {
        $0.identifier?.rawValue == "WKMenuItemIdentifierOpenLinkInNewWindow"
      })
    else { return }
    let original = menu.items[index]
    menu.removeItem(at: index)
    let places: [(String, LinkPlace)] = [
      ("Open Link in New Tab", .tab), ("Open Link in Split View", .split),
      ("Open Link in Little Arc", .little),
    ]
    for (offset, (title, place)) in places.enumerated() {
      let item = NSMenuItem(title: title, action: #selector(open(_:)), keyEquivalent: "")
      item.target = self
      item.representedObject = LinkChoice(place, original)
      menu.insertItem(item, at: index + offset)
    }
  }
}

// MARK: - The profile's own items in the page's menu
//
// WebKit's menu opens at once, with no time to ask the shell what to add, so each profile's items
// (its mods' commands) wait here, as the shell last said (`Session.setPageMenu`). Each shows where
// its context is under the pointer, which WebKit's own items say: a link, an image, or a selection.

private struct PageMenuItem {
  let key: Int
  let label: String
  let context: String
}

final class PageMenus: NSObject {
  static let shared = PageMenus()
  private var menus = [String: (label: String, items: [PageMenuItem])]()

  func set(_ profile: String, _ cmd: Object) {
    let items = (cmd["items"] as? [Object] ?? []).compactMap { item -> PageMenuItem? in
      guard let key = item["key"] as? Int, let label = item["label"] as? String,
        let context = item["context"] as? String
      else { return nil }
      return PageMenuItem(key: key, label: label, context: context)
    }
    if items.isEmpty {
      menus.removeValue(forKey: profile)
    } else {
      menus[profile] = (cmd["label"] as? String ?? "", items)
    }
  }

  /// What is under the pointer, as WebKit's own items for it say.
  private static func contexts(_ menu: NSMenu) -> Set<String> {
    let ids = Set(menu.items.compactMap { $0.identifier?.rawValue })
    var found: Set<String> = ["page"]
    if !ids.isDisjoint(with: ["WKMenuItemIdentifierOpenLink", "WKMenuItemIdentifierCopyLink"]) {
      found.insert("link")
    }
    if !ids.isDisjoint(with: ["WKMenuItemIdentifierCopyImage", "WKMenuItemIdentifierDownloadImage"]) {
      found.insert("image")
    }
    if !ids.isDisjoint(with: [
      "WKMenuItemIdentifierCopy", "WKMenuItemIdentifierLookUp", "WKMenuItemIdentifierSearchWeb",
    ]) {
      found.insert("selection")
    }
    return found
  }

  /// Adds the profile's items that show here to the end of the menu, in a submenu of their own.
  func customise(_ menu: NSMenu, page id: Int, profile: String) {
    guard let shown = menus[profile] else { return }
    let here = Self.contexts(menu)
    let items = shown.items.filter { here.contains($0.context) }
    guard !items.isEmpty else { return }
    let submenu = NSMenu(title: shown.label)
    for item in items {
      let entry = NSMenuItem(title: item.label, action: #selector(choose(_:)), keyEquivalent: "")
      entry.target = self
      entry.tag = item.key
      entry.representedObject = id
      submenu.addItem(entry)
    }
    let holder = NSMenuItem(title: shown.label, action: nil, keyEquivalent: "")
    holder.submenu = submenu
    menu.addItem(.separator())
    menu.addItem(holder)
  }

  @objc private func choose(_ sender: NSMenuItem) {
    guard let page = sender.representedObject as? Int else { return }
    engineLine.emit("MenuItem", page, ["key": sender.tag])
  }
}

// MARK: - Smoke test input

extension Tab {
  /// A smoke run's click on the page, delivered by AppKit as a person's is. What a script
  /// dispatches carries no modifier keys, so only this shows where a ⌘-click opens its link, and
  /// only a real press lets a page start playing.
  func testClick(_ cmd: Object) {
    guard smokeRun, let window = view.window else { return }
    // The point is the page's: from its top left.
    let y = view.isFlipped ? cmd.number("y") : view.bounds.height - cmd.number("y")
    let location = view.convert(NSPoint(x: cmd.number("x"), y: y), to: nil)
    var keys: NSEvent.ModifierFlags = []
    if cmd["command"] as? Bool == true { keys.insert(.command) }
    if cmd["shift"] as? Bool == true { keys.insert(.shift) }
    if cmd["option"] as? Bool == true { keys.insert(.option) }
    // Bark not the active app (a headless run is never): AppKit takes a press on its window only to bring
    // it in front, unless the view under the press takes a first one, which WebKit's does not. The view
    // AppKit's hit test finds there has the press then, so what covers the page still takes it from it.
    let root = window.contentView
    let hit =
      NSApp.isActive
      ? nil : root.flatMap { $0.hitTest($0.superview?.convert(location, from: nil) ?? location) }
    let right = cmd["right"] as? Bool == true
    // The window takes the press itself, past the app's monitor that hears a person's (`AppHost.swift`):
    // it is said as the monitor says it, of the page only where nothing covers it. The monitor hears no
    // right press, so a right-click is not said.
    let under = root.flatMap { $0.hitTest($0.superview?.convert(location, from: nil) ?? location) }
    if !right, under?.isDescendant(of: view) == true { engineLine.emit("Pressed", id, pressKeys(keys)) }
    for type: NSEvent.EventType in right ? [.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp] {
      if let event = NSEvent.mouseEvent(
        with: type, location: location, modifierFlags: keys,
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, eventNumber: 1, clickCount: 1, pressure: 1)
      {
        guard let hit else {
          window.sendEvent(event)
          continue
        }
        switch type {
        case .leftMouseDown: hit.mouseDown(with: event)
        case .rightMouseDown: hit.rightMouseDown(with: event)
        case .rightMouseUp: hit.rightMouseUp(with: event)
        default: hit.mouseUp(with: event)
        }
      }
    }
  }
}
