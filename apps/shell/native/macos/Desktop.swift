import AppKit
import BarkHost
import CryptoKit
import ImageIO
import QuickLookThumbnailing
import Security
import UniformTypeIdentifiers

// Apply the theme to the sidebar blur, alerts and choosers. Keep the system appearance on
// the window itself so pages can still observe changes to it.
var themeAppearance: NSAppearance?

// The system services Bark's desktop contract asks of AppKit (`rune/Desktop.ts`): alerts, the file
// picker, the share sheet, the Finder, pictures on the clipboard and from the web, a file dragged
// out of the window and the Dock's progress bar. A request carries a `serial` and is answered once
// with `reply`. Everything is asked over the main window.

/// The alerts on screen, by the token their request came with, so one nobody waits for can go.
private var alerts = [Int: NSAlert]()

/// The alert a request describes: its message, its buttons, and which of them Return and
/// Escape press.
private func makeAlert(_ cmd: Object) -> NSAlert {
  let alert = NSAlert()
  // In the theme's scheme, as the window it hangs from. An alert of a process of its own has none.
  alert.window.appearance = themeAppearance
  alert.messageText = cmd["message"] as? String ?? ""
  alert.informativeText = cmd["detail"] as? String ?? ""
  alert.alertStyle = cmd["kind"] as? String == "Warning" ? .warning : .informational
  let titles = cmd["buttons"] as? [String] ?? []
  for title in titles.isEmpty ? ["OK"] : titles { alert.addButton(withTitle: title) }
  // AppKit gives Return to the first button whatever it does. Bark says which one is safe to
  // press without reading, and which one Escape presses. Where it names none for Escape, a
  // button AppKit gave it to ("Cancel") keeps it.
  let preferred = cmd["defaultButton"] as? Int ?? 0
  let cancel = cmd["cancelButton"] as? Int
  for (index, button) in alert.buttons.enumerated() {
    if index == preferred {
      button.keyEquivalent = "\r"
    } else if index == cancel {
      button.keyEquivalent = "\u{1b}"
    } else if cancel != nil || button.keyEquivalent == "\r" {
      button.keyEquivalent = ""
    }
  }
  if let label = cmd["checkbox"] as? String {
    alert.showsSuppressionButton = true
    alert.suppressionButton?.title = label
  }
  return alert
}

/// The button pressed, counted from the first, or `cancel` when none was.
private func pressed(_ response: NSApplication.ModalResponse, _ cancel: Int?) -> Int {
  let first = NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
  return response.rawValue >= first ? response.rawValue - first : cancel ?? 0
}

private func ask(_ cmd: Object, _ serial: Int, _ window: NSWindow) {
  let alert = makeAlert(cmd)
  let cancel = cmd["cancelButton"] as? Int
  let token = cmd["token"] as? Int ?? 0
  alerts[token] = alert
  alert.beginSheetModal(for: window) { response in
    alerts[token] = nil
    // Taken away without a button pressed (`dismiss`): the cancel button's answer.
    reply(
      serial,
      ["button": pressed(response, cancel), "checked": alert.suppressionButton?.state == .on])
  }
}

/// An alert its asker waits on, unable to take an answer later (`askNow` in `rune/Desktop.ts`): a
/// process of its own shows it in front of the other apps and gives back the button pressed.
@_cdecl("bark_ask_now")
public func askNow(_ json: UnsafePointer<CChar>) -> Int32 {
  guard
    let cmd = try? JSONSerialization.jsonObject(with: Data(bytes: json, count: strlen(json)))
      as? Object
  else { return -1 }
  // A headless run shows nothing, so nobody would answer: the cancel button's answer, as a host with no
  // alert of its own gives (`portable/desktop.ts`).
  if headless { return Int32(cmd["cancelButton"] as? Int ?? 0) }
  let app = NSApplication.shared
  // No Dock icon of its own: the alert is Bark's.
  app.setActivationPolicy(.accessory)
  activateApp()
  return Int32(pressed(makeAlert(cmd).runModal(), cmd["cancelButton"] as? Int))
}

