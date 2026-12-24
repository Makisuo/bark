import BarkHost
import AppKit
import ImageIO
import UniformTypeIdentifiers
import WebKit

// MARK: - Agent control

// What agent control does in a page (`engine/webkit/devtools.ts`), one request per row of the table in
// `docs/rune-extensions-and-agents.md`: scripts in a world of Bark's own in any frame, pictures,
// trusted input, the page's dialogs and file panels, and the devices an offscreen page stands in for.
//
// Each is an `agent` request with an `action`, answered once. A page the agent drives tells it of its
// dialogs (`Dialog`, `DialogClosed`), and a script's page asks it to run requests (`Call`, `Console`).

/// The world the page script runs in, apart from the page's own scripts and from Bark's other worlds.
let agentWorld = WKContentWorld.world(name: "Bark-agent")

private struct AgentFailure: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

/// What agent control keeps of one page.
final class AgentPage {
  /// Whether the page's dialogs wait for the agent rather than showing (`agentWatch`).
  var watching = false
  /// The open dialog's answer, while one waits for the agent.
  var dialog: ((Bool, String?) -> Void)?
  /// Files staged for the page's next file panel, and who hears that it took them.
  var files: (urls: [URL], taken: (Error?) -> Void)?
  /// The device pixel ratio the page is pictured at, once a device's is set.
  var scale: CGFloat?
  /// The hidden window an offscreen page draws in.
  var window: NSWindow?
  /// The mouse button held down, which turns a move into a drag.
  var held: String?
  /// A script page's `bark` calls, waiting for their answers.
  var calls = [Int: (Any?, String?) -> Void]()
  var callSerial = 0
  var handler: AgentCalls?
  /// A right click the agent made, whose menu is closed again at once: nobody is there to choose.
  var rightClicking = false
}

private var agentPages = [Int: AgentPage]()
private func agentPage(_ id: Int) -> AgentPage {
  if let page = agentPages[id] { return page }
  let page = AgentPage()
  agentPages[id] = page
  return page
}

/// Whether the agent's right click made this menu: it closes again as it opens.
func agentClosesMenu(_ view: NSView, _ menu: NSMenu) -> Bool {
  guard
    let entry = agentPages.first(where: { pages[$0.key]?.view === view && $0.value.rightClicking })
  else { return false }
  entry.value.rightClicking = false
  RunLoop.main.perform(inModes: [.eventTracking, .default]) { menu.cancelTrackingWithoutAnimation() }
  return true
}

/// The page is gone: what waits on it is answered, and its hidden window goes.
func agentForget(_ id: Int) {
  guard let page = agentPages.removeValue(forKey: id) else { return }
  page.dialog?(false, nil)
  page.files?.taken(AgentFailure("The page closed"))
  for call in page.calls.values { call(nil, "The page closed") }
  page.window?.contentView = nil
  page.window?.close()
}

/// Whether the agent answers the page's dialog: it waits for `dialog`, and is not shown.
func agentAsks(
  _ id: Int, _ kind: String, _ message: String, _ prompt: String?,
  _ done: @escaping (Bool, String?) -> Void
) -> Bool {
  guard let page = agentPages[id], page.watching, page.dialog == nil else { return false }
  page.dialog = done
  var fields: Object = ["kind": kind, "message": message]
  if let prompt { fields["prompt"] = prompt }
  engineLine.emit("Dialog", id, fields)
  return true
}

/// Whether the page is an agent's: one it watches, or one in a window of its own off the screen.
func agentWorks(_ id: Int, _ view: NSView) -> Bool {
  guard let page = agentPages[id] else { return false }
  return page.watching || (page.window != nil && view.window === page.window)
}

/// The files the agent staged for the page's file panel, given instead of showing the panel.
func agentFiles(_ id: Int) -> [URL]? {
  guard let page = agentPages[id], let staged = page.files else { return nil }
  page.files = nil
  staged.taken(nil)
  return staged.urls
}

// MARK: Frames

