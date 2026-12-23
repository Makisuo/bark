import AppKit
import BarkHost

// Leave the Rune window and its delegate in place. A page only takes input inside its bounds.
private final class Pages: NSView {
  override var isFlipped: Bool { true }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    publishAppearance()
  }

  func publishAppearance() {
    let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    writeLine(dark ? "appearance Dark" : "appearance Light")
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    // Where the floating sidebar covers the pages, the pointer goes past those cut for it to what is over
    // them (the overlay, a popup left whole) or to Rune's view under them, which draws the sidebar there.
    if let cover = FloatingCover.box, cover.path.contains(convert(point, from: superview)) {
      for view in subviews.reversed() where !FloatingCover.isCut(view) && !view.isHidden {
        if let hit = view.hitTest(convert(point, from: superview)) { return hit }
      }
      return nil
    }
    let hit = super.hitTest(point)
    return hit === self ? nil : hit
  }

  // A page out of the stack takes no hole with it: it may come back where the sidebar isn't.
  override func willRemoveSubview(_ subview: NSView) {
    super.willRemoveSubview(subview)
    FloatingCover.uncut(subview)
  }
}

/// Where the hidden sidebar floats over the pages (`floating-sidebar.ts`), in the stack's points from its
/// top left. Each page has that much cut out of it, so Rune's view under it shows the sidebar it draws there
/// (an idea of xHeaven's, bark#34), and the pointer there goes to the sidebar. A shadow, Arc's soft edge and
/// no rim, lies on the pages round it.
enum FloatingCover {
  struct Box {
    let rect: CGRect
    let radius: CGFloat
    /// Pages over the sidebar left whole: an extension's popup opened from it.
    let whole: [CGRect]
    let path: CGPath

    init(rect: CGRect, radius: CGFloat, whole: [CGRect]) {
      self.rect = rect
      // No wider than the box allows, which CGPath requires of its corners.
      self.radius = max(0, min(radius, rect.width / 2, rect.height / 2))
      self.whole = whole
      // Rune draws the sidebar's corners as the web's squircle.
      path = squirclePath(rect, radius: self.radius)
    }
  }
  static var box: Box?
  /// The mask's name, so one of the page's own is left alone.
  private static let name = "bark-floating-sidebar"

  static func set(_ cover: Object?) {
    let rect = { (o: Object) in CGRect(x: o.number("x"), y: o.number("y"), width: o.number("width"), height: o.number("height")) }
    box = cover.map {
      Box(rect: rect($0), radius: $0.number("radius"), whole: ($0["whole"] as? [Object] ?? []).map(rect))
    }
    apply()
  }

  /// Cuts the cover out of every page in the stack, or puts each back whole; and lays the shadow round it.
  static func apply() {
    apply(to: content)
    shadow.show(box)
  }

  fileprivate static func apply(to stack: NSView) {
    for view in stack.subviews where isPageView(view) { cut(view, in: stack) }
  }

  /// Whether `view` is a page with the sidebar cut out of it.
  static func isCut(_ view: NSView) -> Bool { view.layer?.mask?.name == name }

  /// Puts `view` back whole, if the sidebar was cut out of it.
  static func uncut(_ view: NSView) {
    if isCut(view) { view.layer?.mask = nil }
  }

  private static func cut(_ page: NSView, in stack: NSView) {
    guard let layer = page.layer else { return }
    let frame = page.convert(page.bounds, to: stack)
    let whole = box?.whole.contains { abs($0.minX - frame.minX) < 1 && abs($0.minY - frame.minY) < 1
      && abs($0.width - frame.width) < 1 && abs($0.height - frame.height) < 1 } ?? false
    guard let box, !whole, frame.intersects(box.rect) else {
      if layer.mask?.name == name { layer.mask = nil }
      return
    }
    let hole = page.convert(box.rect, from: stack)
    let path = CGMutablePath()
    path.addRect(layer.bounds)
    path.addPath(squirclePath(hole, radius: box.radius))
    let mask = layer.mask as? CAShapeLayer ?? CAShapeLayer()
    mask.name = name
    mask.fillRule = .evenOdd
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    mask.frame = layer.bounds
    mask.path = path
    if layer.mask !== mask { layer.mask = mask }
    CATransaction.commit()
  }
}

