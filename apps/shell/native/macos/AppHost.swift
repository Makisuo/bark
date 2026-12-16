import AppKit
import BarkHost

// One application per native process. The entry point supplies both implementations.
private var renderer: (any RendererHost)!
private var pageHost: (any PageHost)!
private var content: NSView { renderer.container }

// Leaving is the browser's to decide: it may have downloads to ask about, "Quit Bark?" to ask
// first, and state to save. Rune's window and app delegates are winit's, which close and quit at
// once, and they stay the delegates: winit looks its own up. So the two methods that decide are
// replaced on their classes, and give way to the originals once the browser has agreed.
private enum Leaving {
  /// The browser closed the main window (`close`): its delegate lets that close through.
  private static var closing = false
  /// AppKit holds a quit of the system's until the browser answers (`terminate`).
  private static var held = false
  private static var holds = 0
  private static var agreed = false
  /// Rune's own answer to a quit, which notes that the app is quitting.
  private static var note: (() -> Void)?

  static func install(_ window: NSWindow, _ id: Int) {
    let close = #selector(NSWindowDelegate.windowShouldClose(_:))
    if let delegate = window.delegate,
      let method = class_getInstanceMethod(object_getClass(delegate), close)
    {
      typealias Decide = @convention(c) (AnyObject, Selector, AnyObject?) -> ObjCBool
      let original = unsafeBitCast(method_getImplementation(method), to: Decide.self)
      let decide: @convention(block) (AnyObject, AnyObject?) -> ObjCBool = { delegate, sender in
        if closing || sender !== window { return original(delegate, close, sender) }
        emit("Close", id)
        return false
      }
      method_setImplementation(method, imp_implementationWithBlock(decide))
    } else {
      FileHandle.standardError.write(Data("The window closes without asking the browser\n".utf8))
    }
    let terminate = #selector(NSApplicationDelegate.applicationShouldTerminate(_:))
    guard let delegate = NSApp.delegate, let type = object_getClass(delegate) else { return }
    typealias Reply = @convention(c) (AnyObject, Selector, NSApplication) -> UInt
    let method = class_getInstanceMethod(type, terminate)
    let original = method.map { unsafeBitCast(method_getImplementation($0), to: Reply.self) }
    note = { _ = original?(delegate, terminate, NSApp) }
    let reply: @convention(block) (AnyObject, NSApplication) -> UInt = { delegate, app in
      if agreed {
        return original?(delegate, terminate, app)
          ?? NSApplication.TerminateReply.terminateNow.rawValue
      }
      // The menu's Quit and ⌘Q come as the app's own event, and may be asked about first. The
      // Dock's, a logout's and a shutdown's come as an Apple event, and wait for the answer:
      // cancelling one of those would cancel the logout.
      if NSAppleEventManager.shared().currentAppleEvent == nil {
        FileHandle.standardOutput.write(Data("quit asked\n".utf8))
        return NSApplication.TerminateReply.terminateCancel.rawValue
      }
      FileHandle.standardOutput.write(Data("quit\n".utf8))
      held = true
      holds += 1
      let hold = holds
      // A browser that never answers must not keep the Mac from shutting down. AppKit waits in
      // its modal run loop mode, where a timer in the common modes still fires.
      let deadline = Timer(timeInterval: 5, repeats: false) { _ in
        if held && holds == hold { answer(true) }
      }
      RunLoop.main.add(deadline, forMode: .common)
      return NSApplication.TerminateReply.terminateLater.rawValue
    }
    let replace = imp_implementationWithBlock(reply)
    if let method {
      method_setImplementation(method, replace)
    } else if class_addMethod(type, terminate, replace, "Q@:@") {
      // AppKit notes which optional methods its delegate answers when it is set.
      NSApp.delegate = delegate
    }
  }

  static func close(_ window: NSWindow) {
    closing = true
    window.performClose(nil)
  }

  /// The browser's answer to a quit: it goes ahead, or a question the browser is asking stops it.
  static func answer(_ go: Bool) {
    if go { agreed = true }
    guard held else { return }
    held = false
    if go { note?() }
    NSApp.reply(toApplicationShouldTerminate: go)
  }
}

