import BarkHost
import AppKit
import QuartzCore

/// Numeric surface FFI opcodes matching `surface::Op` in `apps/ui/native/rune/src/surface.rs`.
enum SurfaceOp: Int32 {
  case create = 0
  case dispose = 1
  case resize = 2
  case frame = 3
  case keyboard = 4
  case glyph = 5
  case motion = 6
  case focus = 7
  case select = 8
  case scroll = 9
  case blur = 10
  case move = 11
  case down = 12
  case up = 13
  case rightDown = 14
  case rightUp = 15
  case leave = 16
  case cursor = 17
  case key = 18
  case paste = 19
  case replace = 20
  case mark = 21
  case commit = 22
  case unmark = 23
  case step = 24
  case click = 25

  init?(control: String) {
    switch control {
    case "focus": self = .focus
    case "select": self = .select
    case "scroll": self = .scroll
    case "blur": self = .blur
    case "step": self = .step
    case "click": self = .click
    case "key": self = .key
    default: return nil
    }
  }
}

public typealias RuneDriver =
  @convention(c) (
    Int32, UnsafeMutableRawPointer?, Int32, Float, Float, Float, UnsafePointer<CChar>?
  ) -> Double
public typealias RuneWheel =
  @convention(c) (Int32, Float, Float, Float, Float, Bool, UInt32, UInt32) -> Void
public typealias RuneTextState =
  @convention(c) (
    Int32, UnsafeMutablePointer<Float>?, UnsafeMutablePointer<Float>?,
    UnsafeMutablePointer<Float>?, UnsafeMutablePointer<Int32>?, UnsafeMutablePointer<Int32>?
  ) -> Bool
var driver: RuneDriver!
var wheelDriver: RuneWheel!
var textStateDriver: RuneTextState!
var surfaces = [Int: SurfaceView]()

@_cdecl("bark_wake")
public func wake(_ id: Int32) {
  DispatchQueue.main.async { surfaces[Int(id)]?.invalidate() }
}

// An embedded Rune runtime has no system clipboard. Its copies and cuts come here.
@_cdecl("bark_copy")
public func copyText(_ text: UnsafePointer<CChar>) {
  NSPasteboard.general.clearContents()
  NSPasteboard.general.setString(String(cString: text), forType: .string)
}

private protocol SurfaceClock: AnyObject {
  var isPaused: Bool { get set }
  func invalidate()
}
@available(macOS 14.0, *)
extension CAMetalDisplayLink: SurfaceClock {}

// AppKit composites the glass under this transparent canvas. SurfaceView still owns
// hit testing, the field editor, accessibility and the fade of the whole overlay.
private final class CanvasView: NSView {
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

final class SurfaceView: NSView, PointerCover {
  let glass = PanelGlass()
  /// A smoke run's (`smokeRun` in `Headless.swift`).
  private static let smoke = smokeRun
  let id: Int
  private let metal = SurfaceLayer()
  /// Whether Rune's frames wait for the transaction they are in (`PanelGlass.nextFence`).
  var presentsWithTransaction: Bool { metal.presentsWithTransaction }
  private var pending = false
  private var configuredSize = CGSize.zero
  private var configuredScale: CGFloat?
  private var configuredHz = 0
  private lazy var intro = IntroEffects()
  private var timing: FrameTiming? { didSet { metal.timing = timing } }
  private var closed = false
  // A dismissed overlay can stay in the stack while its exit completes.
  private var passThrough = false
  // Where presses go through to the view below while the surface is up: a folder preview's header,
  // which the sidebar keeps, so a drag or a double-click there is the header's from its first press.
  private var hole: NSRect?
  private func inHole(_ point: NSPoint) -> Bool { hole?.contains(point) ?? false }
  private static let presses: Set<NSEvent.EventType> = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
  override func hitTest(_ point: NSPoint) -> NSView? {
    if passThrough { return nil }
    // Only a press goes through, and the rest of its gesture follows it. The wheel stays here: turned
    // over the header, it would scroll another row under a card measured for this one.
    if let type = NSApp.currentEvent?.type, Self.presses.contains(type),
      inHole(convert(point, from: superview))
    {
      return nil
    }
    return super.hitTest(point)
  }
  private var timer: DispatchWorkItem?
  /// Gives the layer's drawables back once the surface has shown nothing for `restAfter`.
  private var resting: DispatchWorkItem?
  /// Long enough that a palette closed and opened again draws at once.
  private static let restAfter = 2.0
  private var link: SurfaceClock?
  /// When the running link was started, or last gave a frame.
  private var ticked = 0.0
  /// Far longer than a frame at any rate a display has.
  private static let stalledAfter = 0.5
  private var tracking: NSTrackingArea?
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  override var isOpaque: Bool { false }

