import AppKit
import PDFKit
import BarkHost

// One application per native process. The entry point supplies both implementations (`startHost`), and
// everything the desktop keeps for them lives in its `DesktopHost`.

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
        writeLine("quit asked")
        return NSApplication.TerminateReply.terminateCancel.rawValue
      }
      writeLine("quit")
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
  // The window an update's new Bark opens stays where the old one was (`Handoff`).
  if Handoff.isCovering { return }
  let room = screen.visibleFrame
  if window.screen == screen && room.contains(window.frame) { return }
  var frame = window.frame
  frame.size.width = min(frame.width, room.width)
  frame.size.height = min(frame.height, room.height)
  frame.origin = NSPoint(x: room.midX - frame.width / 2, y: room.midY - frame.height / 2)
  window.setFrame(frame, display: false)
}

/// A window's shortcuts as the shell sent them (`window`, `shortcuts`): every key it binds, and of those
/// the ones that are the page's first (Prefer Websites) and those the page gets once (Use Both). Every other
/// key is Bark's before the page sees it (Prefer Bark), as ⌘1 to ⌘9 always are.
private struct WindowKeys {
  var all = Set<String>()
  var pageFirst = Set<String>()
  var useBoth = Set<String>()

  init(_ cmd: Object) {
    all = Set(cmd["shortcuts"] as? [String] ?? [])
    pageFirst = Set(cmd["pageFirst"] as? [String] ?? [])
    useBoth = Set(cmd["useBoth"] as? [String] ?? [])
  }
}

/// The desktop of the one application: the renderer and the pages the entry point gave it (`startHost`),
/// and what it keeps of its windows' keys. It is made once, before the first command, and lives as long as
/// the process; nothing reads its parts before it is made, as nothing could read the globals it replaces.
private final class DesktopHost {
  let renderer: any RendererHost
  let pageHost: any PageHost
  /// The main window's id, once the shell has named it (`window` with the main role).
  var mainId: Int?
  /// How many menus have opened in a smoke run, which shuts each as it opens (`testMenus`).
  var menusOpened = 0
  /// The last one's items, those within others too, and the title of the item the next one is to have picked.
  var menuTitles = [String]()
  var menuPick: String?
  func opened(_ menu: NSMenu) {
    let items = menuItems(menu)
    menusOpened += 1
    menuTitles = items.map(\.title)
    guard let item = items.first(where: { $0.title == menuPick }), let owner = item.menu else { return }
    menuPick = nil
    owner.performActionForItem(at: owner.index(of: item))
  }
  var shortcuts = [Int: WindowKeys]()
  /// The Use Both key the page kept, whose next press until then is Bark's (`offerShortcut`).
  var offered = [Int: (key: String, until: TimeInterval)]()
  /// When the newest ⌘Z offered to a page was pressed (`beforePage`).
  var undoOffered: TimeInterval?
  /// The windows listening for keys to bind (`recordKeys`): a key there is reported, and does nothing else.
  var recording = Set<Int>()
  /// A shortcut that holds ⌃ ran (⌃⇥): letting ⌃ go says so, and the tab switcher goes where it is.
  var controlHeldFor: Int?
  /// The smoke run's questions waiting on the keys queued before them (`testKeysHandled`), oldest first.
  var keysHandledAsked = [Int]()

  init(renderer: any RendererHost, pageHost: any PageHost) {
    self.renderer = renderer
    self.pageHost = pageHost
  }

  var content: NSView { renderer.container }

  /// The id the shell knows `window` by: the main window's, or a secondary one's.
  func id(of window: NSWindow?) -> Int? {
    window === content.window ? mainId : secondaryId(window)
  }

  /// Runs the window's shortcut for the key, when it has one: the shell decides what it does.
  func run(_ binding: String, window id: Int) -> Bool {
    guard shortcuts[id]?.all.contains(binding) == true else { return false }
    emit("Shortcut", id, ["key": binding])
    if binding.hasPrefix("⌃") {
      // A key the page left comes back after the page has looked at it, maybe after ⌃ was let go: then the
      // switcher it opens is let go at once, as a tap.
      if NSEvent.modifierFlags.contains(.control) { controlHeldFor = id } else { emit("ControlReleased", id) }
    }
    return true
  }

