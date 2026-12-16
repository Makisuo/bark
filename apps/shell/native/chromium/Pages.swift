import AppKit
import BarkHost
import ObjectiveC

// Chromium's pages (`src/lib.rs`, the `bark-chromium` crate), one engine of those a build has. Each page is a container view
// that the desktop places, stacks and hides as it does a `WKWebView`, with Chromium's own view filling it.
// What only Chromium can do (navigating, finding, a script's value) goes to Rust, in a build that has
// Chromium. Rust and Swift meet only through the `@_cdecl` functions here.

public typealias ChromiumCommand = @convention(c) (UnsafePointer<CChar>, UnsafeMutableRawPointer?) -> Void
private var chromiumCommand: ChromiumCommand?
/// The Chromium pages, by the shell's id for each.
private var chromiumViews = [Int: ChromiumView]()
/// Each Chromium page's dialogs (`PageDialogs`), from the first it shows until the page goes.
private var chromiumDialogs = [Int: PageDialogs]()

final class ChromiumView: NSView {
  override var isFlipped: Bool { true }
  // A reader stops on the page, as on a `WKWebView`, and finds Chromium's tree of it inside.
  override func isAccessibilityElement() -> Bool { true }
  override func accessibilityRole() -> NSAccessibility.Role? { .group }
  override func didAddSubview(_ subview: NSView) {
    super.didAddSubview(subview)
    subview.frame = bounds
    subview.autoresizingMask = [.width, .height]
  }
}

/// Keeps a container made elsewhere in the module (a popup's, `Popups.swift`) under `id`, as a page's is:
/// its dialogs are sheets over its window.
func chromiumAdopt(_ id: Int, _ view: ChromiumView) {
  chromiumViews[id] = view
}

/// Lets go of the container kept under `id`, when it is still `view`.
func chromiumForget(_ id: Int, _ view: ChromiumView) {
  if chromiumViews[id] === view { chromiumViews.removeValue(forKey: id) }
}

/// Rust gives the function a Chromium command goes to, once the window is up and the build has Chromium.
@_cdecl("bark_chromium_install")
public func chromiumInstall(_ command: ChromiumCommand) {
  chromiumCommand = command
}

/// Whether `NSApplication.sendEvent` is under way, which Chromium asks the app (`CrAppProtocol`).
private var handlingSendEvent = false

/// Whether the app says what it uses `permission` for, as a WebKit page's asking does (`described`).
/// A key Chromium's page left unused (CEF's `OnKeyEvent`): Bark's shortcut for it runs now, if it has one.
@_cdecl("bark_chromium_unhandled_key")
public func chromiumUnhandledKey(_ event: UnsafeMutableRawPointer?) -> Bool {
  guard let event else { return false }
  let key = Unmanaged<NSEvent>.fromOpaque(event).takeUnretainedValue()
  return key.type == .keyDown && pageLeftKey(key)
}

@_cdecl("bark_chromium_described")
public func chromiumDescribed(_ permission: UnsafePointer<CChar>) -> Bool {
  described(String(cString: permission))
}

/// The name of the app that opens `url`, as a copy Rust frees, or none.
@_cdecl("bark_chromium_app_for")
public func chromiumAppFor(_ url: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
  guard let url = URL(string: String(cString: url)),
    let app = NSWorkspace.shared.urlForApplication(toOpen: url)
  else { return nil }
  return strdup(FileManager.default.displayName(atPath: app.path))
}

/// Opens a link in its app, once the person let it (`external`).
@_cdecl("bark_chromium_open")
public func chromiumOpen(_ url: UnsafePointer<CChar>) {
  if let url = URL(string: String(cString: url)) { NSWorkspace.shared.open(url) }
}

/// Whether `NSApp`'s class was given Chromium's methods: adding them twice would wrap `sendEvent:` twice.
private var chromiumAppReady = false