// A window resize reaches Node, which lays the views out and sends their bounds: one round trip,
// through which a view kept its old frame beside a strip of bare window. Meanwhile AppKit moves
// each with the window the way its place says Node will: a view that spans an axis keeps its
// margins there, one by an edge stays by it, and one clear of both floats between them. Node's
// bounds follow, and are the truth.
func followWindow(_ view: NSView) {
  guard let room = view.superview?.bounds.size else { return }
  let frame = view.frame
  func axis(
    _ lead: CGFloat, _ size: CGFloat, _ trail: CGFloat, _ before: NSView.AutoresizingMask,
    _ along: NSView.AutoresizingMask, _ after: NSView.AutoresizingMask
  ) -> NSView.AutoresizingMask {
    if lead <= size && trail <= size { return along }
    if lead <= size { return after }
    return trail <= size ? before : [before, after]
  }
  view.autoresizingMask = axis(
    frame.minX, frame.width, room.width - frame.maxX, .minXMargin, .width, .maxXMargin
  ).union(
    axis(frame.minY, frame.height, room.height - frame.maxY, .minYMargin, .height, .maxYMargin))
}

// Settings ▸ Appearance ▸ Window opacity. Rune's window is clear (`main.rs`) and draws its theme
// only as strongly as the setting says, so under that the sidebar's material blurs the desktop, as
// AppKit's own sidebars do. It sits in Rune's view under its Metal layer and every page: a layer of
// a lower zPosition composites below its siblings whatever order AppKit sorts them in.
private enum Vibrancy {
  // Seen, never pressed: a press falls through to Rune's view, which owns the sidebar.
  private final class Blur: NSVisualEffectView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func isAccessibilityElement() -> Bool { false }
  }
  private static var view: NSVisualEffectView?

  static func show(_ on: Bool, in parent: NSView) {
    if !on {
      view?.removeFromSuperview()
      view = nil
      return
    }
    guard view == nil else { return }
    let blur = Blur(frame: parent.bounds)
    blur.appearance = themeAppearance
    blur.material = .sidebar
    blur.blendingMode = .behindWindow
    blur.state = .followsWindowActiveState
    blur.autoresizingMask = [.width, .height]
    blur.wantsLayer = true
    parent.addSubview(blur, positioned: .below, relativeTo: nil)
    blur.layer?.zPosition = -1
    view = blur
  }

  static func follow() { view?.appearance = themeAppearance }
}

// winit centres a new window on the screen its first frame falls on, the primary display, which
// need not be the one in use: Bark opened from the Dock on a second display came up on the other,
// out of sight. It opens on the screen the pointer is on instead, and inside what that screen
// leaves free of the menu bar and the Dock.
private func placeOnActiveScreen(_ window: NSWindow) {
  let pointer = NSEvent.mouseLocation
  guard
    let screen = NSScreen.screens.first(where: { NSMouseInRect(pointer, $0.frame, false) })
      ?? NSScreen.main
  else { return }
  let room = screen.visibleFrame
  if window.screen == screen && room.contains(window.frame) { return }
  var frame = window.frame
  frame.size.width = min(frame.width, room.width)
  frame.size.height = min(frame.height, room.height)
  frame.origin = NSPoint(x: room.midX - frame.width / 2, y: room.midY - frame.height / 2)
  window.setFrame(frame, display: false)
}

private var mainId: Int?
private var shortcuts = [Int: Set<String>]()

// Match the glyphs published by the Effect action registry. Asking for the
// unshifted key also handles shifted digits and punctuation on other layouts.
private func shortcut(_ event: NSEvent, window id: Int) -> Bool {
  let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
  guard flags.contains(.command) || flags.contains(.control) else { return false }
  let special: [UInt16: String] = [48: "⇥", 51: "⌫", 123: "←", 124: "→"]
  let unshifted =
    flags.contains(.shift)
    ? event.characters(byApplyingModifiers: []) : event.charactersIgnoringModifiers
  guard var key = special[event.keyCode] ?? unshifted?.uppercased()
  else { return false }
  var prefix = ""
  if flags.contains(.control) { prefix += "⌃" }
  if flags.contains(.option) { prefix += "⌥" }
  if flags.contains(.shift) { prefix += "⇧" }
  if flags.contains(.command) { prefix += "⌘" }
  if (prefix == "⌘" || prefix == "⇧⌘") && (key == "=" || key == "+") {
    prefix = "⌘"
    key = "+"
  }
  let binding = prefix + key
  guard shortcuts[id]?.contains(binding) == true else { return false }
  emit("Shortcut", id, ["key": binding])
  return true
}