  /// The key as Bark's shortcuts take it whatever has the keyboard: `testShortcut`'s, and a key in Bark's
  /// own views.
  func shortcut(_ event: NSEvent, window id: Int) -> Bool {
    guard let binding = binding(event) else { return false }
    return run(binding, window: id)
  }

  /// Whether a page has the keyboard in the window: its first responder is inside a page's view.
  func pageHasKeys(_ window: NSWindow?) -> Bool {
    var view = window?.firstResponder as? NSView
    while let at = view {
      if pageHost.isPage(at) { return true }
      view = at.superview
    }
    return false
  }

  /// A key before anything else has it (the keyboard monitor). `true` when Bark took it.
  ///
  /// A page that has the keyboard hears a key first unless the key is Bark's before the page (Prefer Bark,
  /// the numbered keys, the system's own), or it is a Use Both key the page kept the last press of.
  /// The engine returns unused keys through `afterPage`. For ⌘Z the shell asks the page script because
  /// only it can tell whether an editor had focus or the site cancelled the key.
  func beforePage(_ event: NSEvent, window id: Int) -> Bool {
    guard let binding = binding(event) else {
      if recording.contains(id), event.keyCode == 53 || event.keyCode == 51 {
        emit("Keys", id, ["key": event.keyCode == 53 ? "⎋" : "⌫"])
        return true
      }
      return false
    }
    if recording.contains(id) {
      emit("Keys", id, ["key": binding])
      return true
    }
    if binding == "⌘Z", shortcuts[id]?.all.contains(binding) == true {
      pageHost.settleKeyboard(event.window)
      // WebKit sends a key the page left through the app again, so it comes back here, perhaps after a
      // newer press or with the keyboard on its way to another tab. The shell has heard of it: only the Edit
      // menu's Undo is next for it, in the page.
      if let last = undoOffered, event.timestamp <= last { return !pageHasKeys(event.window) }
    }
    guard pageHasKeys(event.window) else {
      // Keep Undo on the responder chain for Rune fields and native text editors.
      if binding == "⌘Z", let target = event.window?.firstResponder,
        (target as? TextEditingSurface)?.hasField ?? (target is NSTextInputClient)
      { return false }
      return run(binding, window: id)
    }
    if systemKeys.contains(binding) { return NSApp.mainMenu?.performKeyEquivalent(with: event) ?? false }
    guard let keys = shortcuts[id], keys.all.contains(binding) else { return false }
    // The Edit menu can consume ⌘Z without ever asking the page. Send it to the renderer
    // directly. Bark's isolated world reports an unused press after DOM dispatch (link-page.ts).
    func offerUndo() -> Bool {
      guard binding == "⌘Z", let responder = event.window?.firstResponder else { return false }
      undoOffered = event.timestamp
      emit("ShortcutToPage", id, ["key": binding])
      responder.keyDown(with: event)
      return true
    }
    if keys.pageFirst.contains(binding) { return offerUndo() }
    if keys.useBoth.contains(binding) {
      if event.isARepeat { return false }
      if let offer = offered[id], offer.key == binding, ProcessInfo.processInfo.systemUptime <= offer.until {
        offered[id] = nil
        return run(binding, window: id)
      }
      if binding == "⌘Z" { return offerUndo() }
      emit("ShortcutToPage", id, ["key": binding])
      return false
    }
    return run(binding, window: id)
  }

  /// A key a page had and left, as each engine hands it back (CEF's `OnKeyEvent`,
  /// `bark_chromium_unhandled_key`; WebKit's second offer of it to `PageWebView`): Bark runs its shortcut
  /// when the window has one, or else the Edit menu's item for it (⌘A, ⌘C), as the menu bar would in
  /// Chrome or Safari.
  func afterPage(_ event: NSEvent) -> Bool {
    guard let id = id(of: event.window), let binding = binding(event), !recording.contains(id),
      let keys = shortcuts[id], keys.all.contains(binding)
    else { return AppMenu.shared.editKey(event) }
    // Sidebar Undo is already pending in the shell. Only text Undo belongs on this path.
    if binding == "⌘Z" { return AppMenu.shared.editKey(event) }
    if keys.useBoth.contains(binding) { offered[id] = nil }
    return run(binding, window: id)
  }