/// The frame at `path`: "0" is the main frame, and "0/2/1" the second child of the third child of it,
/// in the order `window.frames` has them. WebKit lists a page's frames, cross-origin ones included, as a
/// tree (`_frames:`), each with the `WKFrameInfo` a script is run in.
private func frame(_ view: WKWebView, _ path: String, _ done: @escaping (Result<WKFrameInfo?, Error>) -> Void) {
  let steps = path.split(separator: "/").dropFirst().compactMap { Int($0) }
  if steps.isEmpty { return done(.success(nil)) }
  let called = WebKitPrivate.callObjectCompletion(view, "_frames:") { root in
    var node = root as? NSObject
    for step in steps {
      guard let current = node,
        let children = WebKitPrivate.object(current, "childFrames") as? [AnyObject]
      else {
        node = nil
        break
      }
      node = children.indices.contains(step) ? children[step] as? NSObject : nil
    }
    if let current = node, let info = WebKitPrivate.object(current, "info") as? WKFrameInfo {
      done(.success(info))
    } else {
      done(.failure(AgentFailure("Cannot find context: the frame has gone from the page")))
    }
  }
  if !called { done(.failure(AgentFailure("Cannot find context: WebKit lists no frames"))) }
}

/// What a script that threw says, as `exception: …`; any other failure as WebKit words it.
private func scriptFailure(_ error: Error) -> AgentFailure {
  let info = (error as NSError).userInfo
  if let message = info["WKJavaScriptExceptionMessage"] as? String {
    return AgentFailure("exception: \(message)")
  }
  return AgentFailure(error.localizedDescription)
}

/// Runs `code` in a frame: as a function's body whose promise is waited for (`call`), or as a script
/// whose last statement is what it gives (`evaluate`).
private func run(_ view: WKWebView, _ cmd: Object, _ serial: Int) {
  let code = cmd["code"] as? String ?? ""
  let world: WKContentWorld = cmd["world"] as? String == "page" ? .page : agentWorld
  let arguments = cmd["arguments"] as? [String: Any] ?? [:]
  let evaluate = cmd["mode"] as? String == "evaluate"
  frame(view, cmd["frame"] as? String ?? "0") { found in
    switch found {
    case .failure(let error): engineLine.reply(serial, nil, error)
    case .success(let info):
      let answer = { (result: Result<Any, Error>) in
        switch result {
        case .success(let value): engineLine.reply(serial, value)
        case .failure(let error): engineLine.reply(serial, nil, scriptFailure(error))
        }
      }
      if evaluate {
        view.evaluateJavaScript(code, in: info, in: world, completionHandler: answer)
      } else {
        view.callAsyncJavaScript(code, arguments: arguments, in: info, in: world) { result in
          // A function that gives nothing gives `undefined`, which WebKit has no value for.
          if case .success = result { return answer(result) }
          if case .failure(let error) = result,
            (error as NSError).code == WKError.javaScriptResultTypeIsUnsupported.rawValue
          {
            return engineLine.reply(serial, nil)
          }
          answer(result)
        }
      }
    }
  }
}

// MARK: Input

/// The protocol's modifier bits as AppKit's.
private func modifiers(_ bits: Int) -> NSEvent.ModifierFlags {
  var flags: NSEvent.ModifierFlags = []
  if bits & 1 != 0 { flags.insert(.option) }
  if bits & 2 != 0 { flags.insert(.control) }
  if bits & 4 != 0 { flags.insert(.command) }
  if bits & 8 != 0 { flags.insert(.shift) }
  return flags
}

/// Where a point in the page's viewport, in CSS pixels, is in the view, and in its window.
private func located(_ view: WKWebView, _ x: CGFloat, _ y: CGFloat) -> NSPoint {
  let zoom = view.pageZoom * view.magnification
  return view.convert(NSPoint(x: x * zoom, y: y * zoom), to: nil)
}