public func startHost(ui: any RendererHost, pages: any PageHost) {
  renderer = ui
  pageHost = pages
  // Another app became the active one, or Bark was hidden: a video playing on screen floats on.
  _ = NotificationCenter.default.addObserver(
    forName: NSApplication.didResignActiveNotification, object: nil, queue: .main
  ) { _ in emit("Resigned", 0) }
  NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
    // A smoke run's marker (`testKeysHandled`), met once AppKit has handed on every key queued before it.
    if smokeRun, event.keyCode == keysHandledCode {
      if !keysHandledAsked.isEmpty { reply(keysHandledAsked.removeFirst(), true) }
      return nil
    }
    guard
      let id = event.window === content.window
        ? mainId : secondaryId(event.window)
    else { return event }
    return shortcut(event, window: id) ? nil : event
  }
}

/// The key a smoke run queues behind the keys it typed (`testKeysHandled`): no key of a keyboard. AppKit
/// hands queued events on in order, so each one met answers the oldest question still waiting.
private let keysHandledCode: UInt16 = 0xFFFF
private var keysHandledAsked = [Int]()

// Do not hand page or session commands to the renderer.
private let rendererCommands: Set<String> = [
  "surface", "sidebarClock", "floatingSidebar", "toast", "focusShell", "axRead", "axAct", "testHover",
]
private let profileCommands =
  ProcessInfo.processInfo.environment["BARK_TRIAL_SMOKE"] == "1"
  && ProcessInfo.processInfo.environment["BARK_RUNE_MOTION_RUNS"] != nil

private func stack(_ id: Int, _ cmd: Object) {
  let ids = cmd["pages"] as? [Int] ?? []
  if pageHost.deferStack(id, pages: ids, resume: { stack(id, cmd) }) { return }
  let parent = id == mainId ? content : secondaryWindow(id)?.contentView
  let order: [NSView] = ids.compactMap { key in
    if let surface = renderer.surface(key) { return surface }
    return pageHost.view(key)
  }
  // Restacking an unchanged page tree detaches live Metal layers and
  // page views from their window, interrupting the display link.
  if let parent, !parent.subviews.elementsEqual(order, by: { $0 === $1 }) {
    parent.subviews = order
    renderer.stackChanged(parent.window)
  }
}

/// Whether `page` is drawn in its window, for a smoke run (`testDrawn`): it is in one and shown, and so
/// is some view inside it, at the end of a line of shown views, that the engine draws in. An engine may
/// hide its own view inside a page that shows: Chromium hid a tab's that was made in the background, and
/// the window showed whatever page was behind it.
private func drawn(_ page: NSView?) -> Bool {
  guard let page, page.window != nil, !page.isHiddenOrHasHiddenAncestor else { return false }
  func shows(_ view: NSView) -> Bool {
    !view.isHidden && !view.bounds.isEmpty
      && (view.subviews.isEmpty || view.subviews.contains(where: shows))
  }
  return shows(page)
}