/// The floating sidebar's edge on the pages: Arc's, the sidebar grown 5 pt casting a shadow 3 pt soft at
/// 0.07, with no offset, and none of it over the sidebar. Over the stack, as the toast is, and never pressed.
private final class FloatingShadow: NSView {
  private let caster = CAShapeLayer()
  private let clip = CAShapeLayer()
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func isAccessibilityElement() -> Bool { false }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    caster.fillColor = nil
    caster.shadowColor = NSColor.black.cgColor
    caster.shadowOpacity = 0.07
    caster.shadowRadius = 3
    caster.shadowOffset = .zero
    clip.fillRule = .evenOdd
    caster.mask = clip
    layer?.addSublayer(caster)
    isHidden = true
  }
  required init?(coder: NSCoder) { nil }

  func show(_ box: FloatingCover.Box?) {
    guard let box, let parent = superview else {
      isHidden = true
      return
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    frame = parent.bounds
    caster.frame = bounds
    clip.frame = bounds
    let grown = box.rect.insetBy(dx: -5, dy: -5)
    let corner = min(box.radius + 5, grown.width / 2, grown.height / 2)
    caster.shadowPath = squirclePath(grown, radius: corner)
    let outside = CGMutablePath()
    outside.addRect(bounds)
    outside.addPath(box.path)
    clip.path = outside
    CATransaction.commit()
    isHidden = false
  }
}

// Bind to the window's display, including external displays. A generation
// rejects ticks already in the pipe when a second toggle reverses the slide.
private final class SidebarClock: NSObject {
  private var stop: (() -> Void)?
  private var start: CFTimeInterval = 0
  private var duration: CFTimeInterval = 0
  private var generation = 0

  func run(_ cmd: Object) {
    stop?()
    stop = nil
    duration = cmd.number("duration") / 1000
    guard duration > 0 else { return }
    generation = cmd["generation"] as? Int ?? 0
    start = CACurrentMediaTime()
    // A covered window may stop receiving ticks midway through the slide.
    // Finish it once, so the next exposure starts at the saved layout.
    let token = generation
    DispatchQueue.main.asyncAfter(deadline: .now() + duration + 0.02) { [weak self] in
      guard let self, self.generation == token, self.stop != nil else { return }
      self.frame()
    }
    let hz = Float(max(1, content.window?.screen?.maximumFramesPerSecond ?? 60))
    if #available(macOS 14.0, *) {
      let link = content.displayLink(target: self, selector: #selector(frame))
      link.preferredFrameRateRange = CAFrameRateRange(
        minimum: min(60, hz), maximum: hz, preferred: hz)
      link.add(to: .main, forMode: .common)
      stop = { link.invalidate() }
    } else {
      let timer = Timer(timeInterval: 1 / Double(hz), repeats: true) { [weak self] _ in
        self?.frame()
      }
      RunLoop.main.add(timer, forMode: .common)
      stop = { timer.invalidate() }
    }
  }

  @objc private func frame() {
    let fraction = min(1, (CACurrentMediaTime() - start) / duration)
    writeLine("sidebar-frame \(generation) \(fraction)")
    if fraction >= 1 {
      stop?()
      stop = nil
    }
  }
}

public typealias RuneCaptureCallback =
  @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<UInt8>?, Int, UInt32, UInt32, Bool) -> Void
public typealias RuneCapture =
  @convention(c) (UnsafeMutableRawPointer?, RuneCaptureCallback) -> Void

private let sidebarGlass = {
  let glass = PanelGlass()
  glass.redraw = { _ = driver(0, nil, SurfaceOp.frame.rawValue, 0, 0, 0, nil) }
  return glass
}()

private func panelGlass(_ id: Int32) -> PanelGlass? {
  id == 0 ? sidebarGlass : surfaces[Int(id)]?.glass
}

@_cdecl("bark_underlay")
public func acquireUnderlay(
  _ id: Int32, _ key: UInt64, _ device: UnsafeRawPointer, _ width: UInt32, _ height: UInt32, _ srgb: Bool
) -> UnsafeMutableRawPointer? {
  let size = CGSize(width: CGFloat(width), height: CGFloat(height))
  guard let gpu = Unmanaged<AnyObject>.fromOpaque(device).takeUnretainedValue() as? MTLDevice,
    let texture = panelGlass(id)?.acquire(key: key, device: gpu, size: size, srgb: srgb)
  else { return nil }
  return Unmanaged.passRetained(texture as AnyObject).toOpaque()
}

@_cdecl("bark_underlay_fence")
public func underlayFence(
  _ id: Int32, _ device: UnsafeRawPointer, _ value: UnsafeMutablePointer<UInt64>
) -> UnsafeRawPointer? {
  let transaction = id != 0 && surfaces[Int(id)]?.presentsWithTransaction == true
  guard let gpu = Unmanaged<AnyObject>.fromOpaque(device).takeUnretainedValue() as? MTLDevice,
    let fence = panelGlass(id)?.nextFence(device: gpu, transaction: transaction)
  else { return nil }
  value.pointee = fence.value
  return UnsafeRawPointer(Unmanaged.passUnretained(fence.event as AnyObject).toOpaque())
}