/// Gives Rune's `NSApp` what Chromium asks of the app it runs in: `CefAppProtocol`, whose methods say
/// whether an event is being sent, and a `sendEvent:` that says so. The class is winit's, so its methods
/// are added as it runs rather than by subclassing it.
@_cdecl("bark_chromium_app")
public func chromiumApp() {
  guard !chromiumAppReady, let app = NSApp, let type: AnyClass = object_getClass(app) else { return }
  chromiumAppReady = true
  let isHandling: @convention(block) (AnyObject) -> ObjCBool = { _ in ObjCBool(handlingSendEvent) }
  let setHandling: @convention(block) (AnyObject, ObjCBool) -> Void = { _, value in
    handlingSendEvent = value.boolValue
  }
  class_addMethod(
    type, sel_registerName("isHandlingSendEvent"), imp_implementationWithBlock(isHandling), "B@:")
  class_addMethod(
    type, sel_registerName("setHandlingSendEvent:"), imp_implementationWithBlock(setHandling),
    "v@:B")
  for name in ["CrAppProtocol", "CrAppControlProtocol", "CefAppProtocol"] {
    let found =
      objc_getProtocol(name)
      ?? {
        guard let made = objc_allocateProtocol(name) else { return nil }
        objc_registerProtocol(made)
        return made
      }()
    if let found { class_addProtocol(type, found) }
  }
  let send = #selector(NSApplication.sendEvent(_:))
  guard let original = class_getInstanceMethod(type, send) else { return }
  typealias Send = @convention(c) (AnyObject, Selector, NSEvent) -> Void
  let previous = unsafeBitCast(method_getImplementation(original), to: Send.self)
  let sending: @convention(block) (AnyObject, NSEvent) -> Void = { app, event in
    let was = handlingSendEvent
    handlingSendEvent = true
    previous(app, send, event)
    handlingSendEvent = was
  }
  let replacement = imp_implementationWithBlock(sending)
  // The class's own `sendEvent:` is replaced, or one is added over the one it inherits.
  if !class_addMethod(type, send, replacement, method_getTypeEncoding(original)) {
    method_setImplementation(original, replacement)
  }
}

/// Gives back the container `create` handed Rust (`passRetained`), once Chromium's browser is gone from it
/// or was never made: until then CEF may still hold the view. A page whose browser went without the shell
/// letting it go leaves the window too.
@_cdecl("bark_chromium_release")
public func chromiumRelease(_ id: Int, _ pointer: UnsafeMutableRawPointer) {
  let view = Unmanaged<ChromiumView>.fromOpaque(pointer).takeRetainedValue()
  if chromiumViews[id] === view {
    chromiumViews.removeValue(forKey: id)
    view.removeFromSuperview()
  }
}

/// A container in no window, for a browser Chromium makes to clear a profile's data when no page of it is
/// open (`with_target`), lent as a page's is (`passRetained`) and given back with `bark_chromium_release`.
@_cdecl("bark_chromium_container")
public func chromiumContainer() -> UnsafeMutableRawPointer {
  let view = ChromiumView()
  view.wantsLayer = true
  return Unmanaged.passRetained(view).toOpaque()
}

/// The answer to a page's dialog, for Rust (`dialog` in `src/lib.rs`): whether its first button was
/// pressed, and what was typed.
public typealias ChromiumDialogDone = @convention(c) (UnsafeMutableRawPointer?, Bool, UnsafePointer<CChar>) -> Void

/// Shows a Chromium page's `alert`, `confirm`, `prompt` or the question before it leaves (`kind`), as a
/// sheet over its window as WebKit's are, and gives `done` the answer once, however it ends.
@_cdecl("bark_chromium_dialog")
public func chromiumDialog(
  _ id: Int, _ kind: UnsafePointer<CChar>, _ origin: UnsafePointer<CChar>,
  _ message: UnsafePointer<CChar>, _ fill: UnsafePointer<CChar>,
  _ context: UnsafeMutableRawPointer?, _ done: ChromiumDialogDone
) {
  let kind = String(cString: kind)
  let answer = { (accepted: Bool, text: String) in text.withCString { done(context, accepted, $0) } }
  guard let view = chromiumViews[id] else { return answer(false, "") }
  let dialogs = chromiumDialogs[id] ?? PageDialogs()
  chromiumDialogs[id] = dialogs
  let address = URLComponents(string: String(cString: origin))
  let secure = address?.scheme != "http"
  let title = PageDialogs.title(
    host: address?.host ?? "", port: address?.port ?? 0, secure: secure, mainFrame: true)
  let message = String(cString: message)
  switch kind {
  case "prompt":
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
    field.stringValue = String(cString: fill)
    dialogs.ask(view, title: title, message, buttons: ["OK", "Cancel"], field: field) { accepted in
      answer(accepted, accepted ? field.stringValue : "")
    }
  case "confirm":
    dialogs.ask(view, title: title, message, buttons: ["OK", "Cancel"]) { answer($0, "") }
  case "leave":
    dialogs.ask(
      view, title: "Leave this page?", "Changes you made may not be saved.",
      buttons: ["Leave", "Stay"]
    ) { answer($0, "") }
  default:
    dialogs.ask(view, title: title, message, buttons: ["OK"]) { _ in answer(true, "") }
  }
}