/// Takes the choice made in a chooser's menu.
private final class Chooser: NSObject {
  var chosen: String?
  @objc func pick(_ item: NSMenuItem) { chosen = item.representedObject as? String }
}

/// Asks which one with a menu at the pointer, each section a header then its choices: the id
/// of the one chosen, or nothing when the menu is dismissed.
private func choose(_ cmd: Object, _ serial: Int, _ window: NSWindow) {
  let menu = NSMenu()
  menu.appearance = themeAppearance
  menu.autoenablesItems = false
  let chooser = Chooser()
  for section in cmd["sections"] as? [Object] ?? [] {
    if menu.numberOfItems > 0 { menu.addItem(.separator()) }
    let header = NSMenuItem(
      title: section["title"] as? String ?? "", action: nil, keyEquivalent: "")
    header.isEnabled = false
    menu.addItem(header)
    let choices = section["choices"] as? [Object] ?? []
    if choices.isEmpty {
      let none = NSMenuItem(title: "None Found", action: nil, keyEquivalent: "")
      none.isEnabled = false
      menu.addItem(none)
    }
    for choice in choices {
      let item = NSMenuItem(
        title: choice["label"] as? String ?? "", action: #selector(Chooser.pick(_:)),
        keyEquivalent: "")
      item.target = chooser
      item.representedObject = choice["id"] as? String
      menu.addItem(item)
    }
  }
  guard let view = window.contentView else {
    reply(serial)
    return
  }
  // Tracks the menu until it closes, the chosen item's action run by then.
  menu.popUp(
    positioning: nil, at: view.convert(window.mouseLocationOutsideOfEventStream, from: nil),
    in: view)
  reply(serial, chooser.chosen)
}

private func pickFile(_ cmd: Object, _ serial: Int, _ window: NSWindow) {
  let panel = NSOpenPanel()
  panel.title = cmd["title"] as? String ?? ""
  panel.message = cmd["message"] as? String ?? ""
  panel.prompt = cmd["button"] as? String ?? "Open"
  panel.canChooseFiles = true
  panel.canChooseDirectories = false
  panel.allowsMultipleSelection = false
  panel.allowedContentTypes = (cmd["extensions"] as? [String] ?? []).compactMap {
    UTType(filenameExtension: $0)
  }
  panel.beginSheetModal(for: window) { response in
    reply(serial, response == .OK ? panel.url?.path : nil)
  }
}

private func share(_ cmd: Object, _ window: NSWindow) {
  guard let text = cmd["value"] as? String, let url = URL(string: text),
    let view = window.contentView
  else { return }
  // Bark counts from the top left, AppKit from the bottom left unless the view is flipped.
  // The picker hangs below the point, whose lower edge is the far one in a flipped view.
  let y = view.isFlipped ? cmd.number("y") : view.bounds.height - cmd.number("y")
  NSSharingServicePicker(items: [url]).show(
    relativeTo: NSRect(x: cmd.number("x"), y: y, width: 1, height: 1), of: view,
    preferredEdge: view.isFlipped ? .maxY : .minY)
}

/// A PNG of the file, `size` points wide: its Quick Look thumbnail, or its icon when it has none.
private func thumbnail(_ path: String, _ size: CGFloat, _ serial: Int) {
  let url = URL(fileURLWithPath: path)
  func png(_ image: CGImage) -> String? {
    NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?
      .base64EncodedString()
  }
  let request = QLThumbnailGenerator.Request(
    fileAt: url, size: CGSize(width: size, height: size), scale: 1, representationTypes: .thumbnail)
  QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { representation, _ in
    // Quick Look answers on a thread of its own.
    DispatchQueue.main.async {
      if let representation, let data = png(representation.cgImage) {
        reply(serial, data)
        return
      }
      let icon = NSWorkspace.shared.icon(forFile: path)
      var frame = NSRect(x: 0, y: 0, width: size, height: size)
      reply(serial, icon.cgImage(forProposedRect: &frame, context: nil, hints: nil).flatMap(png))
    }
  }
}