@_cdecl("bark_command")
public func command(_ json: UnsafePointer<CChar>) {
  guard
    let cmd = try? JSONSerialization.jsonObject(with: Data(bytes: json, count: strlen(json)))
      as? Object,
    let op = cmd["op"] as? String, let id = cmd["id"] as? Int,
    let window = content.window
  else { return }
  // A command that names an engine is that engine's pages', whatever its op or its id: nothing of the
  // desktop's or the renderer's is decided for it first (`EnginePages`).
  if cmd["engine"] != nil {
    pageHost.receive(cmd)
    if op == "bounds", let page = pageHost.view(id) {
      followWindow(page)
      renderer.layoutChanged()
    }
    return
  }
  let start = profileCommands ? CACurrentMediaTime() : 0
  defer {
    let ms = profileCommands ? (CACurrentMediaTime() - start) * 1000 : 0
    if ms > 5 {
      FileHandle.standardError.write(Data("AppKit \(op) \(id) \(ms) ms\n".utf8))
    }
  }
  func testModifiers(_ symbols: String) -> NSEvent.ModifierFlags {
    var flags: NSEvent.ModifierFlags = []
    if symbols.contains("⌘") { flags.insert(.command) }
    if symbols.contains("⌥") { flags.insert(.option) }
    if symbols.contains("⌃") { flags.insert(.control) }
    if symbols.contains("⇧") { flags.insert(.shift) }
    return flags
  }
  if op == "testShortcut" && ProcessInfo.processInfo.environment["BARK_TRIAL_SMOKE"] == "1",
    let key = cmd["key"] as? String, let code = cmd["code"] as? UInt16,
    let event = NSEvent.keyEvent(
      with: .keyDown, location: .zero,
      modifierFlags: testModifiers(cmd["modifiers"] as? String ?? ""),
      timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: window.windowNumber, context: nil, characters: key,
      charactersIgnoringModifiers: key,
      isARepeat: false, keyCode: code)
  {
    _ = shortcut(event, window: id)
    return
  }
  // A smoke run's key, typed as a person's is: queued with AppKit, so the keyboard monitor, the menu's
  // key equivalents and the views' own `performKeyEquivalent:` and `keyDown:` each meet it in turn, and
  // it goes to whatever has the keyboard. `testShortcut` hands a key to Bark's shortcuts alone.
  if op == "testKey" && smokeRun, let key = cmd["key"] as? String,
    let code = cmd["code"] as? UInt16
  {
    let flags = testModifiers(cmd["modifiers"] as? String ?? "")
    for type: NSEvent.EventType in [.keyDown, .keyUp] {
      if let event = NSEvent.keyEvent(
        with: type, location: .zero, modifierFlags: flags,
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, characters: key,
        charactersIgnoringModifiers: cmd["unmodified"] as? String ?? key, isARepeat: false,
        keyCode: code)
      {
        NSApp.postEvent(event, atStart: false)
      }
    }
    return
  }
  // Answered once AppKit has handed on every key `testKey` queued before it, and Bark's shortcuts have
  // said what they did: an event of Bark's own goes in the queue behind them, and the answer when it is
  // met is behind what they said.
  if op == "testKeysHandled" && smokeRun {
    if let marker = NSEvent.keyEvent(
      with: .keyDown, location: .zero, modifierFlags: [],
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
      context: nil, characters: "", charactersIgnoringModifiers: "", isARepeat: false,
      keyCode: keysHandledCode)
    {
      keysHandledAsked.append(cmd["serial"] as? Int ?? 0)
      NSApp.postEvent(marker, atStart: false)
    }
    return
  }
  if op == "testDrawn" && smokeRun {
    reply(cmd["serial"] as? Int ?? 0, drawn(pageHost.view(cmd["page"] as? Int ?? 0)))
    return
  }
  // A smoke run's link from another app: the get-URL Apple event macOS sends while Bark is the default
  // browser, sent to this process, so whatever handles it here is the handler a person's link meets.
  if op == "testOpenUrl" && smokeRun, let link = cmd["url"] as? String {
    let event = NSAppleEventDescriptor(
      eventClass: AEEventClass(kInternetEventClass), eventID: AEEventID(kAEGetURL),
      targetDescriptor: NSAppleEventDescriptor(
        processIdentifier: ProcessInfo.processInfo.processIdentifier),
      returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
    event.setParam(NSAppleEventDescriptor(string: link), forKeyword: keyDirectObject)
    _ = try? event.sendEvent(options: .noReply, timeout: 5)
    return
  }
  // Whether the secondary window `id` draws the Rune surface `surface` (a Little Arc's toolbar) and, in
  // front of it, a page of an engine's.
  if op == "testWindowDrawn" && smokeRun {
    let views = secondaryWindow(id)?.contentView?.subviews ?? []
    let toolbar = renderer.surface(cmd["surface"] as? Int ?? 0)
    let page = pageHost.view(cmd["page"] as? Int ?? 0)
    var shown = false
    if drawn(toolbar), drawn(page), let under = views.firstIndex(where: { $0 === toolbar }),
      let over = views.firstIndex(where: { $0 === page })
    {
      shown = over > under
    }
    reply(cmd["serial"] as? Int ?? 0, shown)
    return
  }
  if op == "appMenu" {
    AppMenu.shared.install(cmd)
    return
  }
  if desktopService(op, cmd, window, renderer.surface(id), pageHost.processIds) { return }
  if op == "window" { shortcuts[id] = Set(cmd["shortcuts"] as? [String] ?? []) }
  if op == "close" { shortcuts.removeValue(forKey: id) }
  if op == "window" && cmd["role"] as? String == "main" {
    mainId = id
    window.contentMinSize = NSSize(width: cmd.number("minWidth"), height: cmd.number("minHeight"))
    if let shell = content.superview {
      Vibrancy.show(cmd["translucent"] as? Bool == true, in: shell)
    }
    placeOnActiveScreen(window)
    func size() {
      let origin = window.contentRect(forFrameRect: window.frame).origin
      emit(
        "Size", id,
        [
          "x": origin.x, "y": origin.y, "width": content.bounds.width,
          "height": content.bounds.height,
        ])
    }
    size()
    let center = NotificationCenter.default
    _ = center.addObserver(forName: NSWindow.didResizeNotification, object: window, queue: nil) {
      _ in
      size()
      // Its anchor moved with the window.
      renderer.layoutChanged()
    }
    Leaving.install(window, id)
    _ = center.addObserver(forName: NSWindow.didMoveNotification, object: window, queue: nil) { _ in
      size()
    }
    for (name, tag, field, value) in [
      (NSWindow.didBecomeKeyNotification, "Key", "active", true),
      (NSWindow.didResignKeyNotification, "Key", "active", false),
      (NSWindow.didEnterFullScreenNotification, "FullScreen", "value", true),
      (NSWindow.didExitFullScreenNotification, "FullScreen", "value", false),
      (NSWindow.didMiniaturizeNotification, "Minimized", "value", true),
      (NSWindow.didDeminiaturizeNotification, "Minimized", "value", false),
    ] {
      _ = center.addObserver(forName: name, object: window, queue: nil) { _ in
        if name == NSWindow.didResignKeyNotification {
          FileHandle.standardOutput.write(Data("overlay-blur\n".utf8))
        }
        emit(tag, id, [field: value])
      }
    }
    emit("Key", id, ["active": window.isKeyWindow])
    return
  }
  if op == "createUi" || op == "ui" || (op == "create" && !(cmd["profile"] is String)) {
    emit("Failed", id, ["message": "UI documents require a renderer surface"])
    return
  }
  if renderer.surface(id) != nil || rendererCommands.contains(op) {
    renderer.receive(op, id, cmd, secondaryWindow(id) ?? window)
    if op == "bounds", let view = renderer.surface(id) {
      followWindow(view)
      renderer.layoutChanged()
    }
    return
  }
  if op == "stack" { return stack(id, cmd) }
  guard id == mainId else {
    // Every page's command names its engine (above): one that names none is a window's, or nobody's.
    if windowCommand(op, id, cmd) { return }
    if op == "bounds" { renderer.layoutChanged() }
    return
  }
  switch op {
  case "show":
    // As every other window of Bark's is shown (`windowCommand`): in front of the other apps too.
    window.makeKeyAndOrderFront(nil)
    activateApp()
  case "focusWindow": window.makeKeyAndOrderFront(nil)
  case "translucent":
    if let shell = content.superview { Vibrancy.show(cmd["value"] as? Bool == true, in: shell) }
  case "scheme":
    themeAppearance = NSAppearance(named: cmd["dark"] as? Bool == true ? .darkAqua : .aqua)
    Vibrancy.follow()
  case "close": Leaving.close(window)
  case "terminate": Leaving.answer(cmd["value"] as? Bool == true)
  case "maximize": window.zoom(nil)
  case "minimize": window.miniaturize(nil)
  case "fullscreen":
    setFullScreen(window, cmd["value"] as? Bool == true)
  case "buttons":
    for button: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
      window.standardWindowButton(button)?.isHidden = cmd["value"] as? Bool == false
    }
  default: break
  }
}