/// A mouse event, sent to the view itself rather than through its window, so a tab behind others or
/// out of the window still gets it. WebKit takes it as a person's: the page sees it as trusted.
private func mouse(_ id: Int, _ view: WKWebView, _ cmd: Object, _ serial: Int) {
  let page = agentPage(id)
  let kind = cmd["type"] as? String ?? ""
  let button = cmd["button"] as? String ?? "left"
  let at = located(view, cmd.number("x"), cmd.number("y"))
  let flags = modifiers(cmd["modifiers"] as? Int ?? 0)
  let time = ProcessInfo.processInfo.systemUptime
  let number = view.window?.windowNumber ?? 0
  if kind == "mouseWheel" {
    // AppKit makes a scroll only from Quartz's: pixels, with down positive as the page has it.
    guard
      let scroll = CGEvent(
        scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
        wheel1: Int32(-cmd.number("deltaY")), wheel2: Int32(-cmd.number("deltaX")), wheel3: 0)
    else { return engineLine.reply(serial, nil, AgentFailure("Could not make a scroll")) }
    scroll.location = view.window.map { $0.convertPoint(toScreen: at) } ?? at
    scroll.flags = CGEventFlags(rawValue: UInt64(flags.rawValue))
    guard let event = NSEvent(cgEvent: scroll) else {
      return engineLine.reply(serial, nil, AgentFailure("Could not make a scroll"))
    }
    view.scrollWheel(with: event)
    return engineLine.reply(serial)
  }
  let type: NSEvent.EventType
  switch (kind, button) {
  case ("mousePressed", "right"): type = .rightMouseDown
  case ("mousePressed", "middle"): type = .otherMouseDown
  case ("mousePressed", _): type = .leftMouseDown
  case ("mouseReleased", "right"): type = .rightMouseUp
  case ("mouseReleased", "middle"): type = .otherMouseUp
  case ("mouseReleased", _): type = .leftMouseUp
  case ("mouseMoved", _):
    switch page.held {
    case "left": type = .leftMouseDragged
    case "right": type = .rightMouseDragged
    case "middle": type = .otherMouseDragged
    default: type = .mouseMoved
    }
  default: return engineLine.reply(serial, nil, AgentFailure("No mouse event \(kind)"))
  }
  guard
    let event = NSEvent.mouseEvent(
      with: type, location: at, modifierFlags: flags, timestamp: time, windowNumber: number,
      context: nil, eventNumber: 0, clickCount: max(1, cmd["clickCount"] as? Int ?? 1),
      pressure: kind == "mousePressed" ? 1 : 0)
  else { return engineLine.reply(serial, nil, AgentFailure("Could not make a mouse event")) }
  switch type {
  case .leftMouseDown:
    page.held = "left"
    view.mouseDown(with: event)
  case .rightMouseDown:
    page.held = "right"
    page.rightClicking = true
    view.rightMouseDown(with: event)
  case .otherMouseDown:
    page.held = "middle"
    view.otherMouseDown(with: event)
  case .leftMouseUp:
    page.held = nil
    view.mouseUp(with: event)
  case .rightMouseUp:
    page.held = nil
    view.rightMouseUp(with: event)
  case .otherMouseUp:
    page.held = nil
    view.otherMouseUp(with: event)
  case .leftMouseDragged: view.mouseDragged(with: event)
  case .rightMouseDragged: view.rightMouseDragged(with: event)
  case .otherMouseDragged: view.otherMouseDragged(with: event)
  default: view.mouseMoved(with: event)
  }
  // Answered once the page has handled it, as the protocol is: what is asked next sees what it did.
  if !WebKitPrivate.callCompletion(view, "_doAfterProcessingAllPendingMouseEvents:", {
    engineLine.reply(serial)
  }) {
    engineLine.reply(serial)
  }
}