// MARK: - Pictures from the web
//
// A media session's artwork is an address on the web. The web UI's page loads it as any picture,
// in its own session. Here it is fetched with no cookies and nothing kept on disk, and only as far
// as a picture goes: an answer that is not one, or is too long, is dropped as it arrives.

/// The longest answer read, and how long one is waited for.
private let pictureLimit = 8 << 20
private let pictureWait: TimeInterval = 12

private final class PictureLoads: NSObject, URLSessionDataDelegate {
  private struct Load {
    let serial: Int
    let side: CGFloat
    var data = Data()
  }
  /// Read and written on the session's own queue only.
  private var loads = [Int: Load]()

  func begin(_ task: URLSessionDataTask, _ serial: Int, _ side: CGFloat) {
    session.delegateQueue.addOperation {
      self.loads[task.taskIdentifier] = Load(serial: serial, side: side)
      task.resume()
    }
  }
  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    let http = response as? HTTPURLResponse
    let picture =
      http?.statusCode == 200 && (response.mimeType ?? "").lowercased().hasPrefix("image/")
      && response.expectedContentLength <= Int64(pictureLimit)
    completionHandler(picture ? .allow : .cancel)
  }
  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard var load = loads[dataTask.taskIdentifier] else { return }
    // A length the server did not say, or lied about.
    if load.data.count + data.count > pictureLimit {
      dataTask.cancel()
      return
    }
    load.data.append(data)
    loads[dataTask.taskIdentifier] = load
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let load = loads.removeValue(forKey: task.taskIdentifier) else { return }
    let png = error == nil ? scaledPng(load.data, load.side) : nil
    DispatchQueue.main.async { reply(load.serial, png) }
  }
  /// A page on plain HTTP may name a picture there, and a redirect stays on the web.
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(webAddress(request.url) ? request : nil)
  }

  lazy var session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = pictureWait
    configuration.timeoutIntervalForResource = pictureWait
    configuration.httpCookieAcceptPolicy = .never
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    configuration.httpMaximumConnectionsPerHost = 2
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    return URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
  }()
}
private let pictureLoads = PictureLoads()

private func webAddress(_ url: URL?) -> Bool {
  let scheme = url?.scheme?.lowercased()
  return (scheme == "http" || scheme == "https") && url?.host?.isEmpty == false
}

/// The picture no more than `side` pixels on its longer side, as a PNG: it is decoded at that size
/// rather than whole, so a poster a few thousand pixels across costs a tile's memory.
func scaledPng(_ data: Data, _ side: CGFloat) -> String? {
  let unread = [kCGImageSourceShouldCache: false] as CFDictionary
  guard let source = CGImageSourceCreateWithData(data as CFData, unread),
    CGImageSourceGetCount(source) > 0
  else { return nil }
  let options: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: side,
  ]
  guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  else { return nil }
  return NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?
    .base64EncodedString()
}

private func fetchPicture(_ address: String, _ side: CGFloat, _ serial: Int) {
  guard let url = URL(string: address), webAddress(url) else {
    reply(serial)
    return
  }
  var request = URLRequest(url: url)
  request.httpShouldHandleCookies = false
  request.setValue("image/*", forHTTPHeaderField: "Accept")
  pictureLoads.begin(pictureLoads.session.dataTask(with: request), serial, side)
}

// MARK: - A file dragged out
//
// A finished download leaves its row for the Finder or another app, as on the web, where the shell
// starts the system's drag from the row's `dragstart`. The row is Rune's, which has seen the press
// and the first of the drag by the time the shell asks, so the session starts from where the
// pointer is now, and only while its button is still down: AppKit never ends a drag begun after.

