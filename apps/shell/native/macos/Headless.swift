import AVFoundation
import AppKit
import ObjectiveC

// A headless run (`BARK_HEADLESS=1`): a smoke run, a test, or an agent's run of Bark beside a person at
// the same Mac. Nothing of it may be seen or take anything from them: no Dock icon, no menu bar, never
// the active app, so never their keyboard, and no window they can see or click. Its windows are still
// ordered in, at alpha 0, on a display: a window off every display gets no display link, so Rune would
// stop drawing, and a window never ordered in takes no AppKit events. Rune draws each frame as for a
// shown window, though the window server presents none of a clear one. Everything a run does to them is
// an event made in this process (`window.sendEvent`, or the hit view's own handler while Bark is not the
// active app, as `bark_click` does), never one posted to the system or the pointer.

/// Whether this process is headless (`BARK_HEADLESS=1`).
public let headless = ProcessInfo.processInfo.environment["BARK_HEADLESS"] == "1"

/// Whether this is a smoke run (`BARK_TRIAL_SMOKE=1`, which only the smoke run's launcher sets:
/// `trial/launcher.ts`): the one switch for everything the native side does for a test and never for a
/// person. Only then does it take the test ops (`testShortcut`, `testKey`, `testHover`, `axRead`, a
/// press from `bark_click`, `testCompose`), report what its toast does, draw a covered window's surfaces
/// (its input goes on while the run's window is under others), and answer no page's dialog. Nothing
/// else turns them on, and a run without it ignores them.
public let smokeRun = ProcessInfo.processInfo.environment["BARK_TRIAL_SMOKE"] == "1"

/// Takes a menu Bark pops up in a smoke run while it is not the active app, when AppKit shows none
/// (`NSMenu.popUp` returns at once): the run's checks read it, and pick from it, as they do a menu shown.
public var unshownMenu: ((NSMenu) -> Void)?

/// The PDF a headless run's last print came to, in place of the panel nobody is there for.
public var unshownPrint: Data?