/// The Mac's key codes, by the DOM's names for the keys.
private let keyCodes: [String: UInt16] = [
  "KeyA": 0, "KeyS": 1, "KeyD": 2, "KeyF": 3, "KeyH": 4, "KeyG": 5, "KeyZ": 6, "KeyX": 7, "KeyC": 8,
  "KeyV": 9, "KeyB": 11, "KeyQ": 12, "KeyW": 13, "KeyE": 14, "KeyR": 15, "KeyY": 16, "KeyT": 17,
  "Digit1": 18, "Digit2": 19, "Digit3": 20, "Digit4": 21, "Digit6": 22, "Digit5": 23, "Equal": 24,
  "Digit9": 25, "Digit7": 26, "Minus": 27, "Digit8": 28, "Digit0": 29, "BracketRight": 30, "KeyO": 31,
  "KeyU": 32, "BracketLeft": 33, "KeyI": 34, "KeyP": 35, "Enter": 36, "KeyL": 37, "KeyJ": 38,
  "Quote": 39, "KeyK": 40, "Semicolon": 41, "Backslash": 42, "Comma": 43, "Slash": 44, "KeyN": 45,
  "KeyM": 46, "Period": 47, "Tab": 48, "Space": 49, "Backquote": 50, "Backspace": 51, "Escape": 53,
  "F5": 96, "F6": 97, "F7": 98, "F3": 99, "F8": 100, "F9": 101, "F11": 103, "F10": 109, "F12": 111,
  "Home": 115, "PageUp": 116, "Delete": 117, "F4": 118, "End": 119, "F2": 120, "PageDown": 121,
  "F1": 122, "ArrowLeft": 123, "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126,
]

/// What AppKit says a key types, for the keys that type nothing a person would read.
private func characters(_ key: String) -> String? {
  let function: [String: Int] = [
    "ArrowUp": NSUpArrowFunctionKey, "ArrowDown": NSDownArrowFunctionKey,
    "ArrowLeft": NSLeftArrowFunctionKey, "ArrowRight": NSRightArrowFunctionKey,
    "Delete": NSDeleteFunctionKey, "Home": NSHomeFunctionKey, "End": NSEndFunctionKey,
    "PageUp": NSPageUpFunctionKey, "PageDown": NSPageDownFunctionKey,
  ]
  if let code = function[key], let scalar = UnicodeScalar(code) { return String(Character(scalar)) }
  if key.count > 1, key.hasPrefix("F"), let number = Int(key.dropFirst()), (1...12).contains(number),
    let scalar = UnicodeScalar(NSF1FunctionKey + number - 1)
  {
    return String(Character(scalar))
  }
  switch key {
  case "Enter": return "\r"
  case "Tab": return "\t"
  case "Escape": return "\u{1b}"
  case "Backspace": return "\u{7f}"
  default: return key.count == 1 ? key : nil
  }
}

/// The AppKit editing selectors agent key chords may invoke (`apps/shell/src/control/keys.ts`),
/// allowlisted so a command string can never dispatch arbitrary Objective-C selectors on `WKWebView`.
private let editingCommands: [String: Selector] = [
  "selectAll": #selector(NSText.selectAll(_:)),
  "copy": #selector(NSText.copy(_:)),
  "cut": #selector(NSText.cut(_:)),
  "paste": #selector(NSText.paste(_:)),
  "pasteAsPlainText": #selector(NSTextView.pasteAsPlainText(_:)),
  "delete": #selector(NSText.delete(_:)),
  "undo": Selector(("undo:")),
  "redo": Selector(("redo:")),
]

/// A key pressed or let go, with the editing commands macOS gives its chord (`selectAll`, `paste`).
private func key(_ view: WKWebView, _ cmd: Object, _ serial: Int) {
  let kind = cmd["type"] as? String ?? ""
  let name = cmd["key"] as? String ?? ""
  let flags = modifiers(cmd["modifiers"] as? Int ?? 0)
  let typed = cmd["text"] as? String
  let plain = characters(name) ?? ""
  guard
    let event = NSEvent.keyEvent(
      with: kind == "keyUp" ? .keyUp : .keyDown, location: .zero, modifierFlags: flags,
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: view.window?.windowNumber ?? 0,
      context: nil, characters: typed ?? plain, charactersIgnoringModifiers: plain.lowercased(),
      isARepeat: false, keyCode: keyCodes[cmd["code"] as? String ?? ""] ?? 0)
  else { return engineLine.reply(serial, nil, AgentFailure("Could not make a key event")) }
  if kind == "keyUp" {
    view.keyUp(with: event)
  } else {
    view.keyDown(with: event)
    for command in cmd["commands"] as? [String] ?? [] {
      if let selector = editingCommands[command], view.responds(to: selector) {
        view.perform(selector, with: nil)
      }
    }
  }
  engineLine.reply(serial)
}

// MARK: Pictures