  func stack(_ id: Int, _ cmd: Object) {
    let ids = cmd["pages"] as? [Int] ?? []
    if pageHost.deferStack(id, pages: ids, resume: { [self] in stack(id, cmd) }) { return }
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
}

/// The application's desktop, set once by `startHost`, before Rune hands on any command.
private var desktop: DesktopHost?

/// A menu's items and those within them, but for its separators.
private func menuItems(_ menu: NSMenu) -> [NSMenuItem] {
  menu.items.filter { !$0.isSeparatorItem }.flatMap { [$0] + ($0.submenu.map(menuItems) ?? []) }
}

// A smoke run's ops in `command` read these by their old global names.
private var menusOpened: Int { desktop?.menusOpened ?? 0 }
private var keysHandledAsked: [Int] {
  get { desktop?.keysHandledAsked ?? [] }
  set { desktop?.keysHandledAsked = newValue }
}
private func shortcut(_ event: NSEvent, window id: Int) -> Bool {
  desktop?.shortcut(event, window: id) ?? false
}

/// The key pressed as the Effect action registry writes it (`⌥⇧⌘C`), or `nil` for one without ⌘ or ⌃.
/// Asking for the unshifted key also handles shifted digits and punctuation on other layouts.
private func binding(_ event: NSEvent) -> String? {
  let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
  guard flags.contains(.command) || flags.contains(.control) else { return nil }
  let special: [UInt16: String] = [
    48: "⇥", 51: "⌫", 123: "←", 124: "→", 125: "↓", 126: "↑", 50: "`", 10: "`",
  ]
  let unshifted =
    flags.contains(.shift)
    ? event.characters(byApplyingModifiers: []) : event.charactersIgnoringModifiers
  guard var key = special[event.keyCode] ?? unshifted?.uppercased(), !key.isEmpty
  else { return nil }
  var prefix = ""
  if flags.contains(.control) { prefix += "⌃" }
  if flags.contains(.option) { prefix += "⌥" }
  if flags.contains(.shift) { prefix += "⇧" }
  if flags.contains(.command) { prefix += "⌘" }
  if (prefix == "⌘" || prefix == "⇧⌘") && (key == "=" || key == "+") {
    prefix = "⌘"
    key = "+"
  }
  return prefix + key
}

/// The system's own keys, which no page may keep: Quit, Hide, Hide Others and Minimize, by the menu's items.
private let systemKeys: Set<String> = ["⌘Q", "⌘H", "⌥⌘H", "⌘M"]

public func startHost(ui: any RendererHost, pages: any PageHost) {
  let host = DesktopHost(renderer: ui, pageHost: pages)
  desktop = host
  pageLeftKey = { host.afterPage($0) }
  // The new Bark an update opened: the old one's last frame covers its window until it has drawn.
  if let window = host.content.window { Handoff.coverAtLaunch(window) }
  // Another app became the active one, or Bark was hidden: the shell looks at what of its window is still in
  // sight (`sight`) before a video playing on screen floats on.
  Sight.install()
  _ = NotificationCenter.default.addObserver(
    forName: NSApplication.didResignActiveNotification, object: nil, queue: .main
  ) { _ in emit("Resigned", 0) }
  // A smoke run's menu (a page's, on a right-click) is counted and shut: open, it would hold the run.
  if smokeRun {
    unshownMenu = host.opened
    _ = NotificationCenter.default.addObserver(
      forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil
    ) { note in
      guard let menu = note.object as? NSMenu, menu !== NSApp.mainMenu else { return }
      // Asked to go before its loop runs, a menu stays: it is asked again, in that loop, until it goes.
      // AppKit says when the menu has ended its tracking, but not that it is in the loop that would
      // hear a cancel, so it is asked every 50 ms until the end comes.
      var open = true
      var counted = false
      let ended = NotificationCenter.default.addObserver(
        forName: NSMenu.didEndTrackingNotification, object: menu, queue: nil
      ) { _ in open = false }
      let timer = Timer(timeInterval: 0.05, repeats: true) { timer in
        guard open else {
          timer.invalidate()
          NotificationCenter.default.removeObserver(ended)
          return
        }
        // Read now rather than as it begins: WebKit has Bark put its rows in only then.
        if !counted { host.opened(menu) }
        counted = true
        menu.cancelTrackingWithoutAnimation()
      }
      RunLoop.main.add(timer, forMode: .common)
    }
  }
  // While Bark is not the active app, another app becoming active or the Space changing may cover its window
  // or take it off screen with no word to Bark: the shell starts its looks afresh, as on resigning.
  for name in [
    NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification,
  ] {
    _ = NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: .main) {
      _ in
      if !NSApp.isActive { emit("Resigned", 0) }
    }
  }
  PictureInPictureCycle.install { window in window === host.content.window || secondaryId(window) != nil }
  NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
    // A smoke run's marker (`testKeysHandled`), met once AppKit has handed on every key queued before it.
    if smokeRun, event.keyCode == keysHandledCode {
      if !host.keysHandledAsked.isEmpty { reply(host.keysHandledAsked.removeFirst(), true) }
      return nil
    }
    guard let id = host.id(of: event.window) else { return event }
    if host.beforePage(event, window: id) { return nil }
    // AppKit offers a ⌘ key to the key window's views before the menu bar. A headless run's window is never
    // key, so a ⌘ key went to the menu bar first, and any item with that key took it from the page. Its own
    // window has it first here, as a key window would.
    if headless, let window = event.window, !window.isKeyWindow, event.modifierFlags.contains(.command),
      window.performKeyEquivalent(with: event)
    {
      return nil
    }
    return event
  }
  // ⌃ let go after ⌃⇥: the tab switcher goes to the card it is on.
  NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { event in
    if let id = host.controlHeldFor, !event.modifierFlags.contains(.control) {
      host.controlHeldFor = nil
      emit("ControlReleased", id)
    }
    return event
  }
  // A person's press, which the shell needs before a page's link script may open anything
  // (`Pressed`): the page under the pointer, unless Bark's own UI is over it there.
  NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .otherMouseDown]) { event in
    let location = event.locationInWindow
    if let root = event.window?.contentView,
      let hit = root.hitTest(root.superview?.convert(location, from: nil) ?? location)
    {
      _ = host.pageHost.pressed(hit, event.modifierFlags)
    }
    return event
  }
}