/// For `cargo test`: the window's latest frame with underlays, once the GPU says that it has drawn them, or 0.
@_cdecl("bark_fence_check")
public func fenceCheck() -> UInt64 { sidebarGlass.underlaysDrawn(within: 10_000) ? sidebarGlass.fence ?? 0 : 0 }

// Rune reports its presented rect in points, including the scale and offset during a transition.
@_cdecl("bark_glass")
public func presentGlass(
  _ id: Int32, _ key: UInt64, _ x: Float, _ y: Float, _ width: Float, _ height: Float, _ radius: Float,
  _ alpha: Float, _ dark: Bool
) {
  let surface = surfaces[Int(id)]
  guard let parent = id == 0 ? content.superview : surface else { return }
  let frame = NSRect(x: CGFloat(x), y: CGFloat(y), width: CGFloat(width), height: CGFloat(height))
  CATransaction.begin()
  CATransaction.setDisableActions(true)
  let glass = surface?.glass ?? sidebarGlass
  glass.show(
    in: parent, key: key, frame: frame, radius: CGFloat(radius), alpha: CGFloat(alpha), dark: dark, shell: id == 0
  )
  CATransaction.commit()
}

/// An agent's orb, after each frame that drew the window (`orb.rs`): its ball and what it is cut to, each
/// as x, y, width and height. An empty ball when it has gone.
@_cdecl("bark_orb")
public func presentOrb(
  _ key: UInt64, _ ball: UnsafePointer<Float>, _ cut: UnsafePointer<Float>, _ alpha: Float, _ size: Float,
  _ accent: UInt32, _ light: Bool
) {
  func rect(_ from: UnsafePointer<Float>) -> CGRect {
    CGRect(x: CGFloat(from[0]), y: CGFloat(from[1]), width: CGFloat(from[2]), height: CGFloat(from[3]))
  }
  CATransaction.begin()
  CATransaction.setDisableActions(true)
  orbStage.show(
    key, box: rect(ball), cut: rect(cut), alpha: CGFloat(alpha), size: CGFloat(size), accent: accent, light: light)
  CATransaction.commit()
}

private let orbStage = OrbStage(frame: .zero)
private let sidebarClock = SidebarClock()
private var pointerRelay: PointerRelay?
private var captureDriver: RuneCapture?
private let content = Pages()
private let toast = ToastSurface(frame: .zero)
private let shadow = FloatingShadow(frame: .zero)
private let linkPreview = LinkPreviewSurface(frame: .zero)
// Accessibility traversal stops at a page, whose engine supplies its own tree.
var isPageView: (NSView) -> Bool = { _ in false }

public func attach(
  _ pointer: UnsafeMutableRawPointer, _ render: RuneDriver, _ wheel: RuneWheel,
  _ textState: RuneTextState, _ read: RuneReader, _ capture: RuneCapture,
  isPage: @escaping (NSView) -> Bool
) -> any RendererHost {
  isPageView = isPage
  driver = render
  wheelDriver = wheel
  textStateDriver = textState
  reader = read
  captureDriver = capture
  let parent = Unmanaged<NSView>.fromOpaque(pointer).takeUnretainedValue()
  content.frame = parent.bounds
  content.autoresizingMask = [.width, .height]
  orbStage.frame = parent.bounds
  parent.addSubview(orbStage)
  parent.addSubview(content)
  toast.surface = content
  parent.addSubview(shadow)
  linkPreview.surface = content
  // Under the toast, which says what was just done over whatever link is under the pointer.
  parent.addSubview(linkPreview)
  parent.addSubview(toast)
  WindowTree.install(shell: parent, stack: content, toast: toast)
  // Rune's view hears the pointer whoever has the keyboard and whichever window is key (`Pointer.swift`).
  pointerRelay = PointerRelay.install(on: parent)
  content.publishAppearance()
  func publishDisplayOptions() {
    _ = driver(0, nil, SurfaceOp.motion.rawValue, 0, PanelGlass.enabled ? 1 : 0, 0, nil)
    toast.updateDisplayOptions()
    linkPreview.updateDisplayOptions()
    surfaces.values.forEach { $0.updateMotion() }
    orbStage.updateMotion()
    let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    writeLine("motion \(reduced ? "reduce" : "full")")
  }
  publishDisplayOptions()
  _ = NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main
  ) { _ in publishDisplayOptions() }
  return RuneRenderer()
}