/// Where the page is scrolled to and how much of it shows, in CSS pixels.
private struct Scrolled {
  let x: CGFloat
  let y: CGFloat
  let width: CGFloat
  let height: CGFloat
}
private func scrolled(_ view: WKWebView, _ done: @escaping (Scrolled?) -> Void) {
  view.evaluateJavaScript("[scrollX, scrollY, innerWidth, innerHeight]", in: nil, in: agentWorld) { result in
    guard case .success(let value) = result, let numbers = value as? [NSNumber], numbers.count == 4 else {
      return done(nil)
    }
    let n = numbers.map { CGFloat($0.doubleValue) }
    done(Scrolled(x: n[0], y: n[1], width: n[2], height: n[3]))
  }
}

/// Waits, as long as a second, for the page to have the view's size: WebKit tells its process of a new
/// size on its way, and a picture taken before that would be of the old one. The page says so itself with
/// its `resize` event, so this waits for that event rather than asking again and again; the second is
/// only the deadline for a page that never fires it.
private let resizedScript = """
  const fits = () => Math.abs(innerWidth - width) < slack && Math.abs(innerHeight - height) < slack
  if (fits()) return
  await new Promise(done => {
    const check = () => { if (fits()) finish() }
    const finish = () => { removeEventListener("resize", check); clearTimeout(late); done() }
    const late = setTimeout(finish, 1000)
    addEventListener("resize", check)
  })
  """
private func resized(_ view: WKWebView, _ size: NSSize, _ done: @escaping () -> Void) {
  let zoom = max(0.01, view.pageZoom * view.magnification)
  let arguments: [String: Any] = ["width": size.width / zoom, "height": size.height / zoom, "slack": 2 / zoom]
  view.callAsyncJavaScript(resizedScript, arguments: arguments, in: nil, in: agentWorld) { _ in done() }
}

/// A picture of the page: what shows of it, or `clip` (where on the page, in CSS pixels), at `scale` of
/// the page's own pixels, as PNG or JPEG. WebKit paints only what is in the view, so a clip beyond it
/// makes the view large enough for a moment, as Chromium's `captureBeyondViewport` does: the page lays
/// out at that size, is pictured and goes back, scrolled where it was.
private func shot(_ id: Int, _ view: WKWebView, _ cmd: Object, _ serial: Int) {
  let format = cmd["format"] as? String ?? "png"
  let quality = (cmd["quality"] as? NSNumber)?.doubleValue ?? 80
  let type: UTType
  switch format {
  case "png": type = .png
  case "jpeg": type = .jpeg
  default:
    return engineLine.reply(serial, nil, AgentFailure("WebKit cannot write \(format) pictures: ask for png or jpeg"))
  }
  let zoom = view.pageZoom * view.magnification
  let backing =
    agentPages[id]?.scale ?? view.window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
  let ratio = backing * zoom * max(0.01, (cmd["scale"] as? NSNumber).map { CGFloat($0.doubleValue) } ?? 1)
  let clip = (cmd["clip"] as? Object).map {
    NSRect(x: $0.number("x"), y: $0.number("y"), width: max(1, $0.number("width")), height: max(1, $0.number("height")))
  }
  scrolled(view) { before in
    guard let before else { return engineLine.reply(serial, nil, AgentFailure("The page did not say where it is scrolled")) }
    let shown = NSRect(x: before.x, y: before.y, width: before.width, height: before.height)
    guard let clip, !shown.contains(clip) else {
      let area = clip ?? shown
      return snapshot(view, area, before, ratio, backing, type, quality, serial) {}
    }
    // Large enough for the page from its top left to the clip's far corner.
    let frame = view.frame
    let size = NSSize(
      width: max(frame.width, ceil(clip.maxX * zoom)), height: max(frame.height, ceil(clip.maxY * zoom)))
    view.setFrameSize(size)
    resized(view, size) {
      scrolled(view) { now in
        snapshot(view, clip, now ?? before, ratio, backing, type, quality, serial) {
          if view.frame.size == size { view.setFrameSize(frame.size) }
          view.evaluateJavaScript("scrollTo(\(before.x), \(before.y))", in: nil, in: agentWorld) { _ in }
        }
      }
    }
  }
}