  init(_ id: Int) {
    self.id = id
    super.init(frame: NSRect(x: 0, y: 0, width: 1, height: 1))
    metal.isOpaque = false
    wantsLayer = true
    let canvas = CanvasView(frame: bounds)
    canvas.autoresizingMask = [.width, .height]
    canvas.layer = metal
    canvas.wantsLayer = true
    addSubview(canvas)
    call(.create, 1, 1)
    _ = ask(.attach)
    updateMotion()
    glass.redraw = { [weak self] in self?.invalidate() }
  }
  required init?(coder: NSCoder) { nil }

  @discardableResult private func call(
    _ op: SurfaceOp, _ x: CGFloat = 0, _ y: CGFloat = 0, _ data: String? = nil, _ scalar: CGFloat? = nil
  ) -> Double {
    if closed { return -1 }
    let scale = scalar ?? window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
    let ptr = Unmanaged.passUnretained(metal).toOpaque()
    if let data {
      return data.withCString { cstr in
        driver(Int32(id), ptr, op.rawValue, Float(x), Float(y), Float(scale), cstr)
      }
    }
    return driver(Int32(id), ptr, op.rawValue, Float(x), Float(y), Float(scale), nil)
  }
  func updateMotion() {
    intro.reduceMotion(metal)
    call(.motion, NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 1 : 0, PanelGlass.enabled ? 1 : 0)
  }
  func dispose() {
    WindowTree.changed(window)
    timer?.cancel()
    resting?.cancel()
    timing?.finish()
    timing = nil
    link?.invalidate()
    link = nil
    call(.dispose)
    closed = true
    removeFromSuperview()
  }
  func invalidate() {
    // An active display link already owes us a frame. Drawing again from a
    // worker wake here can exhaust Metal's drawables and block the main queue.
    guard !closed, window != nil, !isHidden, !fadingPalette else { return }
    guard !pending else { return }
    // A running link that gives no frames would swallow every request from here on: start another.
    if link?.isPaused == false, CACurrentMediaTime() - ticked > Self.stalledAfter {
      link?.invalidate()
      link = nil
    }
    let resize = configuredSize != bounds.size || configuredScale != window?.backingScaleFactor
    guard
      resize || link?.isPaused != false
        || configuredHz != (window?.screen?.maximumFramesPerSecond ?? 0)
    else { return }
    pending = true
    DispatchQueue.main.async { [weak self] in self?.requestFrame() }
  }
  /// Whether nothing of the surface shows: hidden, or an overlay that has closed.
  private var showsNothing: Bool { isHidden || passThrough }
  private func restSoon() {
    resting?.cancel()
    guard !closed, showsNothing, !metal.resting else { return }
    let work = DispatchWorkItem { [weak self] in self?.rest() }
    resting = work
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.restAfter, execute: work)
  }
  private func rest() {
    guard !closed, showsNothing else { return }
    // A frame is on its way, or an exit still plays: later.
    guard !pending, link?.isPaused != false else { return restSoon() }
    link?.invalidate()
    link = nil
    // The next frame takes the size back (`requestFrame`).
    configuredSize = .zero
    metal.rest()
  }
  private func requestFrame() {
    pending = false
    guard !closed, let window, !isHidden, !fadingPalette, bounds.width > 0, bounds.height > 0
    else { return }
    // A Metal display link owns its drawable queue. Release that queue before
    // Rune reconfigures the swap chain. Coalesce layout changes in one turn.
    let hz = window.screen?.maximumFramesPerSecond ?? 0
    if bounds.size != configuredSize || window.backingScaleFactor != configuredScale
      || hz != configuredHz
    {
      configuredHz = hz
      link?.invalidate()
      link = nil
      configuredSize = bounds.size
      configuredScale = window.backingScaleFactor
      metal.wake()
      call(.resize, bounds.width, bounds.height)
      metal.isOpaque = false
    }
    guard Self.smoke || window.canDrawSurface else { return }
    if #available(macOS 14.0, *), Self.displayLinked(window) {
      resumeFrames()
    } else {
      // Occlusion can change between a worker wake and this turn. Never use
      // nextDrawable directly while a display link owns this layer's queue.
      link?.invalidate()
      link = nil
      requestFallback()
    }
  }
  /// Whether a display link draws this surface: in a window on screen, except a clear one
  /// (`drivesDisplayLink`), as a headless one always is. That is drawn as a covered window is, on a timer.
  private static func displayLinked(_ window: NSWindow) -> Bool {
    !headless && window.drivesDisplayLink
  }
  // On macOS 13 (and when exercising a covered window), nextDrawable can
  // block for an entire refresh. Keep one request in flight and fold any
  // input that arrives while waiting into that frame.
  private func requestFallback() {
    pending = true
    let start = CACurrentMediaTime()
    metal.allowsNextDrawableTimeout = true
    metal.acquireFallback { [weak self] drawable in
      guard let self else { return }
      self.pending = false
      guard !self.closed, let window = self.window, !self.isHidden, !self.fadingPalette else {
        return
      }
      if let timing = self.timing {
        timing.longestFallbackWait = max(timing.longestFallbackWait, CACurrentMediaTime() - start)
      }
      if #available(macOS 14.0, *), Self.displayLinked(window) {
        self.invalidate()
        return
      }
      guard Self.smoke || window.canDrawSurface else { return }
      guard let drawable, self.bounds.size == self.configuredSize,
        window.backingScaleFactor == self.configuredScale,
        self.configuredHz == (window.screen?.maximumFramesPerSecond ?? 0)
      else {
        self.invalidate()
        return
      }
      self.metal.scheduled = drawable
      defer { self.metal.scheduled = nil }
      self.drawFrame(fallbackStart: start)
    }
  }
  private func resumeFrames() {
    if #available(macOS 14.0, *) {
      if link == nil {
        let display = CAMetalDisplayLink(metalLayer: metal)
        display.delegate = self
        display.preferredFrameLatency = 1
        if configuredHz > 0 {
          let maximum = Float(configuredHz)
          display.preferredFrameRateRange = CAFrameRateRange(
            minimum: maximum, maximum: maximum, preferred: maximum)
        }
        display.add(to: .main, forMode: .common)
        link = display
        ticked = CACurrentMediaTime()
      }
      // One already running keeps its last frame's time: asking again is no sign of life.
      if link?.isPaused != false { ticked = CACurrentMediaTime() }
      link?.isPaused = false
    }
  }
  private func drawFrame(target: Double = 0, fallbackStart: Double = 0) {
    timer?.cancel()
    guard !closed, window != nil, !isHidden, bounds.width > 0, bounds.height > 0 else {
      link?.isPaused = true
      return
    }
    let start = timing == nil ? 0 : CACurrentMediaTime()
    // Present the controls in the same transaction that moves their AppKit backing.
    // Avoid waiting for Metal scheduling on surfaces that have no glass.
    let syncGlass = glass.visible
    if metal.presentsWithTransaction != syncGlass { metal.presentsWithTransaction = syncGlass }
    if syncGlass { CATransaction.begin() }
    let delay = call(.frame, target > 0 ? target - CACurrentMediaTime() : 0)
    if syncGlass { CATransaction.commit() }
    timing?.record(CACurrentMediaTime() - start, target: target, continuous: delay == 0)
    // What is under a still pointer can change with the frame: a menu opens there.
    show(cursor: call(.cursor), moved: false)
    if !passThrough, let layer, layer.opacity == 0 {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      layer.removeAnimation(forKey: "paletteExit")
      layer.opacity = 1
      CATransaction.commit()
    }
    if delay != 0 { link?.isPaused = true }
    restSoon()
    if delay > 0 || (delay == 0 && link == nil) {
      let work = DispatchWorkItem { [weak self] in self?.invalidate() }
      timer = work
      let period = 1 / Double(max(60, configuredHz))
      let remaining = delay > 0 ? delay : max(0, period - (CACurrentMediaTime() - fallbackStart))
      DispatchQueue.main.asyncAfter(deadline: .now() + remaining, execute: work)
    }
  }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    let center = NotificationCenter.default
    for name in [
      NSWindow.didChangeOcclusionStateNotification, NSWindow.didChangeScreenNotification,
    ] {
      center.removeObserver(self, name: name, object: nil)
      if let window {
        center.addObserver(self, selector: #selector(displayChanged), name: name, object: window)
      }
    }
    for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
      center.removeObserver(self, name: name, object: nil)
      if let window {
        center.addObserver(self, selector: #selector(keyChanged), name: name, object: window)
      }
    }
    displayChanged()
  }

  // A reader's questions go to the tree Rust keeps of this surface (`Reader.swift`). The view
  // is no element itself: its parts are the window's. One that takes no press (an overlay on
  // its way out, or parked) has nothing left to read.
  var speaks: Bool { !closed && !passThrough && !isHidden && window != nil }
  override func accessibilityChildren() -> [Any]? {
    speaks ? ask(.children) as? [Any] ?? [] : []
  }
  override var accessibilityFocusedUIElement: Any? { speaks ? ask(.focused) : nil }
  override func accessibilityHitTest(_ point: NSPoint) -> Any? {
    speaks ? ask(.hit, at: point) : nil
  }

  // The tree names the part that has the keyboard only while this view has it, in the window
  // that has it: a reader follows that part. The smoke run's window is never brought forward.
  private func keyboard(_ held: Bool) {
    call(.keyboard, held && (window?.isKeyWindow == true || Self.smoke) ? 1 : 0)
    // With the keyboard a surface over the window is a sheet, which hides what is under it.
    WindowTree.changed(window)
  }
  @objc private func keyChanged() {
    keyboard(window?.firstResponder === self)
    if window?.isKeyWindow == true { invalidate() }
  }
  override func becomeFirstResponder() -> Bool {
    keyboard(true)
    return super.becomeFirstResponder()
  }
  @objc private func displayChanged() {
    link?.isPaused = true
    timer?.cancel()
    invalidate()
  }
  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    invalidate()
  }
  override func setFrameSize(_ size: NSSize) {
    super.setFrameSize(size)
    invalidate()
  }
  // The pointer moves and leaves whichever window is key, as the sidebar's does (`Pointer.swift`): a
  // part lit while the window was key goes dark when the pointer leaves it after a popup, a panel or
  // another app took the keyboard.
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let tracking { removeTrackingArea(tracking) }
    let area = NSTrackingArea(
      rect: .zero,
      options: [
        .activeAlways, .mouseMoved, .mouseEnteredAndExited, .cursorUpdate, .inVisibleRect,
      ],
      owner: self, userInfo: nil)
    addTrackingArea(area)
    tracking = area
  }

  // Rune's cursors, by the number its driver gives (`cursor_code`). AppKit has no shape of its
  // own for a move or a cell, and one for zooming only from macOS 15.
  private static let cursors: [NSCursor] = {
    var zoom = (NSCursor.arrow, NSCursor.arrow)
    if #available(macOS 15.0, *) { zoom = (.zoomIn, .zoomOut) }
    return [
      .arrow, .pointingHand, .iBeam, .openHand, .closedHand, .operationNotAllowed, .openHand,
      .resizeLeftRight, .resizeUpDown, .crosshair, .crosshair, zoom.0, zoom.1,
      // No cursor: a picture with nothing in it, which needs no hide to be balanced by a show.
      NSCursor(image: NSImage(size: NSSize(width: 1, height: 1)), hotSpot: .zero),
    ]
  }()
  private var cursor = NSCursor.arrow
  private var pressed = false

  // A surface hears the pointer move wherever it is in its bounds: parked under a page, or
  // behind another surface. The cursor is its own only where a click would be, and through a
  // press that began on it.
  private var ownsPointer: Bool {
    guard !passThrough, !isHidden, let window, let root = window.contentView else { return false }
    if pressed { return true }
    let point = window.mouseLocationOutsideOfEventStream
    // The header's own cursor shows over the hole.
    if inHole(convert(point, from: nil)) { return false }
    return root.hitTest(root.superview?.convert(point, from: nil) ?? point) === self
  }
  private func show(cursor code: Double, moved: Bool = true) {
    guard code >= 0, Self.cursors.indices.contains(Int(code)) else { return }
    let next = Self.cursors[Int(code)]
    let changed = next !== cursor
    if changed {
      cursor = next
      // The rectangle keeps the shape while the pointer rests, when AppKit sets cursors again.
      window?.invalidateCursorRects(for: self)
    }
    // The pointer is another app's while Bark is behind it.
    if (changed || moved) && NSApp.isActive && ownsPointer { cursor.set() }
  }
  override func resetCursorRects() {
    if passThrough { return }
    let all = visibleRect
    guard let hole, hole.intersects(all) else { return addCursorRect(all, cursor: cursor) }
    // Everywhere but the hole, where the header's own cursor shows: above, below, left and right of it.
    let around = [
      NSRect(x: all.minX, y: all.minY, width: all.width, height: hole.minY - all.minY),
      NSRect(x: all.minX, y: hole.maxY, width: all.width, height: all.maxY - hole.maxY),
      NSRect(x: all.minX, y: hole.minY, width: hole.minX - all.minX, height: hole.height),
      NSRect(x: hole.maxX, y: hole.minY, width: all.maxX - hole.maxX, height: hole.height),
    ]
    for rect in around where rect.width > 0 && rect.height > 0 { addCursorRect(rect, cursor: cursor) }
  }
  override func cursorUpdate(with event: NSEvent) {
    if NSApp.isActive && ownsPointer { cursor.set() } else { super.cursorUpdate(with: event) }
  }

  private func bits(_ mods: NSEvent.ModifierFlags) -> Int {
    (mods.contains(.command) ? 1 : 0) | (mods.contains(.shift) ? 2 : 0)
      | (mods.contains(.option) ? 4 : 0) | (mods.contains(.control) ? 8 : 0)
  }

  // System Settings › Desktop & Dock › "Double-click a window's title bar to". Filling the
  // screen is the zoom here. A Little Arc zoomed is wanted as a tab (`Host.windowShouldZoom`),
  // which it must not become when the double click only minimizes, or does nothing.
  private func titleBarDoubleClick() {
    guard let window, !window.styleMask.contains(.fullScreen) else { return }
    switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
    case "Minimize": window.miniaturize(nil)
    case "None": break
    default: window.zoom(nil)
    }
  }

  private func pointer(_ op: SurfaceOp, _ e: NSEvent) {
    let p = convert(e.locationInWindow, from: nil)
    let answer = call(op, p.x, p.y)
    if op == .move {
      show(cursor: answer)
    } else {
      if answer == 1 && op == .down {
        // AppKit follows the drag, or resizes the window, to its end: the release never comes.
        pressed = false
        if e.clickCount == 2 { titleBarDoubleClick() } else { window?.performDrag(with: e) }
        call(.up, p.x, p.y)
      }
      // A press can change the shape under a still pointer: a hand closes on what it holds.
      show(cursor: call(.cursor))
    }
    invalidate()
  }
  override func mouseMoved(with event: NSEvent) { pointer(.move, event) }
  override func mouseEntered(with event: NSEvent) { pointer(.move, event) }
  override func mouseExited(with event: NSEvent) {
    call(.leave)
    invalidate()
  }
  override func mouseDragged(with event: NSEvent) { pointer(.move, event) }
  override func mouseDown(with event: NSEvent) {
    window?.makeFirstResponder(self)
    pressed = true
    pointer(.move, event)
    pointer(.down, event)
  }
  override func mouseUp(with event: NSEvent) {
    pressed = false
    pointer(.up, event)
  }
  /// AppKit took the press for a drag of its own (a file dragged out to the Finder), and follows
  /// it to its end: the release never comes, so the press ends here, where the drag began.
  func pressTaken(at point: NSPoint) {
    guard pressed else { return }
    pressed = false
    call(.up, point.x, point.y)
    invalidate()
  }
  override func rightMouseDown(with event: NSEvent) { pointer(.rightDown, event) }
  override func rightMouseUp(with event: NSEvent) { pointer(.rightUp, event) }

  // Both axes, in points from a trackpad and in lines from a notched wheel, with where the
  // gesture is, as Rune reads a scroll for its own window: a fling's momentum begins and
  // ends like the fingers do, so a horizontal scroller keeps its axis and the edges give.
  override func scrollWheel(with event: NSEvent) {
    guard !closed else { return }
    func stage(_ phase: NSEvent.Phase) -> UInt32? {
      if !phase.isDisjoint(with: [.mayBegin, .began]) { return 1 }
      return phase.isDisjoint(with: [.ended, .cancelled]) ? nil : 2
    }
    let p = convert(event.locationInWindow, from: nil)
    let phase = stage(event.momentumPhase) ?? stage(event.phase) ?? 0
    wheelDriver(
      Int32(id), Float(p.x), Float(p.y), Float(event.scrollingDeltaX), Float(event.scrollingDeltaY),
      event.hasPreciseScrollingDeltas, phase, UInt32(bits(event.modifierFlags)))
    invalidate()
  }
  private var marked = NSRange(location: NSNotFound, length: 0)
  private var markedSelection = NSRange(location: NSNotFound, length: 0)
  private var commandKey = false

  // A composition ends before the field loses the keyboard or runs a command, as in an
  // NSTextView. Otherwise the input method carries it into the next field.
  private func endComposition() {
    guard hasMarkedText() else { return }
    unmarkText()
    inputContext?.discardMarkedText()
  }

  override func resignFirstResponder() -> Bool {
    endComposition()
    keyboard(false)
    return super.resignFirstResponder()
  }

  override func doCommand(by selector: Selector) { commandKey = true }

  // The Edit menu sends these to the first responder and never delivers the key. Left to
  // the responder chain they reach the window's own Rune view instead of this surface's
  // field, and in a window without one AppKit swallows the key.
  private func edit(_ key: String, shift: Bool = false) {
    endComposition()
    call(.key, shift ? 3 : 1, 0, key)
    invalidate()
  }
  @objc func copy(_ sender: Any?) { edit("c") }
  @objc func cut(_ sender: Any?) { edit("x") }
  @objc func undo(_ sender: Any?) { edit("z") }
  @objc func redo(_ sender: Any?) { edit("z", shift: true) }
  override func selectAll(_ sender: Any?) { edit("a") }
  @objc func paste(_ sender: Any?) {
    endComposition()
    if let text = NSPasteboard.general.string(forType: .string) { call(.paste, 0, 0, text) }
    invalidate()
  }

  // AppKit reports a function key as a private-use character and a Control combination as a
  // control code. Rune would type the first into a field, and matches Control bindings and
  // shortcuts by their letter.
  private func typed(_ event: NSEvent) -> String? {
    let text =
      event.modifierFlags.contains(.control) ? event.charactersIgnoringModifiers : event.characters
    guard let text, !text.unicodeScalars.contains(where: { (0xF700...0xF747).contains($0.value) })
    else { return nil }
    return text
  }

  override func keyDown(with event: NSEvent) {
    let mods = event.modifierFlags
    let named: [UInt16: String] = [
      36: "Enter", 76: "Enter", 53: "Escape", 51: "Backspace", 117: "Delete", 48: "Tab",
      123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp", 115: "Home",
      119: "End", 116: "PageUp", 121: "PageDown",
    ]
    // A Control combination is a key binding, except while composing, when it is the input
    // method's: Control-K and its neighbours pick the kana's script.
    let composing = hasMarkedText() && !mods.contains(.command)
    if (composing || mods.intersection([.command, .control]).isEmpty) && hasField {
      commandKey = false
      interpretKeyEvents([event])
      if !commandKey { return }
    }
    if mods.contains(.command), event.charactersIgnoringModifiers == "v" {
      paste(nil)
      return
    }
    if let key = named[event.keyCode] ?? typed(event), !key.isEmpty {
      call(.key, CGFloat(bits(mods)), 0, key)
    }
    invalidate()
  }

  // Opening a page can synchronously launch its engine process. The palette
  // only changes opacity on exit, so let Core Animation fade its last frame.
  // Keep the layer transparent until the next overlay submits a fresh frame.
  // With motion reduced the sheet still fades, as the web's does: a fade is not travel.
  private var fadingPalette = false
}