/// The key a smoke run queues behind the keys it typed (`testKeysHandled`): no key of a keyboard. AppKit
/// hands queued events on in order, so each one met answers the oldest question still waiting.
private let keysHandledCode: UInt16 = 0xFFFF

// Do not hand page or session commands to the renderer.
private let rendererCommands: Set<String> = [
  "surface", "sidebarClock", "floatingSidebar", "toast", "linkPreview", "focusShell", "axRead", "axAct", "testHover",
]
private let profileCommands =
  smokeRun && ProcessInfo.processInfo.environment["BARK_RUNE_MOTION_RUNS"] != nil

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

/// Says why a command could not be read, on stderr, and answers what waits on it: the request it is
/// (`serial`), or the page it would have made (`create`), on the engine's line when it names one.
private func refuse(_ refusal: CommandRefusal) {
  FileHandle.standardError.write(Data("\(refusal)\n".utf8))
  let line = refusal.engine.map { EngineLine(tag: $0) }
  if let serial = refusal.serial {
    if let line { line.reply(serial, nil, refusal) } else { reply(serial, nil, refusal) }
  } else if refusal.op == "create", let id = refusal.id {
    if let line { line.emit("Failed", id, ["message": "\(refusal)"]) } else {
      emit("Failed", id, ["message": "\(refusal)"])
    }
  }
}