/// A Chromium page's dialogs are over: it went, or Chromium dropped them (`on_reset_dialog_state`).
@_cdecl("bark_chromium_dismiss")
public func chromiumDismiss(_ id: Int) {
  chromiumDialogs.removeValue(forKey: id)?.dismiss()
}

/// Takes Chromium's view out of the container, as the close of a browser whose view is a child of the app's
/// own asks (`do_close`): the view goes, and the browser with it (`on_before_close`).
@_cdecl("bark_chromium_teardown")
public func chromiumTeardown(_ pointer: UnsafeMutableRawPointer) {
  let view = Unmanaged<ChromiumView>.fromOpaque(pointer).takeUnretainedValue()
  // In a pool of its own, so the view goes now even where no run loop turns to drain one, as when the
  // app quits (`shutdown` in `chromium.rs`).
  autoreleasepool { view.subviews.forEach { $0.removeFromSuperview() } }
}

/// Chromium's side of the native line (`EngineLine`), which the desktop gives `ChromiumPages`: what
/// Swift itself says of a Chromium page or request is said on it, tagged as everything Rust says is.
private var chromiumLine: EngineLine!

/// Handles a command for Chromium's pages (one that names `engine: "chromium"`). AppKit's part of a page (where its container is,
/// whether it shows, its corners) is done here, and everything else is Chromium's. A command for a page
/// that is gone is dropped; Rust answers a request's `serial`.
private func chromiumPage(_ cmd: Object) {
  guard let op = cmd["op"] as? String, let id = cmd["id"] as? Int else { return }
  guard let send = chromiumCommand else {
    if op == "create" {
      chromiumLine.emit("Failed", id, ["message": "This build of Bark has no Chromium"])
    } else if let serial = cmd["serial"] as? Int {
      chromiumLine.emit("Result", serial, ["value": NSNull(), "error": "This build of Bark has no Chromium"])
    }
    return
  }
  // Rust reads the command as the shell wrote it.
  guard let data = try? JSONSerialization.data(withJSONObject: cmd),
    let json = String(data: data, encoding: .utf8)
  else { return }
  let forward = { (view: UnsafeMutableRawPointer?) in json.withCString { send($0, view) } }
  if op == "create" {
    let view = ChromiumView()
    view.wantsLayer = true
    chromiumViews[id] = view
    // Rust holds the container until Chromium is done with it (`bark_chromium_release`).
    forward(Unmanaged.passRetained(view).toOpaque())
    return
  }
  let view = chromiumViews[id]
  switch op {
  // The desktop follows the window with the container (`followWindow`) once it has its frame.
  case "bounds": view?.frame = cmd.rect
  case "visible":
    view?.isHidden = cmd["value"] as? Bool != true
    // What the page waited to ask is shown once it is.
    chromiumDialogs[id]?.advance()
  case "testClick":
    if let view { testClick(view, cmd) }
  case "testMove":
    if let view { testMove(view, cmd) }
  case "radius":
    view?.layer?.cornerRadius = cmd.number("value")
    view?.layer?.masksToBounds = true
  case "focus":
    guard let view else { return }
    let focused = focusPage(view)
    forward(nil)
    // A tab just opened may have no renderer's view yet: it is looked for again once Chromium focused it.
    if !focused { DispatchQueue.main.async { _ = focusPage(view) } }
  case "dispose":
    // CEF can clear the window's first responder as it closes a background page.
    // Remember the renderer that actually had the keyboard, including when a
    // hidden window has no key window. Never take focus from a new responder.
    let focused = chromiumViews.values.first { other in
      guard other !== view, let responder = other.window?.firstResponder as? NSView else {
        return false
      }
      return responder.isDescendant(of: other)
    }
    let window = focused?.window
    let responder = window?.firstResponder as? NSView
    // The container leaves the window now, and is let go once Chromium's browser is gone from it.
    chromiumDismiss(id)
    view?.removeFromSuperview()
    chromiumViews.removeValue(forKey: id)
    forward(nil)
    if let focused, let window, let responder {
      DispatchQueue.main.async { [weak focused, weak window, weak responder] in
        guard let focused, let window, let responder, window.firstResponder === window,
          responder.window === window, responder.isDescendant(of: focused),
          !responder.isHiddenOrHasHiddenAncestor
        else { return }
        window.makeFirstResponder(responder)
      }
    }
  // Chromium draws its own page's background.
  case "background": break
  default: forward(nil)
  }
}