private final class FileDragSource: NSObject, NSDraggingSource {
  func draggingSession(
    _ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext
  ) -> NSDragOperation { .copy }
  /// A copy is all that is offered, so a modifier key could only turn the drop into a refusal.
  func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }
}
private let fileDragSource = FileDragSource()
/// The side of the file's icon under the pointer, in points.
private let dragIconSide: CGFloat = 48

private func dragFile(_ path: String, from view: any FileDragView) {
  guard FileManager.default.fileExists(atPath: path), NSEvent.pressedMouseButtons & 1 == 1,
    let window = view.window
  else { return }
  let at = window.mouseLocationOutsideOfEventStream
  guard
    let event = NSEvent.mouseEvent(
      with: .leftMouseDragged, location: at, modifierFlags: [],
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
      context: nil, eventNumber: 0, clickCount: 1, pressure: 1)
  else { return }
  let item = NSDraggingItem(pasteboardWriter: URL(fileURLWithPath: path) as NSURL)
  let icon = NSWorkspace.shared.icon(forFile: path)
  icon.size = NSSize(width: dragIconSide, height: dragIconSide)
  let point = view.convert(at, from: nil)
  item.setDraggingFrame(
    NSRect(
      x: point.x - dragIconSide / 2, y: point.y - dragIconSide / 2, width: dragIconSide,
      height: dragIconSide),
    contents: icon)
  let session = view.beginDraggingSession(with: [item], event: event, source: fileDragSource)
  // Let go nowhere, the icon slides back to the row.
  session.animatesToStartingPositionsOnCancelOrFail = true
  session.draggingFormation = .none
  // AppKit follows the drag to its end: the row's own release never comes.
  view.pressTaken(at: point)
}

// MARK: - The Dock's progress bar
//
// The share of the downloads still arriving that has arrived, under the app's icon, as Electron's
// `setProgressBar` draws it: the icon with a bar along its foot, in a view the Dock tile shows
// in place of the icon until the downloads are done.

final class DockProgress: NSView {
  /// From 0 to 1, or `nil` while how much is to come is unknown.
  var fraction: Double?
  override func draw(_ dirty: NSRect) {
    NSApp.applicationIconImage.draw(in: bounds)
    let track = dockBar(in: bounds)
    let round = track.height / 2
    NSColor(white: 0, alpha: 0.55).setFill()
    NSBezierPath(roundedRect: track, xRadius: round, yRadius: round).fill()
    NSColor(white: 1, alpha: 0.9).setStroke()
    let edge = NSBezierPath(
      roundedRect: track.insetBy(dx: 0.5, dy: 0.5), xRadius: round, yRadius: round)
    edge.lineWidth = 1
    edge.stroke()
    let inner = track.insetBy(dx: 2, dy: 2)
    var filled = inner
    filled.size.width = dockFill(fraction, of: inner.width)
    (fraction == nil ? NSColor.controlAccentColor.withAlphaComponent(0.45) : .controlAccentColor)
      .setFill()
    NSBezierPath(roundedRect: filled, xRadius: inner.height / 2, yRadius: inner.height / 2).fill()
  }
}
/// Where the bar is on a Dock tile: across its foot, clear of the icon's own margin.
func dockBar(in tile: NSRect) -> NSRect {
  NSRect(
    x: tile.minX + tile.width * 0.1, y: tile.minY + tile.height * 0.06, width: tile.width * 0.8,
    height: max(6, tile.height * 0.1))
}
/// How much of a bar `width` long is filled: all of it while the size is unknown, and never so
/// little that a download just begun shows nothing.
func dockFill(_ fraction: Double?, of width: CGFloat) -> CGFloat {
  guard let fraction else { return width }
  return max(min(width, 4), width * CGFloat(max(0, min(1, fraction))))
}
private var dockProgress: DockProgress?