@_cdecl("bark_command")
public func command(_ json: UnsafePointer<CChar>) {
  let read = decodeCommand(Data(bytes: json, count: strlen(json)))
  guard case .success(let line) = read else {
    if case .failure(let refusal) = read { refuse(refusal) }
    return
  }
  let cmd = line.fields, op = line.op, id = line.id
  guard let host = desktop else {
    return refuse(
      CommandRefusal(
        op: op, id: id, serial: line.serial, engine: line.engine, reason: "it came before the desktop was made"))
  }
  let renderer = host.renderer, pageHost = host.pageHost, content = host.content
  guard let window = content.window else {
    return refuse(
      CommandRefusal(
        op: op, id: id, serial: line.serial, engine: line.engine, reason: "Bark's window is not made yet"))
  }
  // A command that names an engine is that engine's pages', whatever its op or its id: nothing of the
  // desktop's or the renderer's is decided for it first (`EnginePages`).
  if line.engine != nil {
    pageHost.receive(cmd, line: line.line)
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
  if op == "testShortcut" && smokeRun,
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
  // The last ⌘Z a page had, handed back while no page has the keyboard, as WebKit can between two tabs.
  if op == "testUndoAgain" && smokeRun, let desktop, let last = desktop.undoOffered,
    let event = NSEvent.keyEvent(
      with: .keyDown, location: .zero, modifierFlags: .command, timestamp: last,
      windowNumber: window.windowNumber, context: nil, characters: "z", charactersIgnoringModifiers: "z",
      isARepeat: false, keyCode: 6)
  {
    let had = window.firstResponder
    window.makeFirstResponder(nil)
    _ = desktop.beforePage(event, window: cmd["id"] as? Int ?? 0)
    window.makeFirstResponder(had)
    return
  }
  if op == "testMenus" && smokeRun {
    if let pick = cmd["pick"] as? String { desktop?.menuPick = pick }
    reply(
      cmd["serial"] as? Int ?? 0,
      ["count": menusOpened, "active": NSApp.isActive, "items": desktop?.menuTitles ?? []])
    return
  }
  // The text of what a page last printed, once.
  if op == "testPrinted" && smokeRun {
    reply(
      cmd["serial"] as? Int ?? 0,
      unshownPrint.flatMap { PDFDocument(data: $0)?.string } ?? NSNull())
    unshownPrint = nil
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
  if op == "holdFrame" {
    let serial = cmd["serial"] as? Int ?? 0
    guard let dir = cmd["value"] as? String else {
      reply(serial, false)
      return
    }
    Handoff.capture(
      window, content: content, pageHost: pageHost, captureUi: renderer.captureUi, into: dir
    ) { reply(serial, $0) }
    return
  }
  if desktopService(op, cmd, window, renderer.surface(id), pageHost.processIds) { return }
  if op == "window" || op == "shortcuts" { host.shortcuts[id] = WindowKeys(cmd) }
  if op == "shortcuts" { return }
  if op == "offerShortcut", let key = cmd["key"] as? String {
    let ms = cmd["ms"] as? Double ?? 0
    host.offered[id] = (key, ProcessInfo.processInfo.systemUptime + ms / 1000)
    return
  }
  if op == "recordKeys" {
    if cmd["value"] as? Bool == true { host.recording.insert(id) } else { host.recording.remove(id) }
    return
  }
  if op == "close" {
    host.shortcuts.removeValue(forKey: id)
    host.offered.removeValue(forKey: id)
    host.recording.remove(id)
  }
  if op == "window" && cmd["role"] as? String == "main" {
    host.mainId = id
    // winit leaves collectionBehavior at default (0), which on macOS 26 refuses native full screen
    // and disables the green button's full-screen action unless `.fullScreenPrimary` is set.
    window.collectionBehavior = fullScreenBehavior(
      window.collectionBehavior, fullScreenable: cmd["fullScreenable"] as? Bool != false)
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
          writeLine("overlay-blur")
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
  if op == "stack" { return host.stack(id, cmd) }
  guard id == host.mainId else {
    // Every page's command names its engine (above): one that names none is a window's, or nobody's.
    if windowCommand(op, id, cmd) { return }
    if op == "bounds" { renderer.layoutChanged() }
    return
  }
  switch op {
  case "show":
    // As every other window of Bark's is shown (`windowCommand`): in front of the other apps too, but for
    // one an update opened, which has not taken over yet (`Handoff`).
    if Handoff.staysBehind { return window.orderFront(nil) }
    window.makeKeyAndOrderFront(nil)
    activateApp()
  case "focusWindow":
    if Handoff.staysBehind { return window.orderFront(nil) }
    window.makeKeyAndOrderFront(nil)
  case "hide": window.orderOut(nil)
  case "translucent":
    if let shell = content.superview { Vibrancy.show(cmd["value"] as? Bool == true, in: shell) }
  case "scheme":
    themeAppearance = NSAppearance(named: cmd["dark"] as? Bool == true ? .darkAqua : .aqua)
    Vibrancy.follow()
  case "close": Leaving.close(window)
  case "terminate": Leaving.answer(cmd["value"] as? Bool == true)
  case "maximize": window.zoom(nil)
  case "minimize": window.miniaturize(nil)
  case "sight": emit("Sight", id, Sight.of(window))
  case "fullscreen":
    setFullScreen(window, cmd["value"] as? Bool == true)
  case "buttons":
    for button: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
      window.standardWindowButton(button)?.isHidden = cmd["value"] as? Bool == false
    }
  default: break
  }
}