/// Gives the page in `view` the keyboard, as a click on it does: the view of the renderer that draws it
/// (Chromium's `RenderWidgetHostViewCocoa`), which hands each key to the page, its shortcuts with ⌘ too.
/// CEF's own views around it (`CefBrowserHostView`, `WebContentsViewCocoa`) take the keyboard but hand a
/// key to nothing, and `set_focus` leaves AppKit's first responder where it is. Whether the renderer's view
/// was found: until it is, CEF's view has the keyboard.
private func focusPage(_ view: ChromiumView) -> Bool {
  guard let window = view.window else { return false }
  func renderer(_ inside: NSView) -> NSView? {
    for child in inside.subviews {
      if NSStringFromClass(type(of: child)) == "RenderWidgetHostViewCocoa" { return child }
      if let found = renderer(child) { return found }
    }
    return nil
  }
  let found = renderer(view)
  if window.firstResponder !== found { window.makeFirstResponder(found ?? view.subviews.first ?? view) }
  keyboardKept = found?.observe(\.isHidden) { renderer, _ in
    // Chromium hides the renderer's view a moment after its tab is shown again (a tab in front
    // of it closed), and AppKit gives a hidden view's keyboard to the window, where a key
    // reaches nothing.
    guard !renderer.isHidden, let window = renderer.window, window.firstResponder === window
    else { return }
    window.makeFirstResponder(renderer)
  }
  return found != nil
}

/// The renderer's view Bark last gave the keyboard (`focusPage`), watched while Chromium hides and
/// shows it: shown again with the keyboard nobody's, it is given it back.
private var keyboardKept: NSKeyValueObservation?

/// A smoke run's press on the page, delivered by AppKit as a person's is, as on a WebKit page: what a
/// script dispatches carries no modifier keys, so only this shows where a ⌘-click opens its link, and
/// only a real press lets a page start playing. The point is from the page's top left.
///
/// The pointer moves onto the point first, as a person's does. AppKit hands a move to the tracking areas
/// under the pointer only while the app is active, which a smoke run started from a terminal may not be,
/// so the move goes to those areas' owners as AppKit would hand it (`-[NSTrackingArea mouseMoved:]`):
/// Chromium's views tell Chrome's browser of it (`ContentsMouseEvent`), which once crashed Bark.
private func testClick(_ view: ChromiumView, _ cmd: Object) {
  guard smokeRun, let window = view.window else { return }
  let location = view.convert(NSPoint(x: cmd.number("x"), y: cmd.number("y")), to: nil)
  var keys: NSEvent.ModifierFlags = []
  if cmd["command"] as? Bool == true { keys.insert(.command) }
  if cmd["shift"] as? Bool == true { keys.insert(.shift) }
  if cmd["option"] as? Bool == true { keys.insert(.option) }
  let event = { (type: NSEvent.EventType) in
    NSEvent.mouseEvent(
      with: type, location: location, modifierFlags: keys,
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
      context: nil, eventNumber: 1, clickCount: 1, pressure: 1)
  }
  if let moved = event(.mouseMoved) { moveOnto(view, location, moved) }
  // The window takes the press itself, past the app's monitor that hears a person's (`AppHost.swift`):
  // it is said as the monitor says it, of the page only where nothing covers it.
  if let root = window.contentView,
    root.hitTest(root.superview?.convert(location, from: nil) ?? location)?.isDescendant(of: view)
      == true
  {
    _ = chromiumPressed(view, keys)
  }
  for type: NSEvent.EventType in [.leftMouseDown, .leftMouseUp] {
    if let press = event(type) { window.sendEvent(press) }
  }
}