private func showDockProgress(_ cmd: Object) {
  let tile = NSApp.dockTile
  guard cmd["shown"] as? Bool == true else {
    if dockProgress != nil {
      dockProgress = nil
      tile.contentView = nil
      tile.display()
    }
    return
  }
  let view = dockProgress ?? DockProgress(frame: NSRect(origin: .zero, size: tile.size))
  view.fraction = (cmd["value"] as? NSNumber)?.doubleValue
  if dockProgress == nil {
    dockProgress = view
    tile.contentView = view
  }
  tile.display()
}

// MARK: - The default browser
//
// Only an app bundle can be the browser the system opens web links in: run from the workspace, the
// native process is a bare executable, and the settings where a browser is chosen open instead.

/// The app bundle the process runs from, or `nil` for a bare executable.
private func appBundle() -> URL? {
  let url = Bundle.main.bundleURL
  return url.pathExtension == "app" && Bundle.main.bundleIdentifier != nil ? url : nil
}

private func sameFile(_ a: URL, _ b: URL) -> Bool {
  a.standardizedFileURL.resolvingSymlinksInPath() == b.standardizedFileURL.resolvingSymlinksInPath()
}

private func isDefaultBrowser() -> Bool {
  guard let app = appBundle(), let probe = URL(string: "https://example.com/"),
    let handler = NSWorkspace.shared.urlForApplication(toOpen: probe)
  else { return false }
  return sameFile(handler, app)
}

/// Asks the system to open http and https links in Bark; macOS asks the person to confirm. Answers
/// whether it did.
private func makeDefaultBrowser(_ serial: Int) {
  guard #available(macOS 12.0, *), let app = appBundle() else {
    if let url = URL(string: "x-apple.systempreferences:com.apple.Desktop-Settings.extension") {
      NSWorkspace.shared.open(url)
    }
    return reply(serial, false)
  }
  NSWorkspace.shared.setDefaultApplication(at: app, toOpenURLsWithScheme: "http") { error in
    guard error == nil else { return DispatchQueue.main.async { reply(serial, false) } }
    NSWorkspace.shared.setDefaultApplication(at: app, toOpenURLsWithScheme: "https") { error in
      DispatchQueue.main.async { reply(serial, error == nil) }
    }
  }
}

// MARK: - Links from other apps
//
// A web page on disk the Finder opens with Bark comes as an Apple event to open documents. macOS sends the
// one that launched Bark as it finishes launching, before the window and well before the browser: each
// goes to the shell as it comes (`open-file`), which keeps it until the browser takes it. A link another
// app opens while Bark is the default browser (`kAEGetURL`) is Rune's to hear (`open_url` in `main.rs`):
// Rune takes away any other handler of it once its windows have started. Both name the app the link came
// from (`SourceApp`).

/// The pages on disk Bark opens as a browser: what its bundle says it views (`CFBundleDocumentTypes`).
private let webPageExtensions: Set<String> = ["html", "htm", "xhtml", "xht", "shtml"]

private final class Links: NSObject {
  static let shared = Links()

  func say(_ kind: String, _ value: String) {
    // One line each: a path that would break it is no page.
    guard !value.isEmpty, !value.contains(where: { $0 == "\n" || $0 == "\r" }) else { return }
    writeLine(SourceApp.line("\(kind) \(value)"))
  }

  @objc func openDocuments(
    _ event: NSAppleEventDescriptor, withReplyEvent reply: NSAppleEventDescriptor
  ) {
    guard let list = event.paramDescriptor(forKeyword: keyDirectObject) else { return }
    let items =
      list.numberOfItems == 0 ? [list] : (1...list.numberOfItems).compactMap { list.atIndex($0) }
    for item in items {
      guard let url = item.fileURLValue ?? item.coerce(toDescriptorType: typeFileURL)?.fileURLValue,
        webPageExtensions.contains(url.pathExtension.lowercased())
      else { continue }
      say("open-file", url.path)
    }
  }
}