/// The window drew a frame (`on_frame_drawn` in `main.rs`), on the main thread.
@_cdecl("bark_window_drew")
public func windowDrew() {
  guard let root = content.superview?.layer else { return }
  // Rune's layer is the view's, or fills it from inside.
  let layers = [root] + (root.sublayers ?? [])
  if let metal = layers.lazy.compactMap({ $0 as? CAMetalLayer }).first { WindowRest.drew(metal) }
}

private final class UiCaptureBox {
  let done: (CGImage?) -> Void
  init(_ done: @escaping (CGImage?) -> Void) { self.done = done }
}

private let uiCaptureDone: RuneCaptureCallback = { context, bytes, count, width, height, bgra in
  guard let context else { return }
  let box = Unmanaged<UiCaptureBox>.fromOpaque(context).takeRetainedValue()
  let w = Int(width)
  let h = Int(height)
  var image: CGImage?
  if let bytes, w > 0, h > 0, count == w * h * 4,
    let space = CGColorSpace(name: CGColorSpace.sRGB),
    let provider = CGDataProvider(data: Data(bytes: bytes, count: count) as CFData)
  {
    let info: CGBitmapInfo =
      bgra
      ? CGBitmapInfo(
        rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
      : CGBitmapInfo(
        rawValue: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
    image = CGImage(
      width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4, space: space,
      bitmapInfo: info, provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
  }
  DispatchQueue.main.async { box.done(image) }
}

private struct RuneRenderer: RendererHost {
  var container: NSView { content }
  func surface(_ id: Int) -> (any FileDragView)? { surfaces[id] }
  func captureUi(_ done: @escaping (CGImage?) -> Void) {
    guard let captureDriver else { return done(nil) }
    captureDriver(Unmanaged.passRetained(UiCaptureBox(done)).toOpaque(), uiCaptureDone)
  }
  func stackChanged(_ window: NSWindow?) {
    WindowTree.changed(window)
    FloatingCover.apply()
  }
  func layoutChanged() {
    toast.place()
    linkPreview.place()
    FloatingCover.apply()
  }

  func receive(_ op: String, _ id: Int, _ cmd: Object, _ window: NSWindow) {
    switch op {
    case "sidebarClock": sidebarClock.run(cmd)
    case "floatingSidebar": FloatingCover.set(cmd["cover"] as? Object)
    case "surface": surfaces[id] = SurfaceView(id)
    case "toast":
      toast.update(cmd)
      if smokeRun {
        writeLine("toast \(toast.probe())")
      }
    case "linkPreview":
      linkPreview.update(cmd)
    case "focusShell": window.makeFirstResponder(content.superview)
    case "testHover": testHover(cmd, window)
    case "testGlass": testGlass(cmd)
    case "axRead", "axAct": _ = smokeReader(op, cmd, window)
    default:
      surfaces[id]?.receive(op, cmd)
    }
  }
}

// Deliver the smoke test through AppKit so a web surface covering the sidebar fails the test.
@_cdecl("bark_click")
public func click(_ id: Int32, _ x: Float, _ y: Float) {
  guard smokeRun else { return }
  DispatchQueue.main.async {
    guard let view: NSView = id == 0 ? content : surfaces[Int(id)], let window = view.window else {
      return
    }
    let location = view.convert(NSPoint(x: CGFloat(x), y: CGFloat(y)), to: nil)
    // Bark not the active app (a headless run is never): AppKit takes a press on its window only to bring
    // it in front, unless the view under it takes a first one. The view AppKit's hit test finds there has
    // the press then, so a web surface covering the sidebar still takes it and fails the test.
    let root = window.contentView
    let hit =
      NSApp.isActive
      ? nil : root.flatMap { $0.hitTest($0.superview?.convert(location, from: nil) ?? location) }
    for type: NSEvent.EventType in [.leftMouseDown, .leftMouseUp] {
      if let event = NSEvent.mouseEvent(
        with: type, location: location, modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, eventNumber: 1, clickCount: 1, pressure: 1)
      {
        guard let hit else {
          window.sendEvent(event)
          continue
        }
        if type == .leftMouseDown { hit.mouseDown(with: event) } else { hit.mouseUp(with: event) }
      }
    }
  }
}

/// The smoke run's pointer moved over Rune's view to `x` `y`, or `out` of the window, as AppKit moves a
/// person's: the relay's tracking area hears every move and exit, and AppKit itself gives a move to the
/// key window's first responder only. Rune's view holds the keyboard meanwhile, and the window is taken
/// for one that is not key, as whenever a popup, a panel or another app is in front. Says whether Rune's
/// view heard it, so that what it draws under the pointer follows the pointer.
/// How often the smoke run's window has shown what its panels lie over. With `redraw` it is first asked for a
/// frame, as when a late one is done. Answered as a reader's question is.
private func testGlass(_ cmd: Object) {
  guard smokeRun else { return }
  if cmd["redraw"] as? Bool == true { sidebarGlass.redraw() }
  writeLine("ax \(cmd["serial"] as? Int ?? 0) {\"enabled\":\(PanelGlass.enabled),\"shown\":\(sidebarGlass.shown)}")
}

private func testHover(_ cmd: Object, _ window: NSWindow) {
  guard smokeRun, let relay = pointerRelay,
    let shell = content.superview
  else { return }
  let out = cmd["out"] as? Bool ?? false
  let location = shell.convert(NSPoint(x: cmd.number("x"), y: cmd.number("y")), to: nil)
  let time = ProcessInfo.processInfo.systemUptime
  let event =
    out
    ? NSEvent.enterExitEvent(
      with: .mouseExited, location: location, modifierFlags: [], timestamp: time,
      windowNumber: window.windowNumber, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil)
    : NSEvent.mouseEvent(
      with: .mouseMoved, location: location, modifierFlags: [], timestamp: time,
      windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0)
  guard let event else { return }
  let held = window.firstResponder
  if held !== shell { window.makeFirstResponder(shell) }
  // Another window is key, so AppKit gives Rune's view nothing itself: only the relay can.
  relay.isKey = { _ in false }
  if out { relay.mouseExited(with: event) } else { relay.mouseMoved(with: event) }
  relay.isKey = { $0.isKeyWindow }
  let heard = relay.relayed === event
  if held !== shell { window.makeFirstResponder(held) }
  writeLine("hovered \(heard ? "heard" : "missed")")
}

/// For `cargo test`: where the floating sidebar covers a stack of pages, a press goes past the pages cut for
/// it to Rune's view under them, or to what lies over them (a surface, a popup left whole); elsewhere to the
/// page. A page out of the stack, or with the sidebar gone, is whole again. 0 when every case holds.
@_cdecl("bark_floating_check")
public func floatingCheck() -> Int32 {
  final class Flipped: NSView { override var isFlipped: Bool { true } }
  let parent = Flipped(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
  let stack = Pages(frame: parent.bounds)
  parent.addSubview(stack)
  let page = NSView(frame: stack.bounds)
  // An extension's popup opened from the sidebar, over it, and a surface over the pages.
  let popup = NSView(frame: NSRect(x: 40, y: 100, width: 120, height: 160))
  let surface = NSView(frame: NSRect(x: 60, y: 400, width: 80, height: 40))
  for view in [page, popup, surface] {
    view.wantsLayer = true
    stack.addSubview(view)
  }
  let savedPage = isPageView
  let savedBox = FloatingCover.box
  defer {
    isPageView = savedPage
    FloatingCover.box = savedBox
  }
  isPageView = { $0 === page || $0 === popup }
  let cover = FloatingCover.Box(
    rect: CGRect(x: 5, y: 5, width: 264, height: 590), radius: 12, whole: [popup.frame])
  FloatingCover.box = cover
  FloatingCover.apply(to: stack)
  let hit = { (x: CGFloat, y: CGFloat) in stack.hitTest(NSPoint(x: x, y: y)) }
  let cases: [(Bool, Int32)] = [
    (FloatingCover.isCut(page), 1),
    (!FloatingCover.isCut(popup), 2),
    (!FloatingCover.isCut(surface), 3),
    // Over the sidebar: Rune's view, under the page.
    (hit(150, 300) == nil, 4),
    (hit(268, 300) == nil, 5),
    // The popup over it, left whole, and the surface over the pages.
    (hit(50, 150) === popup, 6),
    (hit(70, 410) === surface, 7),
    // Past the sidebar, and outside its rounded corner.
    (hit(400, 300) === page, 8),
    (hit(270, 300) === page, 9),
    (hit(6, 6) === page, 10),
  ]
  if let failed = cases.first(where: { !$0.0 }) { return failed.1 }
  popup.isHidden = true
  if hit(50, 150) != nil { return 11 }
  popup.isHidden = false
  // The sidebar gone: the page is whole, and has the press.
  FloatingCover.box = nil
  FloatingCover.apply(to: stack)
  if FloatingCover.isCut(page) || hit(150, 300) !== page { return 12 }
  // Out of the stack, a page takes no hole with it.
  FloatingCover.box = cover
  FloatingCover.apply(to: stack)
  page.removeFromSuperview()
  return FloatingCover.isCut(page) ? 13 : 0
}