/// A smoke run's pointer moving over the page to a point from its top left, as `testClick` moves it: it
/// needs no window on screen, so a hidden smoke run makes it too.
private func testMove(_ view: ChromiumView, _ cmd: Object) {
  guard smokeRun, let window = view.window else { return }
  let location = view.convert(NSPoint(x: cmd.number("x"), y: cmd.number("y")), to: nil)
  if let event = NSEvent.mouseEvent(
    with: .mouseMoved, location: location, modifierFlags: [],
    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
    context: nil, eventNumber: 1, clickCount: 0, pressure: 0)
  {
    moveOnto(view, location, event)
  }
}

/// Hands `event`, a move to `location` in the window, to each tracking area under it in `view` and the
/// views inside it that asks for moves.
private func moveOnto(_ view: NSView, _ location: NSPoint, _ event: NSEvent) {
  let point = view.convert(location, from: nil)
  for area in view.trackingAreas
  where area.options.contains(.mouseMoved)
    && (area.options.contains(.inVisibleRect) ? view.visibleRect : area.rect).contains(point)
  {
    // Sent as AppKit sends it: an owner may be a proxy that forwards it (Chromium's
    // `CrTrackingAreaOwnerProxy`), not a responder.
    _ = (area.owner as? NSObject)?.perform(#selector(NSResponder.mouseMoved(with:)), with: event)
  }
  for child in view.subviews where !child.isHidden { moveOnto(child, location, event) }
}

/// Chromium's pages, as the desktop stacks them: each page's container, which is what a reader stops at.
/// Chromium's helper processes are its own, and Memory Saver weighs its pages at the default.
public struct ChromiumPages: PageHost {
  public init(line: EngineLine) { chromiumLine = line }
  public func processIds() -> Set<Int> { [] }
  public func view(_ id: Int) -> NSView? { chromiumViews[id] }
  public func isPage(_ view: NSView) -> Bool { view is ChromiumView }
  public func receive(_ command: Object) { chromiumPage(command) }
  public func deferStack(_ window: Int, pages: [Int], resume: @escaping () -> Void) -> Bool { false }
  public func pressed(_ view: NSView, _ keys: NSEvent.ModifierFlags) -> Bool {
    chromiumPressed(view, keys)
  }
}

/// Says that a person pressed on the Chromium page that `view` is, or is inside (`Pressed`).
private func chromiumPressed(_ view: NSView, _ keys: NSEvent.ModifierFlags) -> Bool {
  guard let id = pageId(view, { view in chromiumViews.first { $0.value === view }?.key }) else {
    return false
  }
  chromiumLine.emit("Pressed", id, pressKeys(keys))
  return true
}

/// Gives Rust WebKit's script for where a page's icon may be (`iconCandidates`), as a copy Rust frees.
@_cdecl("bark_chromium_icon_script")
public func chromiumIconScript() -> UnsafeMutablePointer<CChar>? {
  strdup(iconCandidates)
}

/// Fetches the first of the addresses a Chromium page gave (a JSON array) that is a picture, as WebKit's
/// pages' icons are (`fetchIcon`), and hands `done` the picture, or an empty string for none.
@_cdecl("bark_chromium_icon")
public func chromiumIcon(
  _ candidates: UnsafePointer<CChar>,
  _ context: UnsafeMutableRawPointer?,
  _ done: @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<CChar>) -> Void
) {
  let text = Data(String(cString: candidates).utf8)
  let found = (try? JSONSerialization.jsonObject(with: text)) as? [String] ?? []
  fetchIcon(found.filter { $0.utf8.count <= 65536 }.prefix(5).map { $0 }) { picture in
    (picture ?? "").withCString { done(context, $0) }
  }
}