/// Hands the shell a link another app opened with Bark, from Rune's handler (`open_url` in `input.rs`).
@_cdecl("bark_open_url")
public func openUrl(_ url: UnsafePointer<CChar>) { Links.shared.say("open-url", String(cString: url)) }

/// Listens for web pages on disk opened with Bark from the moment AppKit can deliver them. Called before
/// the app runs: AppKit puts its own handlers in place as it starts to finish launching, and this replaces
/// its one then, before the event that launched Bark is read.
@_cdecl("bark_listen_links")
public func listenForLinks() {
  _ = NotificationCenter.default.addObserver(
    forName: NSApplication.willFinishLaunchingNotification, object: nil, queue: nil
  ) { _ in
    SourceApp.follow()
    NSAppleEventManager.shared().setEventHandler(
      Links.shared, andSelector: #selector(Links.openDocuments(_:withReplyEvent:)),
      forEventClass: AEEventClass(kCoreEventClass), andEventID: AEEventID(kAEOpenDocuments))
  }
}

// MARK: - Bark Sync's folder and key
//
// Bark Sync (`apps/shell/src/sync/vault.ts`) asks for the folder its vault is in, and keeps the vault's key
// on this Mac sealed with a key of the Mac's own: one AES-256 key in the login Keychain, made the first
// time, which never leaves this process. What the shell keeps on disk is the sealed bytes alone.

/// The folder to create Bark Sync in, or the one with Bark Sync in it.
private func chooseFolder(_ cmd: Object, _ serial: Int, _ window: NSWindow) {
  let panel = NSOpenPanel()
  panel.title = cmd["title"] as? String ?? ""
  panel.message = cmd["message"] as? String ?? ""
  panel.prompt = cmd["button"] as? String ?? "Choose"
  panel.canChooseFiles = false
  panel.canChooseDirectories = true
  panel.canCreateDirectories = cmd["create"] as? Bool == true
  panel.allowsMultipleSelection = false
  panel.beginSheetModal(for: window) { response in
    reply(serial, response == .OK ? panel.url?.path : nil)
  }
}

private struct KeychainFailed: LocalizedError {
  let status: OSStatus
  var errorDescription: String? {
    SecCopyErrorMessageString(status, nil) as String? ?? "Keychain error \(status)"
  }
}

/// What tells sealed bytes from another version's.
private let sealVersion: UInt8 = 1
private let sealContext = Data("Bark Sync/local key".utf8)

/// The Mac's key for Bark Sync, from the Keychain: made there with `create` when there is none.
private func syncKey(create: Bool) throws -> SymmetricKey {
  let item: [CFString: Any] = [
    kSecClass: kSecClassGenericPassword,
    kSecAttrService: "Bark Sync",
    kSecAttrAccount: "Local key",
  ]
  var found: CFTypeRef?
  let query = item.merging([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]) { $1 }
  let status = SecItemCopyMatching(query as CFDictionary, &found)
  if status == errSecSuccess {
    guard let data = found as? Data, data.count == 32 else {
      throw KeychainFailed(status: errSecDecode)
    }
    return SymmetricKey(data: data)
  }
  guard status == errSecItemNotFound, create else { throw KeychainFailed(status: status) }
  let key = SymmetricKey(size: .bits256)
  let added = item.merging([
    kSecValueData: key.withUnsafeBytes { Data($0) },
    kSecAttrLabel: "Bark Sync",
    kSecAttrDescription: "Unlocks Bark Sync on this Mac",
  ]) { $1 }
  let adding = SecItemAdd(added as CFDictionary, nil)
  // Another request made it first.
  if adding == errSecDuplicateItem { return try syncKey(create: false) }
  guard adding == errSecSuccess else { throw KeychainFailed(status: adding) }
  return key
}

/// The text sealed with the Mac's key, as base64.
func syncProtect(_ text: String) throws -> String {
  let box = try AES.GCM.seal(
    Data(text.utf8), using: syncKey(create: true), authenticating: sealContext)
  guard let combined = box.combined else { throw KeychainFailed(status: errSecInternalError) }
  return (Data([sealVersion]) + combined).base64EncodedString()
}