extension SurfaceView {
  private func fadePalette(_ duration: Double) {
    guard !isHidden, let layer else { return }
    fadingPalette = true
    link?.isPaused = true
    timer?.cancel()
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = layer.presentation()?.opacity ?? 1
    fade.toValue = 0
    fade.duration = duration
    fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
    fade.matchDisplay(window?.screen)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.opacity = 0
    layer.add(fade, forKey: "paletteExit")
    CATransaction.commit()
  }

  func receive(_ op: String, _ cmd: Object) {
    switch op {
    case "bounds": frame = cmd.rect
    case "visible":
      isHidden = cmd["value"] as? Bool == false
      WindowTree.changed(window)
      if isHidden {
        link?.isPaused = true
        timer?.cancel()
        restSoon()
      }
    case "focus": window?.makeFirstResponder(self)
    case "control":
      guard let action = cmd["action"] as? String else { return }
      if action == "introSound" {
        intro.sound(cmd["data"] as? String ?? "")
        return
      }
      if action == "measure" {
        if Self.smoke,
          let name = cmd["data"] as? String
        {
          timing?.finish()
          timing = FrameTiming(name, hz: window?.screen?.maximumFramesPerSecond ?? 0)
        }
        return
      }
      if action == "introPhase" {
        let phase = cmd["data"] as? String ?? ""
        if Self.smoke {
          timing?.finish()
          timing =
            phase.isEmpty
            ? nil : FrameTiming(phase, hz: window?.screen?.maximumFramesPerSecond ?? 0)
        }
        intro.phase(
          phase, on: metal, replay: cmd["replay"] as? Bool == true,
          onboarding: cmd["onboarding"] as? Bool == true, window: window,
          duration: cmd["duration"] as? Double ?? 0.8)
        return
      }
      // What a live part of the document comes to say (a find count, a failed send), spoken as
      // the toast's words are: a reader need not have asked for this surface's tree to hear it,
      // and the tree keeps quiet about its live parts (`a11y.rs`).
      if action == "announce" || action == "alert" {
        guard let window, let words = cmd["data"] as? String else { return }
        let priority: NSAccessibilityPriorityLevel = action == "alert" ? .high : .medium
        NSAccessibility.post(
          element: window, notification: .announcementRequested,
          userInfo: [.announcement: words, .priority: priority.rawValue])
        return
      }
      if action == "hitTest" {
        passThrough = cmd["data"] as? String == "pass"
        let edges = (cmd["hole"] as? [Double]) ?? []
        hole = edges.count == 4 ? NSRect(x: edges[0], y: edges[1], width: edges[2], height: edges[3]) : nil
        WindowTree.changed(window)
        window?.invalidateCursorRects(for: self)
        if !passThrough {
          let wasFading = fadingPalette
          fadingPalette = false
          if wasFading || metal.resting || layer?.opacity == 0 { invalidate() }
        } else {
          if let duration = cmd["duration"] as? Double { fadePalette(duration) }
          restSoon()
        }
        return
      }
      if Self.smoke && action == "testCompose" {
        let missing = NSRange(location: NSNotFound, length: 0)
        setMarkedText("かな", selectedRange: NSRange(location: 2, length: 0), replacementRange: missing)
        return
      }
      if Self.smoke && action == "testCommit" {
        guard hasMarkedText() else { return }
        insertText("仮名🌲", replacementRange: markedRange())
        return
      }
      // Synthetic pointer input may arrive in the same pipe batch as its target.
      if action == "click" || action == "step" {
        guard Self.smoke else { return }
      }
      if let op = SurfaceOp(control: action) {
        call(op, 0, 0, cmd["data"] as? String ?? "")
      }
    case "dispose":
      dispose()
      surfaces.removeValue(forKey: id)
      return
    default: return
    }
    invalidate()
  }
}