/// Pictures `area` of the page, scrolled as `at` says, and calls `after` once WebKit has painted it.
private func snapshot(
  _ view: WKWebView, _ area: NSRect, _ at: Scrolled, _ ratio: CGFloat, _ deviceScale: CGFloat, _ type: UTType,
  _ quality: Double, _ serial: Int, _ after: @escaping () -> Void
) {
  let zoom = view.pageZoom * view.magnification
  let settings = WKSnapshotConfiguration()
  settings.rect = NSRect(
    x: (area.minX - at.x) * zoom, y: (area.minY - at.y) * zoom, width: area.width * zoom,
    height: area.height * zoom)
  // A page out of sight draws no frames to wait for: it is painted as it is.
  settings.afterScreenUpdates = view.window != nil && !view.isHiddenOrHasHiddenAncestor
  let width = max(1, Int((area.width * ratio).rounded()))
  let height = max(1, Int((area.height * ratio).rounded()))
  // WebKit draws at the page's pixel ratio: the width asked for is in points at that ratio.
  settings.snapshotWidth = NSNumber(value: Double(CGFloat(width) / deviceScale))
  view.takeSnapshot(with: settings) { image, error in
    after()
    guard let pixels = image?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
      return engineLine.reply(serial, nil, error ?? AgentFailure("WebKit drew no picture"))
    }
    DispatchQueue.global(qos: .userInitiated).async {
      let data = encoded(pixels, width, height, type, quality)
      DispatchQueue.main.async {
        if let data { engineLine.reply(serial, data) } else { engineLine.reply(serial, nil, AgentFailure("Could not encode the picture")) }
      }
    }
  }
}

/// The picture at exactly `width` × `height` pixels, in base64.
private func encoded(_ image: CGImage, _ width: Int, _ height: Int, _ type: UTType, _ quality: Double)
  -> String?
{
  var picture = image
  if image.width != width || image.height != height {
    guard
      let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let drawn = context.makeImage() else { return nil }
    picture = drawn
  }
  let bytes = NSMutableData()
  guard let destination = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil)
  else { return nil }
  let options: [CFString: Any] =
    type == .jpeg ? [kCGImageDestinationLossyCompressionQuality: min(1, max(0, quality / 100))] : [:]
  CGImageDestinationAddImage(destination, picture, options as CFDictionary)
  guard CGImageDestinationFinalize(destination) else { return nil }
  return bytes.base64EncodedString()
}

// MARK: Devices

/// What makes a page in a phone look like one in WebKit, which has no touch emulation: the page is told
/// it has touch, and a coarse pointer that cannot hover.
private let touchScript = """
  (() => {
    Object.defineProperty(navigator, "maxTouchPoints", { get: () => 5 })
    window.ontouchstart = null
    const media = window.matchMedia.bind(window)
    const coarse = { "(pointer: coarse)": true, "(any-pointer: coarse)": true, "(pointer: fine)": false,
      "(any-pointer: fine)": false, "(hover: none)": true, "(hover: hover)": false, "(any-hover: hover)": false }
    window.matchMedia = (query) => {
      const result = media(query)
      const key = String(query).trim().toLowerCase()
      if (!(key in coarse)) return result
      return Object.assign(Object.create(Object.getPrototypeOf(result)), {
        matches: coarse[key], media: result.media, onchange: null,
        addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
        dispatchEvent: () => false })
    }
  })()
  """

private let hiddenScrollbars = """
  (() => {
    const style = document.createElement("style")
    style.textContent = "::-webkit-scrollbar { display: none !important }"
    ;(document.head ?? document.documentElement).append(style)
  })()
  """