/// The text `syncProtect` sealed.
func syncUnlock(_ sealed: String) throws -> String {
  guard let data = Data(base64Encoded: sealed), data.first == sealVersion else {
    throw KeychainFailed(status: errSecDecode)
  }
  let box = try AES.GCM.SealedBox(combined: data.dropFirst())
  let opened = try AES.GCM.open(box, using: syncKey(create: false), authenticating: sealContext)
  guard let text = String(data: opened, encoding: .utf8) else {
    throw KeychainFailed(status: errSecDecode)
  }
  return text
}

/// Seals or opens off the main thread, which the Keychain may hold while it asks the person, and answers
/// on it.
private func keychainReply(_ serial: Int, _ work: @escaping () throws -> String) {
  DispatchQueue.global(qos: .userInitiated).async {
    let result = Result { try work() }
    DispatchQueue.main.async {
      switch result {
      case .success(let value): reply(serial, value)
      case .failure(let error): reply(serial, nil, error)
      }
    }
  }
}

// MARK: - The Dock's icon

/// Shows the picture at `path` as the app's icon until Bark quits or another replaces it, under the
/// downloads' progress bar too.
private func showDockIcon(_ path: String) {
  guard let image = NSImage(contentsOfFile: path), image.isValid else { return }
  NSApp.applicationIconImage = image
  dockProgress?.needsDisplay = true
  NSApp.dockTile.display()
}

// MARK: - Pictures as pixels
//
// A favicon's main colour, which a Favorite's ring is drawn in, is read from its pixels: ImageIO
// decodes whatever the system can (PNG, JPEG, GIF, WebP, ICO, ICNS), at the size asked.

/// The image in `data` as `side` by `side` BGRA pixels, or `nil` when the system cannot decode it.
func decodedPixels(_ data: Data, side: Int) -> Data? {
  guard side > 0, let source = CGImageSourceCreateWithData(data as CFData, nil),
    CGImageSourceGetCount(source) > 0
  else { return nil }
  let options: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceThumbnailMaxPixelSize: side,
    kCGImageSourceCreateThumbnailWithTransform: true,
  ]
  guard
    let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
      ?? CGImageSourceCreateImageAtIndex(source, 0, nil)
  else { return nil }
  return bgraPixels(image, width: side, height: side)
}

// MARK: - Memory
//
// Memory Saver puts tabs to sleep sooner as the Mac runs short, and first those whose page holds the
// most (`Desktop.memory`, `Desktop.processMemory`).

/// The bytes in use as Activity Monitor counts them: apps' own, less what they let go of first, the
/// wired and the compressed. What is left is available without swapping.
private func memoryInUse() -> UInt64? {
  var stats = vm_statistics64()
  var count = mach_msg_type_number_t(
    MemoryLayout<vm_statistics64>.size / MemoryLayout<integer_t>.size)
  let result = withUnsafeMutablePointer(to: &stats) {
    $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
      host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &count)
    }
  }
  guard result == KERN_SUCCESS else { return nil }
  let pages =
    UInt64(stats.internal_page_count)
    - min(UInt64(stats.internal_page_count), UInt64(stats.purgeable_count))
    + UInt64(stats.wire_count) + UInt64(stats.compressor_page_count)
  return pages * UInt64(vm_kernel_page_size)
}

/// The memory the process holds, as the system charges it (its footprint), or `nil` when it cannot say.
private func footprint(_ pid: Int) -> UInt64? {
  var info = rusage_info_v4()
  let result = withUnsafeMutablePointer(to: &info) {
    $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
      proc_pid_rusage(pid_t(pid), RUSAGE_INFO_V4, $0)
    }
  }
  return result == 0 ? info.ri_phys_footprint : nil
}