@available(macOS 14.0, *)
extension SurfaceView: CAMetalDisplayLinkDelegate {
  func metalDisplayLink(_ link: CAMetalDisplayLink, needsUpdate update: CAMetalDisplayLink.Update) {
    guard !closed, link === self.link, !link.isPaused else { return }
    ticked = CACurrentMediaTime()
    guard !pending else { return }
    let drawable = update.drawable
    // A resize can race with a drawable already queued at the previous size.
    guard drawable.texture.width == Int(metal.drawableSize.width),
      drawable.texture.height == Int(metal.drawableSize.height)
    else { return }
    metal.scheduled = drawable
    defer { metal.scheduled = nil }
    drawFrame(target: update.targetPresentationTimestamp)
  }
}

extension SurfaceView: NSTextInputClient {
  private func plain(_ value: Any) -> String {
    (value as? NSAttributedString)?.string ?? (value as? String ?? "")
  }
  private func replace(_ range: NSRange) {
    if range.location != NSNotFound && range != marked {
      call(.replace, CGFloat(range.location), CGFloat(NSMaxRange(range)))
    }
  }
  func insertText(_ value: Any, replacementRange range: NSRange) {
    let text = plain(value)
    replace(range)
    if hasMarkedText() || range.location != NSNotFound {
      call(.commit, 0, 0, text)
    } else {
      call(.key, 0, 0, text)
    }
    marked = NSRange(location: NSNotFound, length: 0)
    invalidate()
  }
  func setMarkedText(
    _ value: Any, selectedRange selection: NSRange, replacementRange range: NSRange
  ) {
    let text = plain(value)
    replace(range)
    let start =
      range.location != NSNotFound
      ? range.location : (hasMarkedText() ? marked.location : selectedRange().location)
    marked = NSRange(location: text.isEmpty ? NSNotFound : start, length: text.utf16.count)
    let offset =
      selection.location == NSNotFound ? marked.length : min(selection.location, marked.length)
    let length = min(selection.length, marked.length - offset)
    markedSelection = NSRange(location: start + offset, length: length)
    call(.mark, CGFloat(offset), CGFloat(offset + length), text)
    invalidate()
  }
  func unmarkText() {
    guard hasMarkedText() else { return }
    marked = NSRange(location: NSNotFound, length: 0)
    call(.unmark)
    invalidate()
  }
  func hasMarkedText() -> Bool { marked.length > 0 }
  func markedRange() -> NSRange { marked }
  func selectedRange() -> NSRange {
    if hasMarkedText() { return markedSelection }
    if closed { return NSRange(location: 0, length: 0) }
    var start: Int32 = 0
    var end: Int32 = 0
    _ = textStateDriver(Int32(id), nil, nil, nil, &start, &end)
    return NSRange(location: Int(start), length: max(0, Int(end) - Int(start)))
  }
  func validAttributesForMarkedText() -> [NSAttributedString.Key] { [] }
  func attributedSubstring(forProposedRange range: NSRange, actualRange: NSRangePointer?)
    -> NSAttributedString?
  { nil }
  func characterIndex(for point: NSPoint) -> Int { NSNotFound }
  func firstRect(forCharacterRange range: NSRange, actualRange: NSRangePointer?) -> NSRect {
    actualRange?.pointee = NSRange(location: selectedRange().location, length: 0)
    if closed { return .zero }
    var x: Float = 0
    var y: Float = 0
    var height: Float = 0
    _ = textStateDriver(Int32(id), &x, &y, &height, nil, nil)
    let rect = NSRect(x: CGFloat(x), y: CGFloat(y), width: 1, height: max(14, CGFloat(height)))
    return window?.convertToScreen(convert(rect, to: nil)) ?? .zero
  }
}

extension SurfaceView: FileDragView, TextEditingSurface {
  var hasField: Bool { !closed && textStateDriver(Int32(id), nil, nil, nil, nil, nil) }
}