/// A page out of sight at a device's size: in a window of its own far off the screen, which WebKit
/// draws as though it were shown, so pictures of it are of a page that has drawn.
private func offscreen(_ id: Int, _ tab: Tab, _ cmd: Object) {
  let page = agentPage(id)
  let size = NSSize(width: max(1, cmd.number("width")), height: max(1, cmd.number("height")))
  let window =
    page.window
    ?? NSWindow(
      contentRect: NSRect(origin: NSPoint(x: -40000, y: -40000), size: size), styleMask: .borderless,
      backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.ignoresMouseEvents = true
  window.collectionBehavior = [.transient, .ignoresCycle, .stationary]
  window.setContentSize(size)
  window.setFrameOrigin(NSPoint(x: -40000, y: -40000))
  tab.view.frame = NSRect(origin: .zero, size: size)
  window.contentView = tab.view
  page.window = window
  if #available(macOS 14.0, *) {
    tab.view.configuration.preferences.inactiveSchedulingPolicy = .none
  }
  WebKitPrivate.setBool(tab.view, "_setWindowOcclusionDetectionEnabled:", false)
  window.orderBack(nil)
}

/// A device's size, pixel ratio and user agent, its touch and its scrollbars, for an offscreen page;
/// and a clear background, for a picture with no page colour under it.
private func emulate(_ id: Int, _ tab: Tab, _ cmd: Object) {
  let page = agentPage(id)
  let view = tab.view
  if cmd["width"] != nil, cmd["height"] != nil {
    guard let window = page.window else { return }
    let size = NSSize(width: max(1, cmd.number("width")), height: max(1, cmd.number("height")))
    window.setContentSize(size)
    view.frame = NSRect(origin: .zero, size: size)
  }
  if let scale = cmd["scale"] as? NSNumber, scale.doubleValue > 0 {
    page.scale = CGFloat(scale.doubleValue)
    WebKitPrivate.setCGFloat(view, "_setOverrideDeviceScaleFactor:", CGFloat(scale.doubleValue))
  }
  if let agent = cmd["userAgent"] as? String { view.customUserAgent = agent.isEmpty ? nil : agent }
  if cmd["touch"] as? Bool == true {
    tab.addScript(
      WKUserScript(source: touchScript, injectionTime: .atDocumentStart, forMainFrameOnly: false))
  }
  if cmd["scrollbars"] as? Bool == false {
    tab.addScript(
      WKUserScript(source: hiddenScrollbars, injectionTime: .atDocumentEnd, forMainFrameOnly: false))
  }
  if cmd["transparent"] as? Bool == true { setDrawsBackground(view, false) }
}

// MARK: Scripts

/// A script's page (`run_code`): `bark.<request>` calls come here and go to the shell (`Call`), and what
/// it logs too (`Console`). Its page loads nothing from anywhere.
final class AgentCalls: NSObject, WKScriptMessageHandlerWithReply, WKScriptMessageHandler {
  let id: Int
  init(_ id: Int) { self.id = id }
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping (Any?, String?) -> Void
  ) {
    guard let body = message.body as? Object, let tag = body["tag"] as? String,
      let payload = body["payload"] as? String, let page = agentPages[id]
    else { return replyHandler(nil, "Invalid call") }
    page.callSerial += 1
    page.calls[page.callSerial] = replyHandler
    engineLine.emit("Call", id, ["serial": page.callSerial, "tag": tag, "payload": payload])
  }
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? Object else { return }
    engineLine.emit("Console", id, ["level": body["level"] as? String ?? "info", "message": body["message"] as? String ?? ""])
  }
}

private let scriptBridge = """
  (() => {
    const handlers = window.webkit.messageHandlers
    // Pictures go both ways as base64 in { $bytes }, since what is sent is JSON.
    const encode = (value) => JSON.stringify(value ?? {}, (key, each) => {
      if (!(each instanceof Uint8Array)) return each
      let text = ""
      for (let at = 0; at < each.length; at += 32768)
        text += String.fromCharCode.apply(null, each.subarray(at, at + 32768))
      return { $bytes: btoa(text) }
    })
    const decode = (text) => JSON.parse(text, (key, each) =>
      each && typeof each === "object" && typeof each.$bytes === "string"
        ? Uint8Array.from(atob(each.$bytes), (char) => char.charCodeAt(0)) : each)
    Object.defineProperty(window, "__bark", { value: Object.freeze({
      call: (tag, payload) =>
        handlers.barkCall.postMessage({ tag, payload: encode(payload) }).then(decode) }) })
    for (const level of ["log", "info", "warn", "error", "debug"]) {
      console[level] = (...parts) => handlers.barkConsole.postMessage({
        level: level === "log" ? "info" : level === "warn" ? "warning" : level,
        message: parts.map((part) => {
          if (typeof part === "string") return part
          try { return JSON.stringify(part) } catch { return String(part) }
        }).join(" ") })
    }
  })()
  """