/// Makes this process headless, if it is, before AppKit starts: called first in `main` (`main.rs`).
@_cdecl("bark_headless")
public func installHeadless() {
  guard headless else { return }
  let app: AnyClass = NSApplication.self
  // Every activation, whoever asks for it: winit at launch, a window shown, Chromium, an alert.
  swap(app, #selector(NSApplication.activate(ignoringOtherApps:)), to: { _, _ in } as ActivateWith)
  // `activate()`, from macOS 14.
  swap(app, NSSelectorFromString("activate"), to: { _ in } as Activate)
  swap(
    NSRunningApplication.self,
    #selector(NSRunningApplication.activate(options:)),
    to: { _, _ in false } as ActivateRunning)
  // `activate(from:options:)`, from macOS 14, which gives another app the focus (`SourceApp.swift`).
  swap(
    NSRunningApplication.self, NSSelectorFromString("activateFromApplication:options:"),
    to: { _, _, _ in false } as ActivateFrom)
  // An accessory app has no Dock icon and no menu bar, and is not activated at launch.
  swap(
    app, #selector(NSApplication.setActivationPolicy(_:)),
    to: { (_: NSApplication, _: NSApplication.ActivationPolicy) in
      callPolicy(.accessory)
    } as SetPolicy)
  // Every window from the moment it is made, however it is ordered in later: AppKit orders in an
  // app-modal alert or panel by private calls none of the swaps below hear (`NSApp.runModal`, CEF's
  // own dialogs).
  swapInit(#selector(NSWindow.init(contentRect:styleMask:backing:defer:)))
  swapInitOnScreen(#selector(NSWindow.init(contentRect:styleMask:backing:defer:screen:)))
  // Every window, as it is ordered in and whatever it is: the main window, a popup, a sheet, a panel.
  swapOrder(#selector(NSWindow.orderFront(_:)))
  swapOrder(#selector(NSWindow.orderBack(_:)))
  // Chromium calls makeKeyAndOrderFront to activate its window. Keep the display link running
  // without requesting keyboard focus, even when the caller bypasses NSApplication.activate.
  swap(
    NSWindow.self, #selector(NSWindow.makeKeyAndOrderFront(_:)),
    to: { (window: NSWindow, sender: Any?) in window.orderFront(sender) } as OrderSender)
  swap(
    NSWindow.self, #selector(NSWindow.orderFrontRegardless),
    to: { (window: NSWindow) in
      conceal(window)
      callOriginal(window, #selector(NSWindow.orderFrontRegardless))
    } as Order)
  swap(
    NSWindow.self, #selector(NSWindow.order(_:relativeTo:)),
    to: { (window: NSWindow, place: NSWindow.OrderingMode, other: Int) in
      conceal(window)
      typealias Call = @convention(c) (NSWindow, Selector, NSWindow.OrderingMode, Int) -> Void
      unsafeBitCast(original(NSWindow.self, #selector(NSWindow.order(_:relativeTo:))), to: Call.self)(
        window, #selector(NSWindow.order(_:relativeTo:)), place, other)
    } as OrderRelative)
  // Nothing fades a window back in (the intro, a popup's entrance) or makes it take clicks.
  swap(
    NSWindow.self, #selector(setter: NSWindow.alphaValue),
    to: { (window: NSWindow, _: CGFloat) in setAlpha(window, 0) } as SetAlpha)
  swap(
    NSWindow.self, #selector(setter: NSWindow.ignoresMouseEvents),
    to: { (window: NSWindow, _: Bool) in setIgnores(window, true) } as SetFlag)
  // A menu would be a real one, at the pointer, over the person's work: it is dismissed at once.
  swap(
    NSMenu.self, #selector(NSMenu.popUp(positioning:at:in:)),
    to: { (_: NSMenu, _: NSMenuItem?, _: NSPoint, _: NSView?) in false } as PopUp)
  // Another app opened, or Finder showing a file, would come in front of the person's work.
  swap(
    NSWorkspace.self, #selector(NSWorkspace.open(_:) as (NSWorkspace) -> (URL) -> Bool),
    to: { (_: NSWorkspace, url: URL) in
      FileHandle.standardError.write(Data("Headless: not opening \(url)\n".utf8))
      return false
    } as OpenURL)
  swap(
    NSWorkspace.self, #selector(NSWorkspace.activateFileViewerSelecting(_:)),
    to: { (_: NSWorkspace, urls: [URL]) in
      FileHandle.standardError.write(Data("Headless: not showing \(urls) in Finder\n".utf8))
    } as Reveal)
  // WebKit asks macOS for the camera or the microphone before it asks Bark, and macOS asks the person, again
  // for each new build. It goes straight on to Bark, whose prompt the run answers itself.
  if let device: AnyClass = object_getClass(AVCaptureDevice.self) {
    swap(
      device, #selector(AVCaptureDevice.authorizationStatus(for:)),
      to: { (_: AnyClass, _: NSString) in AVAuthorizationStatus.authorized.rawValue } as MediaStatus)
    swap(
      device, #selector(AVCaptureDevice.requestAccess(for:completionHandler:)),
      to: { (_: AnyClass, _: NSString, answer: @escaping @convention(block) (ObjCBool) -> Void) in
        answer(true)
      } as MediaRequest)
  }
  // `NSApplication.shared` is left alone here: Chromium makes the app of its own class first.
  // A way to the front none of the above closes (the system's own) is given back at once, and said.
  _ = NotificationCenter.default.addObserver(
    forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
  ) { _ in
    FileHandle.standardError.write(
      Data(
        ("Headless: Bark was made the active app; giving it back\n"
          + Thread.callStackSymbols.joined(separator: "\n") + "\n").utf8))
    NSApp.deactivate()
  }
  // A window none of the above hid, or one that waits on a person, is said (`sweepWindows`).
  for name in [
    NSApplication.didUpdateNotification, NSWindow.didChangeOcclusionStateNotification,
    NSWindow.didBecomeKeyNotification,
  ] {
    _ = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
      sweepWindows()
    }
  }
}

/// The windows `sweepWindows` has spoken of, by number: each is said once.
private var told = Set<Int>()

/// Hides any window on screen that a person could see or click, and says so; says too when one is
/// app-modal, which in a headless run nobody can answer. Bark's own questions are sheets, so either is a
/// bug, and the smoke run fails on both lines (`intrudersIn` in `trial/invariants.ts`).
private func sweepWindows() {
  for window in NSApp?.windows ?? [] where window.isVisible {
    let shown = window.alphaValue > 0 || !window.ignoresMouseEvents || fadedIn(window)
    guard shown || window === NSApp.modalWindow else { continue }
    conceal(window)
    guard told.insert(window.windowNumber).inserted else { continue }
    let what = shown ? "a window a person could see or click" : "an app-modal window nobody can answer"
    let makers = objc_getAssociatedObject(window, &madeBy) as? [NSNumber] ?? []
    FileHandle.standardError.write(
      Data(
        ("Headless: \(what) came up: \(type(of: window)), made by\n"
          + symbols(makers).joined(separator: "\n") + "\n").utf8))
  }
}

/// Whether the window server shows a window that AppKit holds clear: Chromium fades its
/// dialogs in by telling the server itself, unless told not to (`disable-modal-animations`, `app.rs`).
private func fadedIn(_ window: NSWindow) -> Bool {
  let said = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(window.windowNumber))
  let alpha = (said as? [[String: Any]])?.first?[kCGWindowAlpha as String] as? Double
  return (alpha ?? 0) > 0
}

/// The key each window keeps the return addresses of its maker under, named only if it is spoken of.
private var madeBy: UInt8 = 0

private func symbols(_ addresses: [NSNumber]) -> [String] {
  var frames = addresses.map { UnsafeMutableRawPointer(bitPattern: $0.uintValue) }
  guard let names = backtrace_symbols(&frames, Int32(frames.count)) else { return [] }
  defer { free(names) }
  return (0..<frames.count).compactMap { names[$0].map { String(cString: $0) } }
}

private typealias ActivateWith = @convention(block) (NSApplication, Bool) -> Void
private typealias Activate = @convention(block) (NSApplication) -> Void
private typealias ActivateRunning =
  @convention(block) (NSRunningApplication, NSApplication.ActivationOptions) -> Bool
private typealias ActivateFrom =
  @convention(block) (NSRunningApplication, NSRunningApplication, NSApplication.ActivationOptions) -> Bool
private typealias SetPolicy =
  @convention(block) (NSApplication, NSApplication.ActivationPolicy) -> Bool
private typealias Order = @convention(block) (NSWindow) -> Void
private typealias OrderSender = @convention(block) (NSWindow, Any?) -> Void
private typealias OrderRelative =
  @convention(block) (NSWindow, NSWindow.OrderingMode, Int) -> Void
private typealias SetAlpha = @convention(block) (NSWindow, CGFloat) -> Void
private typealias SetFlag = @convention(block) (NSWindow, Bool) -> Void
private typealias OpenURL = @convention(block) (NSWorkspace, URL) -> Bool
private typealias Reveal = @convention(block) (NSWorkspace, [URL]) -> Void
private typealias MediaStatus = @convention(block) (AnyClass, NSString) -> Int
private typealias MediaRequest =
  @convention(block) (AnyClass, NSString, @escaping @convention(block) (ObjCBool) -> Void) -> Void
private typealias PopUp = @convention(block) (NSMenu, NSMenuItem?, NSPoint, NSView?) -> Bool

private struct SwizzleKey: Hashable {
  let type: ObjectIdentifier
  let selector: Selector
}

/// The implementations replaced, by class and selector, which the replacements call.
private var originals = [SwizzleKey: IMP]()

func original(_ type: AnyClass, _ selector: Selector) -> IMP {
  let key = SwizzleKey(type: ObjectIdentifier(type), selector: selector)
  guard let found = originals[key] else { fatalError("No original for \(type).\(selector)") }
  return found
}

/// Puts `block` in place of `selector` on `type`, keeping what it replaced in `originals`.
func swap<Block>(_ type: AnyClass, _ selector: Selector, to block: Block) {
  guard let method = class_getInstanceMethod(type, selector) else { return }
  let replacement = imp_implementationWithBlock(block)
  let key = SwizzleKey(type: ObjectIdentifier(type), selector: selector)
  // On the class itself, not a superclass it inherits the method from.
  if class_addMethod(type, selector, replacement, method_getTypeEncoding(method)) {
    originals[key] = method_getImplementation(method)
  } else {
    originals[key] = method_setImplementation(method, replacement)
  }
}

// An initializer takes over the reference it is called with and gives one back, which Swift's own counting
// of a block's arguments would get wrong: both go through as plain pointers.
private typealias MakeWindow =
  @convention(block) (UnsafeMutableRawPointer, NSRect, UInt, UInt, ObjCBool) -> UnsafeMutableRawPointer?
private typealias MakeWindowOnScreen =
  @convention(block) (UnsafeMutableRawPointer, NSRect, UInt, UInt, ObjCBool, UnsafeMutableRawPointer?)
  -> UnsafeMutableRawPointer?

private func swapInit(_ selector: Selector) {
  swap(
    NSWindow.self, selector,
    to: { window, frame, style, backing, wait in
      typealias Call = @convention(c) (
        UnsafeMutableRawPointer, Selector, NSRect, UInt, UInt, ObjCBool
      ) -> UnsafeMutableRawPointer?
      return made(
        unsafeBitCast(original(NSWindow.self, selector), to: Call.self)(
          window, selector, frame, style, backing, wait))
    } as MakeWindow)
}

private func swapInitOnScreen(_ selector: Selector) {
  swap(
    NSWindow.self, selector,
    to: { window, frame, style, backing, wait, screen in
      typealias Call = @convention(c) (
        UnsafeMutableRawPointer, Selector, NSRect, UInt, UInt, ObjCBool, UnsafeMutableRawPointer?
      ) -> UnsafeMutableRawPointer?
      return made(
        unsafeBitCast(original(NSWindow.self, selector), to: Call.self)(
          window, selector, frame, style, backing, wait, screen))
    } as MakeWindowOnScreen)
}

/// Clears a window just made and passes clicks through it, before anything can order it in, and keeps who
/// made it. A subclass is not done initializing itself yet, so nothing it may override is called
/// (`conceal` does the rest as it is ordered in).
private func made(_ pointer: UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer? {
  guard let pointer else { return nil }
  let window = Unmanaged<NSWindow>.fromOpaque(pointer).takeUnretainedValue()
  setAlpha(window, 0)
  setIgnores(window, true)
  objc_setAssociatedObject(
    window, &madeBy, Thread.callStackReturnAddresses, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
  return pointer
}

private func swapOrder(_ selector: Selector) {
  swap(
    NSWindow.self, selector,
    to: { (window: NSWindow, sender: Any?) in
      conceal(window)
      typealias Call = @convention(c) (NSWindow, Selector, Any?) -> Void
      unsafeBitCast(original(NSWindow.self, selector), to: Call.self)(window, selector, sender)
    } as OrderSender)
}

private func callOriginal(_ window: NSWindow, _ selector: Selector) {
  typealias Call = @convention(c) (NSWindow, Selector) -> Void
  unsafeBitCast(original(NSWindow.self, selector), to: Call.self)(window, selector)
}

private func callPolicy(_ policy: NSApplication.ActivationPolicy) -> Bool {
  let selector = #selector(NSApplication.setActivationPolicy(_:))
  typealias Call = @convention(c) (NSApplication, Selector, NSApplication.ActivationPolicy) -> Bool
  return unsafeBitCast(original(NSApplication.self, selector), to: Call.self)(
    NSApplication.shared, selector, policy)
}

private func setAlpha(_ window: NSWindow, _ alpha: CGFloat) {
  let selector = #selector(setter: NSWindow.alphaValue)
  typealias Call = @convention(c) (NSWindow, Selector, CGFloat) -> Void
  unsafeBitCast(original(NSWindow.self, selector), to: Call.self)(window, selector, alpha)
}

private func setIgnores(_ window: NSWindow, _ ignores: Bool) {
  let selector = #selector(setter: NSWindow.ignoresMouseEvents)
  typealias Call = @convention(c) (NSWindow, Selector, Bool) -> Void
  unsafeBitCast(original(NSWindow.self, selector), to: Call.self)(window, selector, ignores)
}

/// Makes `window` one nobody sees or reaches: clear, passing every click through to what is under it,
/// and left out of Mission Control, the window cycle and its own shadow.
private func conceal(_ window: NSWindow) {
  setAlpha(window, 0)
  setIgnores(window, true)
  window.hasShadow = false
  window.collectionBehavior.formUnion([.transient, .ignoresCycle])
  window.collectionBehavior.subtract([.managed, .participatesInCycle])
}