/// The Mac's memory, and what each process that draws a page holds, by its process id.
private func memorySample(_ processIds: Set<Int>) -> Object {
  let total = ProcessInfo.processInfo.physicalMemory
  var sample: Object = ["total": Double(total)]
  if let used = memoryInUse() { sample["available"] = Double(total - min(total, used)) }
  var processes = [String: Double]()
  for pid in processIds {
    if let bytes = footprint(pid) { processes[String(pid)] = Double(bytes) }
  }
  sample["processes"] = processes
  return sample
}

/// Whether `op` was one of the desktop's, which is then done.
public func desktopService(
  _ op: String, _ cmd: Object, _ window: NSWindow, _ source: (any FileDragView)?,
  _ processIds: () -> Set<Int>
) -> Bool {
  let serial = cmd["serial"] as? Int ?? 0
  let value = cmd["value"] as? String
  switch op {
  case "ask": ask(cmd, serial, window)
  case "dismiss":
    if let alert = alerts[cmd["token"] as? Int ?? 0] {
      window.endSheet(alert.window, returnCode: .abort)
    }
  case "pickFile": pickFile(cmd, serial, window)
  case "chooseFolder": chooseFolder(cmd, serial, window)
  case "syncProtect":
    guard let value else {
      reply(serial, nil, invalid)
      return true
    }
    keychainReply(serial) { try syncProtect(value) }
  case "syncUnlock":
    guard let value else {
      reply(serial, nil, invalid)
      return true
    }
    keychainReply(serial) { try syncUnlock(value) }
  case "choose": choose(cmd, serial, window)
  case "share": share(cmd, window)
  case "openPath":
    if let value { NSWorkspace.shared.open(URL(fileURLWithPath: value)) }
  case "reveal":
    if let value {
      NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: value)])
    }
  case "trash":
    guard let value else {
      reply(serial, nil, invalid)
      return true
    }
    do {
      try FileManager.default.trashItem(at: URL(fileURLWithPath: value), resultingItemURL: nil)
      reply(serial)
    } catch {
      reply(serial, nil, error)
    }
  case "thumbnail":
    guard let value else {
      reply(serial)
      return true
    }
    thumbnail(value, max(16, min(1024, cmd.number("size"))), serial)
  case "fetchPicture":
    guard let value else {
      reply(serial)
      return true
    }
    fetchPicture(value, max(16, min(1024, cmd.number("size"))), serial)
  case "pixels":
    guard let value, let data = Data(base64Encoded: value) else {
      reply(serial)
      return true
    }
    let side = Int(max(1, min(256, cmd.number("size"))))
    DispatchQueue.global(qos: .utility).async {
      let pixels = decodedPixels(data, side: side)?.base64EncodedString()
      DispatchQueue.main.async { reply(serial, pixels) }
    }
  case "memory": reply(serial, memorySample(processIds()))
  case "dragFile":
    if let value, let view = source { dragFile(value, from: view) }
  case "dockProgress": showDockProgress(cmd)
  case "dockIcon": if let value { showDockIcon(value) }
  case "giveFocusBack": if let value { SourceApp.giveBack(value) }
  case "isDefaultBrowser": reply(serial, isDefaultBrowser())
  case "makeDefaultBrowser": makeDefaultBrowser(serial)
  case "downloadFinished":
    // The Downloads stack in the Dock bounces for a file that arrived in it, as for Safari's.
    if let value {
      DistributedNotificationCenter.default().post(
        name: Notification.Name("com.apple.DownloadFileFinished"), object: value)
    }
  case "clipboard":
    if let text = cmd["value"] as? String {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    }
  case "readClipboard": reply(serial, NSPasteboard.general.string(forType: .string))
  case "clipboardPng":
    guard let value, let png = Data(base64Encoded: value) else {
      reply(serial, nil, invalid)
      return true
    }
    NSPasteboard.general.clearContents()
    if NSPasteboard.general.setData(png, forType: .png) {
      reply(serial)
    } else {
      reply(serial, nil, invalid)
    }
  default: return false
  }
  return true
}