private func scriptHost(_ id: Int, _ tab: Tab, _ serial: Int) {
  let page = agentPage(id)
  let handler = AgentCalls(id)
  page.handler = handler
  let scripts = tab.view.configuration.userContentController
  scripts.addScriptMessageHandler(handler, contentWorld: .page, name: "barkCall")
  scripts.add(handler, contentWorld: .page, name: "barkConsole")
  tab.addScript(
    WKUserScript(source: scriptBridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
  // Nothing loads: the script reaches Bark through `bark` and nowhere else.
  WKContentRuleListStore.default().compileContentRuleList(
    forIdentifier: "bark-script-host",
    encodedContentRuleList: #"[{"trigger":{"url-filter":".*"},"action":{"type":"block"}}]"#
  ) { list, error in
    guard let list else { return engineLine.reply(serial, nil, error ?? AgentFailure("No content rules")) }
    scripts.add(list)
    engineLine.reply(serial)
  }
}

// MARK: Requests

/// One of agent control's requests of a page (`agent` in `apply`), answered with `serial`.
func agentRequest(_ id: Int, _ cmd: Object, _ serial: Int) {
  guard let tab = pages[id] else { return engineLine.reply(serial, nil, AgentFailure("No such page")) }
  let view = tab.view
  let page = agentPage(id)
  switch cmd["action"] as? String ?? "" {
  case "watch":
    page.watching = cmd["value"] as? Bool ?? false
    if !page.watching, let dialog = page.dialog {
      page.dialog = nil
      dialog(false, nil)
      engineLine.emit("DialogClosed", id)
    }
    engineLine.reply(serial)
  case "run": run(view, cmd, serial)
  case "mouse": mouse(id, view, cmd, serial)
  case "key": key(view, cmd, serial)
  case "text":
    // As an input method gives it: the page hears `beforeinput` and `input`, as from a person.
    let text = cmd["text"] as? String ?? ""
    if let client = view as Any as? NSTextInputClient {
      client.insertText(text, replacementRange: NSRange(location: NSNotFound, length: 0))
    } else {
      view.insertText(text)
    }
    engineLine.reply(serial)
  case "shot": shot(id, view, cmd, serial)
  case "dialog":
    guard let dialog = page.dialog else { return engineLine.reply(serial, nil, AgentFailure("No dialog is open")) }
    page.dialog = nil
    dialog(cmd["accept"] as? Bool ?? false, cmd["text"] as? String)
    engineLine.emit("DialogClosed", id)
    engineLine.reply(serial)
  case "files":
    let urls = (cmd["files"] as? [String] ?? []).map { URL(fileURLWithPath: $0) }
    page.files?.taken(AgentFailure("Other files were staged"))
    page.files = (urls, { error in engineLine.reply(serial, nil, error) })
    // A page that never asks: the files are taken back. There is no event for "will not ask", so the
    // five seconds are a deadline, not a poll: the page's own file panel request takes them sooner.
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
      guard let staged = agentPages[id]?.files, staged.urls == urls else { return }
      agentPages[id]?.files = nil
      staged.taken(AgentFailure("The page did not ask for files"))
    }
  case "offscreen":
    offscreen(id, tab, cmd)
    engineLine.reply(serial)
  case "emulate":
    emulate(id, tab, cmd)
    engineLine.reply(serial)
  case "scriptHost": scriptHost(id, tab, serial)
  case "answer":
    let call = cmd["call"] as? Int ?? 0
    // A call Bark could not answer rejects in the script, with why.
    let error = cmd["error"] as? String
    page.calls.removeValue(forKey: call)?(error == nil ? cmd["value"] as? String : nil, error)
    engineLine.reply(serial)
  default: engineLine.reply(serial, nil, AgentFailure("No agent request \(cmd["action"] ?? "")"))
  }
}
