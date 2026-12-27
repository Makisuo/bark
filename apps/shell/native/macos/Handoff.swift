import AppKit
import ImageIO
import QuartzCore

// Restart to Update without a gap on screen. The Bark being replaced keeps its window's last frame and
// where it was (`capture`), and a stand-in shows that frame (`bark_hold`, its own process of the old app's
// `Bark`) as the old one quits. Meanwhile the stand-in has already swapped the apps and opened the new Bark
// (`Restart`), which starts behind it and waits only for the profile. The new Bark opens its window in the
// same position, and the stand-in fades out over it as soon as it has drawn its shell. The status shows
// only when that takes longer than `statusAfter`.
// The folder the shell names (`BARK_HANDOFF`) contains `opening` once the new Bark is on its way,
// `frame.tiff` and `handoff.json`, and `held`, the stand-in's process ID once its window is up. Without the
// folder a new Bark still waiting for the profile goes again: the restart was called off.
//
// On macOS 15+, `CGWindowListCreateImage` returns `nil` without Screen Recording permission even for this
// process's own window. When it does, `capture` composites the window in-process from Rune's own Metal
// frame, each visible page's engine snapshot (Chromium DevTools / WebKit `takeSnapshot`), and the window's
// traffic lights — requiring no Screen Recording permission.

// `CGWindowListCreateImage` is ScreenCaptureKit's to do from macOS 15's SDK on, which needs the person's
// leave to record the screen even for a window of this app's own. This function needs none for a window of
// the process's own, so it is looked up as the capture runs, as the private ones `OwnApp.swift` uses are:
// should macOS drop it, the update restarts as it did before.
private typealias WindowImage = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?

private func windowImage(_ number: CGWindowID) -> CGImage? {
  guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else {
    return nil
  }
  let create = unsafeBitCast(symbol, to: WindowImage.self)
  return create(
    .null, CGWindowListOption.optionIncludingWindow.rawValue, number,
    CGWindowImageOption([.boundsIgnoreFraming, .bestResolution]).rawValue
  )?.takeRetainedValue()
}

/// Placement is all the new process needs. Older versions also saved a ripple origin.
struct Handed {
  let frame: NSRect
  let fullScreen: Bool
  let at: TimeInterval
  /// The menu bar's titles, which stay in it while the stand-in is the active app.
  let menus: [String]

  static let freshFor: TimeInterval = 120

  init?(_ dir: String) {
    let folder = URL(fileURLWithPath: dir)
    guard
      let data = try? Data(contentsOf: folder.appendingPathComponent("handoff.json")),
      let saved = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let frame = saved["frame"] as? [Double], frame.count == 4,
      let at = saved["at"] as? Double,
      Date().timeIntervalSince1970 - at < Handed.freshFor
    else { return nil }
    self.frame = NSRect(x: frame[0], y: frame[1], width: frame[2], height: frame[3])
    self.fullScreen = saved["fullScreen"] as? Bool ?? false
    self.at = at
    self.menus = saved["menus"] as? [String] ?? []
  }
}

private func statusText(_ message: String) -> NSAttributedString {
  NSAttributedString(
    string: message,
    attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .medium), .foregroundColor: NSColor.white])
}

/// A restart quicker than this shows no status at all: the window only holds still for a moment.
private let statusAfter: TimeInterval = 0.5

/// Shows after `delay`, by Core Animation's clock: neither process has to be on time for it.
/// Keep motion in Core Animation so neither a busy renderer nor a cold start can pause it.
private func updateStatus(
  reducedMotion: Bool, scale: CGFloat, delay: TimeInterval
) -> CALayer {
  let pill = CALayer()
  let label = CATextLayer()
  let text = statusText("Updating Bark…")
  let size = text.size()
  let inset: CGFloat = reducedMotion ? 16 : 38
  pill.bounds = CGRect(x: 0, y: 0, width: inset + ceil(size.width) + 16, height: 38)
  pill.cornerRadius = 19
  pill.backgroundColor = CGColor(gray: 0.12, alpha: 0.96)
  pill.borderColor = CGColor(gray: 1, alpha: 0.18)
  pill.borderWidth = 1 / scale
  pill.shadowOpacity = 0.2
  pill.shadowRadius = 8
  pill.shadowOffset = CGSize(width: 0, height: -2)
  label.alignmentMode = .center
  label.contentsScale = scale
  label.string = text
  label.frame = CGRect(x: inset, y: floor((38 - size.height) / 2), width: ceil(size.width), height: ceil(size.height))
  pill.addSublayer(label)
  if !reducedMotion {
    let ring = CAShapeLayer()
    ring.frame = CGRect(x: 15, y: 12, width: 14, height: 14)
    ring.path = CGPath(ellipseIn: ring.bounds.insetBy(dx: 1, dy: 1), transform: nil)
    ring.fillColor = nil
    ring.strokeColor = CGColor(gray: 1, alpha: 0.95)
    ring.strokeEnd = 0.72
    ring.lineCap = .round
    ring.lineWidth = 1.8
    let spin = CABasicAnimation(keyPath: "transform.rotation")
    // Core Animation's media clock is shared by the old window and the stand-in. Anchor both
    // rotations to the same epoch so spawning the stand-in never resets the spinner.
    spin.beginTime = 1
    spin.fromValue = 0
    spin.toValue = -2 * Double.pi
    spin.duration = 0.85
    spin.repeatCount = .infinity
    ring.add(spin, forKey: "spin")
    pill.addSublayer(ring)
  }
  if delay > 0 {
    let appear = CABasicAnimation(keyPath: "opacity")
    appear.fromValue = 0
    appear.toValue = 1
    appear.beginTime = CACurrentMediaTime() + delay
    appear.duration = reducedMotion ? 0.001 : 0.15
    appear.fillMode = .backwards
    pill.add(appear, forKey: "appear")
  }
  return pill
}

private final class UpdateCover: NSView {
  init?(_ handed: Handed, dir: String, reducedMotion: Bool) {
    let file = URL(fileURLWithPath: dir).appendingPathComponent("frame.tiff")
    guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { return nil }
    super.init(frame: NSRect(origin: .zero, size: handed.frame.size))
    let scale = max(1, CGFloat(image.width) / max(1, bounds.width))
    let background = CALayer()
    background.contents = image
    background.contentsScale = scale
    let status = updateStatus(
      reducedMotion: reducedMotion, scale: scale,
      delay: handed.at + statusAfter - Date().timeIntervalSince1970)
    status.position = CGPoint(x: bounds.midX.rounded(), y: bounds.midY.rounded())
    background.addSublayer(status)
    layer = background
    wantsLayer = true
  }

  required init?(coder: NSCoder) { nil }
}

/// The stand-in's window. Borderless, it would refuse the keyboard, which then went to another app.
private final class CoverWindow: NSWindow {
  override var canBecomeKey: Bool { true }
}

private final class CoveringState {
  let dir: String
  let window: NSWindow
  /// Where the old window was, once the old Bark has said: this one may be up before then.
  var handed: Handed?
  var ready = false
  var pendingReveal = false
  var fullScreenObserver: NSObjectProtocol?

  init(dir: String, window: NSWindow) {
    self.dir = dir
    self.window = window
  }

  func place() {
    guard handed == nil, let found = Handed(dir) else { return }
    handed = found
    window.setFrame(found.frame, display: false)
  }
}

/// Swaps the apps and opens the new one, from the old Bark's stand-in. It begins as the restart is asked for,
/// so the new Bark starts while the old one saves and quits, and waits for the profile itself. Until the quit
/// goes ahead (`commit`) a question may still call it off (`cancel`), which puts everything back. However it
/// ends, a Bark runs. One serial queue does it all, so what is asked while a step runs waits for it.
final class Restart {
  private let queue = DispatchQueue(label: "dev.bark.browser.restart", qos: .userInitiated)
  private let app: String
  private let next: String
  private let dir: String
  private let parent: pid_t
  private let opener: URL
  private var swapped = false
  private var opened = false
  private var settled = false

  /// `next` is the verified app the shell prepared, beside `dir` in Bark's caches, and nothing else.
  init?(app: String, next: String, dir: String, parent: pid_t, opener: URL = URL(fileURLWithPath: "/usr/bin/open")) {
    // The kernel's paths, with the /private prefix macOS hides for /tmp, to compare processes' with.
    guard let app = Restart.real(app), let next = Restart.real(next), let dir = Restart.real(dir),
      app.hasSuffix(".app"), next.hasSuffix("/Bark.app"),
      next.hasPrefix(URL(fileURLWithPath: dir).deletingLastPathComponent().path + "/Updates/Bark-")
    else { return nil }
    (self.app, self.next, self.dir, self.parent, self.opener) = (app, next, dir, parent, opener)
  }

  private static func real(_ path: String) -> String? {
    guard let found = realpath(path, nil) else { return nil }
    defer { free(found) }
    return String(cString: found)
  }

  func begin() {
    queue.async { [self] in
      guard FileManager.default.isExecutableFile(atPath: next + "/Contents/Resources/app/bark-shell"),
        swap()
      else { return }
      swapped = true
      FileManager.default.createFile(atPath: dir + "/opening", contents: nil)
      opened = open(["-n", "-g"])
    }
  }

  /// The old Bark is quitting. The old app, now where the new one was, goes once nothing runs from it.
  func commit() {
    queue.async { [self] in
      guard !settled else { return }
      settled = true
      while kill(parent, 0) == 0 { Thread.sleep(forTimeInterval: 0.01) }
      if opened {
        if wait(10, { !processes(in: next).isEmpty }) { try? FileManager.default.removeItem(atPath: next) }
        return
      }
      putBack()
      _ = open(["-n"])
    }
  }

  /// The restart is off: the old Bark stays, with its app back in place. One that has gone without a word
  /// crashed, and the restart goes on.
  func cancel() {
    queue.async { [self] in
      guard !settled else { return }
      // Its input ends a moment before it does.
      if wait(0.3, { kill(parent, 0) == 0 }) { return commit() }
      settled = true
      putBack()
    }
  }

  /// Waits for what was asked so far, before the process ends.
  func finish() { queue.sync {} }

  /// Nothing took over in time. `open` brings a Bark that runs to the front, or starts one.
  func reopen() { queue.async { [self] in _ = open([]) } }

  /// Ends what the new app started, before its files move from under it: its launcher would start the old
  /// app's shell, which finds the profile taken and says so.
  private func putBack() {
    if swapped {
      _ = wait(1) {
        let started = processes(in: app)
        for pid in started { kill(pid, SIGKILL) }
        return !started.isEmpty
      }
      if swap() { swapped = false }
    }
    try? FileManager.default.removeItem(atPath: dir)
  }

  private func swap() -> Bool { renamex_np(app, next, UInt32(RENAME_SWAP)) == 0 }

  /// Looks at `busy` until it is false, for `limit` seconds: whether it was.
  private func wait(_ limit: TimeInterval, _ busy: () -> Bool) -> Bool {
    let deadline = CACurrentMediaTime() + limit
    while busy() {
      guard CACurrentMediaTime() < deadline else { return false }
      Thread.sleep(forTimeInterval: 0.02)
    }
    return true
  }

  /// Launch Services starts the app through Launcher.swift. The stand-in is an accessory with Bark's bundle
  /// ID: starting bark-shell directly would keep the new window in its launch context. In the background
  /// (`-g`), since the launcher, which has no window, would take the focus and lose it to another app as it
  /// ends. The new window takes it itself (`Handoff.reveal`).
  private func open(_ options: [String]) -> Bool {
    let process = Process()
    process.executableURL = opener
    process.arguments = options + [app]
    process.standardInput = FileHandle.nullDevice
    do {
      try process.run()
      process.waitUntilExit()
      return process.terminationStatus == 0
    } catch {
      return false
    }
  }

  /// The processes whose executable is in the bundle at `app` now, Chromium's helpers among them, but this
  /// one. A process keeps its executable as the bundle moves, and the kernel says where it is.
  private func processes(in app: String) -> [pid_t] {
    let count = proc_listallpids(nil, 0)
    guard count > 0 else { return [] }
    var pids = [pid_t](repeating: 0, count: Int(count) + 256)
    let found = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.stride))
    let prefix = Array((app + "/Contents/").utf8)
    var path = [CChar](repeating: 0, count: 4096)
    return pids.prefix(Int(max(0, found))).filter { pid in
      pid != getpid() && proc_pidpath(pid, &path, 4096) > 0
        && path.withUnsafeBytes { $0.starts(with: prefix) }
    }
  }
}

public enum Handoff {
  /// The new window, until it can take over from the stand-in.
  private static var covering: CoveringState?
  /// The file the stand-in writes once it is on screen, and goes once it is gone: the new Bark, the old one
  /// as it asks a question, or the installer should the install not go ahead, ends it so, by no process of
  /// its own, whose executable the swap has deleted.
  private static let heldFile = "held"

  /// Whether a handoff's cover is on the new window, which then stays where the old one was.
  public static var isCovering: Bool { covering != nil }

  /// Whether this Bark is still to take over from a stand-in, or did behind another app: it takes no focus.
  /// The old window would look left, or the person would be pulled out of what they went on to.
  public private(set) static var staysBehind =
    ProcessInfo.processInfo.environment["BARK_HANDOFF"]?.isEmpty == false

  /// Whether the app in front is a Bark: this one, the one it replaces, or its stand-in.
  private static var barkInFront: Bool {
    guard let front = NSWorkspace.shared.frontmostApplication else { return true }
    return front.bundleIdentifier == Bundle.main.bundleIdentifier
  }

  /// When a Bark that started behind another may join the Dock (`startBehind`). The Dock shows a tile for a
  /// moment for each Bark the restart starts: the stand-in, the launcher and this one. An app that joins while
  /// one is still there gets a second icon, apart from the one kept in the Dock, until it quits. They go within
  /// three quarters of a second of this process's start, and nothing says when.
  fileprivate static var dockSettles: CFTimeInterval = 0
  fileprivate static let dockSettling: CFTimeInterval = 1.5

  private static var dockSettled: Bool { CACurrentMediaTime() >= dockSettles }

  /// The old Bark, which has gone by now, had the Dock's place until here (`startBehind`). The window does not
  /// wait for the Dock: an app that is not in it yet has its menus and the keyboard all the same.
  private static func joinDock() {
    guard dockSettled else {
      DispatchQueue.main.asyncAfter(deadline: .now() + max(0.01, dockSettles - CACurrentMediaTime())) {
        joinDock()
      }
      return
    }
    guard NSApp.activationPolicy() != .regular else { return }
    let active = NSApp.isActive
    NSApp.setActivationPolicy(.regular)
    // The menu bar of an app that joins while it is in front may not answer until it is activated again.
    if active { NSApp.activate(ignoringOtherApps: true) }
  }

  /// From macOS 14 the active app says who may take over from it.
  private static func yieldToBark() {
    if #available(macOS 14, *), !headless, let id = Bundle.main.bundleIdentifier {
      NSApp.yieldActivation(toApplicationWithBundleIdentifier: id)
    }
  }

  /// Whether `image` has any non-transparent pixels. On macOS 15+, `CGWindowListCreateImage` can return a
  /// full-sized all-transparent image when Screen Recording permission is absent or the window is alpha 0;
  /// rejecting it ensures `capture` falls back to in-process compositing rather than showing an invisible cover.
  static func hasVisiblePixels(_ image: CGImage) -> Bool {
    let side = 16
    var pixels = [UInt8](repeating: 0, count: side * side * 4)
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
      let ctx = CGContext(
        data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: space,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return false }
    ctx.interpolationQuality = .low
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
    for i in stride(from: 3, to: pixels.count, by: 4) where pixels[i] > 0 {
      return true
    }
    return false
  }

  /// A child window puts feedback above even a Chromium page without baking it into the snapshot.
  /// The stand-in draws the same indicator, so this one can leave as soon as the stand-in takes over.
  static func showProgress(on parent: NSWindow, dir: String) {
    let status = updateStatus(
      reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
      scale: max(1, parent.backingScaleFactor), delay: statusAfter)
    let size = parent.frame.size
    let view = NSView(frame: NSRect(origin: .zero, size: size))
    let container = CALayer()
    status.position = CGPoint(x: (size.width / 2).rounded(), y: (size.height / 2).rounded())
    container.addSublayer(status)
    view.layer = container
    view.wantsLayer = true
    let progress = NSWindow(contentRect: parent.frame, styleMask: [.borderless], backing: .buffered, defer: false)
    // winit closes every window as the app quits. Swift owns this one: a close that also released it
    // crashed the old Bark in the middle of the restart, before Chromium had written the profile out.
    progress.isReleasedWhenClosed = false
    progress.isRestorable = false
    progress.contentView = view
    progress.isOpaque = false
    progress.backgroundColor = .clear
    progress.hasShadow = false
    progress.animationBehavior = .none
    progress.ignoresMouseEvents = true
    progress.collectionBehavior = [.fullScreenAuxiliary]
    if headless { progress.alphaValue = 0 }
    parent.addChildWindow(progress, ordered: .above)
    progress.displayIfNeeded()
    CATransaction.flush()

    let held = URL(fileURLWithPath: dir).appendingPathComponent(heldFile).path
    let deadline = CACurrentMediaTime() + 4
    let dismiss = Timer(timeInterval: 0.025, repeats: true) { timer in
      let files = FileManager.default
      guard files.fileExists(atPath: held) || !files.fileExists(atPath: dir)
        || !parent.isVisible || CACurrentMediaTime() >= deadline else { return }
      timer.invalidate()
      parent.removeChildWindow(progress)
      progress.orderOut(nil)
    }
    RunLoop.main.add(dismiss, forMode: .common)
  }

  /// Keeps the image and placement of `window` in `dir`. Calls `done`
  /// with `false` when there is nothing to keep (the window is not on screen or minimized), and Restart to
  /// Update restarts as it did before.
  ///
  /// Uses `CGWindowListCreateImage` when available and non-empty (e.g. when Screen Recording is granted),
  /// and otherwise composites Rune's own UI frame, each visible page's engine snapshot, and the traffic lights
  /// in-process without needing Screen Recording permission.
  public static func capture(
    _ window: NSWindow,
    content: NSView,
    pageHost: any PageHost,
    captureUi: (@escaping (CGImage?) -> Void) -> Void,
    into dir: String,
    done: @escaping (Bool) -> Void
  ) {
    guard window.isVisible, !window.isMiniaturized,
      window.frame.width > 1, window.frame.height > 1
    else { return done(false) }
    showProgress(on: window, dir: dir)
    let started = Date().timeIntervalSince1970
    if window.windowNumber > 0, let number = CGWindowID(exactly: window.windowNumber),
      let image = windowImage(number), image.width > 1, image.height > 1, hasVisiblePixels(image)
    {
      return write(image, for: window, started: started, into: dir, done: done)
    }
    struct PageLayer {
      let rect: CGRect
      let cornerRadius: CGFloat
      let maskPath: CGPath?
      let view: NSView
      var image: CGImage?
    }
    var layers: [PageLayer] = content.subviews.compactMap { view in
      guard !view.isHidden, !view.bounds.isEmpty, pageHost.isPage(view) else { return nil }
      let rect = view.convert(view.bounds, to: nil)
      guard !rect.isEmpty else { return nil }
      let mask = (view.layer?.mask as? CAShapeLayer)?.path
      return PageLayer(
        rect: rect, cornerRadius: squircleRadius(view.layer), maskPath: mask, view: view, image: nil)
    }
    var uiImage: CGImage?
    var pending = 1 + layers.count
    var finished = false
    let finish = {
      guard !finished else { return }
      finished = true
      guard
        let image = composeFrame(
          window: window,
          ui: uiImage,
          pages: layers.map { ($0.rect, $0.cornerRadius, $0.maskPath, $0.image) })
      else { return done(false) }
      write(image, for: window, started: started, into: dir, done: done)
    }
    let step = {
      pending -= 1
      if pending <= 0 { finish() }
    }
    captureUi { image in
      uiImage = image
      step()
    }
    for index in layers.indices {
      let accepted = pageHost.captureView(layers[index].view) { image in
        layers[index].image = image
        step()
      }
      if !accepted { step() }
    }
    // Never hold Restart to Update for a stalled renderer: use whatever layers landed in time.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
      guard !finished else { return }
      FileHandle.standardError.write(
        Data("Restart to Update: \(pending) of \(1 + layers.count) pictures were late\n".utf8))
      finish()
    }
  }

  /// Composites Rune's UI pixels, visible page snapshots, and native traffic lights into one window-sized
  /// `CGImage` without Screen Recording permission.
  static func composeFrame(
    window: NSWindow,
    ui: CGImage?,
    pages: [(rect: CGRect, cornerRadius: CGFloat, maskPath: CGPath?, image: CGImage?)]
  ) -> CGImage? {
    let size = window.frame.size
    let scale = window.backingScaleFactor > 0 ? window.backingScaleFactor : (NSScreen.main?.backingScaleFactor ?? 2)
    let dark = window.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    let fullScreen = window.styleMask.contains(.fullScreen)
    var buttons = [(rect: CGRect, image: CGImage)]()
    for type: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
      guard let button = window.standardWindowButton(type), !button.isHiddenOrHasHiddenAncestor,
        !button.bounds.isEmpty,
        let rep = button.bitmapImageRepForCachingDisplay(in: button.bounds)
      else { continue }
      button.cacheDisplay(in: button.bounds, to: rep)
      if let img = rep.cgImage {
        buttons.append((button.convert(button.bounds, to: nil), img))
      }
    }
    return composeImage(
      size: size, scale: scale, dark: dark, ui: ui, pages: pages, buttons: buttons, fullScreen: fullScreen)
  }

  /// Pure CoreGraphics compositor for a window frame: safe to run and unit-test on any thread.
  static func composeImage(
    size: CGSize,
    scale: CGFloat,
    dark: Bool,
    ui: CGImage?,
    pages: [(rect: CGRect, cornerRadius: CGFloat, maskPath: CGPath?, image: CGImage?)],
    buttons: [(rect: CGRect, image: CGImage)] = [],
    fullScreen: Bool = false
  ) -> CGImage? {
    let pw = Int((size.width * scale).rounded())
    let ph = Int((size.height * scale).rounded())
    guard pw > 1, ph > 1, let space = CGColorSpace(name: CGColorSpace.sRGB),
      let context = CGContext(
        data: nil, width: pw, height: ph, bitsPerComponent: 8, bytesPerRow: pw * 4, space: space,
        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
    else { return nil }
    context.scaleBy(x: scale, y: scale)
    let full = CGRect(origin: .zero, size: size)
    let windowRadius: CGFloat =
      fullScreen
      ? 0
      : (ProcessInfo.processInfo.isOperatingSystemAtLeast(.init(majorVersion: 26, minorVersion: 0, patchVersion: 0))
        ? 16 : 10)
    if windowRadius > 0 {
      context.addPath(CGPath(roundedRect: full, cornerWidth: windowRadius, cornerHeight: windowRadius, transform: nil))
      context.clip()
    }
    // Solid backing beneath translucent sidebars so the borderless stand-in never shows black fringes.
    context.setFillColor(
      dark
        ? CGColor(srgbRed: 0.12, green: 0.12, blue: 0.13, alpha: 1)
        : CGColor(srgbRed: 0.96, green: 0.96, blue: 0.97, alpha: 1))
    context.fill(full)
    // If Rune misses the capture deadline, keep the page and progress on this backing.
    // Dropping the whole frame would also drop the indicator throughout the relaunch.
    if let ui { context.draw(ui, in: full) }
    for page in pages {
      guard let image = page.image else { continue }
      context.saveGState()
      if page.cornerRadius > 0 {
        context.addPath(squirclePath(page.rect, radius: page.cornerRadius))
        context.clip()
      }
      if let mask = page.maskPath {
        // Page views are flipped (top-left origin), while window/CGContext coordinates are bottom-left.
        var transform = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: page.rect.minX, ty: page.rect.maxY)
        if let mapped = mask.copy(using: &transform) {
          context.addPath(mapped)
          context.clip(using: .evenOdd)
        }
      }
      context.draw(image, in: page.rect)
      context.restoreGState()
    }
    for button in buttons {
      context.draw(button.image, in: button.rect)
    }
    return context.makeImage()
  }

  /// Encode the Retina snapshot off the AppKit thread. Read all window state before dispatching.
  private static func write(
    _ image: CGImage, for window: NSWindow, started: TimeInterval, into dir: String, done: @escaping (Bool) -> Void
  ) {
    let frame = window.frame
    let saved: [String: Any] = [
      "frame": [frame.minX, frame.minY, frame.width, frame.height],
      "fullScreen": window.styleMask.contains(.fullScreen),
      "at": started,
      "menus": NSApp.mainMenu?.items.map { $0.submenu?.title ?? $0.title } ?? [],
    ]
    guard let json = try? JSONSerialization.data(withJSONObject: saved) else { return done(false) }
    DispatchQueue.global(qos: .userInitiated).async {
      let written = saveFrame(image, json: json, into: dir)
      DispatchQueue.main.async {
        yieldToBark()
        done(written)
      }
    }
  }

  // This image lives for a single restart. Avoid PNG compression on the click path.
  fileprivate static func saveFrame(_ image: CGImage, json: Data, into dir: String) -> Bool {
    let folder = URL(fileURLWithPath: dir)
    guard let file = CGImageDestinationCreateWithURL(
      folder.appendingPathComponent("frame.tiff") as CFURL, "public.tiff" as CFString, 1, nil)
    else { return false }
    CGImageDestinationAddImage(file, image, nil)
    guard CGImageDestinationFinalize(file) else { return false }
    return (try? json.write(to: folder.appendingPathComponent("handoff.json"), options: .atomic)) != nil
  }

  private static var handoffConsumed = false

  /// The stand-in is above the window, or soon will be: this Bark may start before the old one has said where
  /// its window was. No second snapshot or shader is needed on launch.
  public static func coverAtLaunch(_ window: NSWindow) {
    guard !handoffConsumed else { return }
    handoffConsumed = true
    guard let dir = ProcessInfo.processInfo.environment["BARK_HANDOFF"], !dir.isEmpty else { return }
    window.animationBehavior = .none
    window.alphaValue = 0
    let state = CoveringState(dir: dir, window: window)
    covering = state
    state.place()
    let ready = {
      guard covering === state, !state.ready else { return }
      state.ready = true
      if state.pendingReveal { reveal() }
    }
    let attach = Timer(timeInterval: 1.0 / 120, repeats: true) { timer in
      guard covering === state else { return timer.invalidate() }
      state.place()
      // The shell draws only once the old Bark has gone, and has said all it will by then.
      guard window.isVisible, state.handed != nil || state.pendingReveal else { return }
      // A window goes full screen as an app in the Dock: the stand-in covers the screen until it can.
      if state.handed?.fullScreen == true && !headless && !dockSettled { return }
      timer.invalidate()
      if state.handed?.fullScreen == true && !headless {
        window.collectionBehavior.insert(.fullScreenPrimary)
        state.fullScreenObserver = NotificationCenter.default.addObserver(
          forName: NSWindow.didEnterFullScreenNotification, object: window, queue: .main
        ) { _ in ready() }
        joinDock()
        staysBehind = false
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.toggleFullScreen(nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { ready() }
      } else {
        ready()
      }
    }
    RunLoop.main.add(attach, forMode: .common)
    // Never leave an invisible window behind if the shell misses the reveal or visibility event. Later than
    // the shell waits for the profile (`HANDOVER_WAIT`), which takes the folder's going for the restart's end.
    DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
      guard covering === state else { return }
      state.ready = true
      reveal()
    }
  }

  public static func reveal() {
    guard let state = covering else { return }
    guard state.ready else {
      state.pendingReveal = true
      return
    }
    covering = nil
    if let observer = state.fullScreenObserver {
      NotificationCenter.default.removeObserver(observer)
    }
    let takesFocus = barkInFront
    if !headless {
      joinDock()
      state.window.alphaValue = 1
      state.window.orderFront(nil)
      state.window.displayIfNeeded()
      CATransaction.flush()
    }
    state.window.animationBehavior = .default
    // The window is up under the stand-in, which fades from here. Also releases older ones, which watch only
    // the held file. The focus comes after: taking it can wait on other apps.
    try? FileManager.default.removeItem(atPath: state.dir)
    if takesFocus {
      staysBehind = false
      if !headless {
        state.window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
      }
    } else {
      // The shell shows its window as it starts, which must not bring it forward either.
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { staysBehind = false }
    }
  }

  /// The stand-in: shows the frame in `dir` where the old window was until its `held` file goes, or,
  /// should no new Bark come, for half a minute. It has no Dock icon. With `--install <app>` it also swaps
  /// the apps and opens the new one (`Restart`), once its input says `begin`: it is started as the update is
  /// ready, so the restart need not wait for a process to start. With `--wait` the old shell says on its input
  /// `show` once the frame is kept and `go` as it quits; an input that ends without them calls the restart off.
  static func hold(_ dir: String) -> Int32 {
    let arguments = CommandLine.arguments
    let next = arguments.firstIndex(of: "--install").flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil }
    // Before AppKit, whose own start would hold the new Bark up.
    if next != nil, readLine() != "begin" { return 1 }
    let restart = next.flatMap { Restart(app: Bundle.main.bundlePath, next: $0, dir: dir, parent: getppid()) }
    restart?.begin()
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    // Warm up the borderless window while Rune captures. It remains unordered until the frame is ready.
    let window = CoverWindow(contentRect: NSRect(x: 0, y: 0, width: 1, height: 1),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    let waits = arguments.contains("--wait")
    let action = waits ? readLine() : "show"
    guard action == "show" || action == "go" else {
      restart?.cancel()
      restart?.finish()
      return 1
    }
    let reducedMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    guard action == "show", let handed = Handed(dir),
      let cover = UpdateCover(handed, dir: dir, reducedMotion: reducedMotion)
    else {
      // No frame to show, as of a minimized window: the restart goes on without one.
      guard let restart else { return 1 }
      if action == "go" || readLine() == "go" { restart.commit() } else { restart.cancel() }
      restart.finish()
      return 0
    }
    window.setFrame(handed.frame, display: false)
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = !handed.fullScreen
    window.animationBehavior = .none
    window.contentView = cover
    // Stay above regular app windows when the old Bark quits and macOS activates the app behind it,
    // so that other app cannot jump over Bark's frame during the update swap.
    window.level =
      handed.fullScreen
      ? NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 1)
      : NSWindow.Level(rawValue: NSWindow.Level.normal.rawValue + 1)
    window.hidesOnDeactivate = false
    if handed.fullScreen {
      window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    }
    window.orderFrontRegardless()
    window.displayIfNeeded()
    if !handed.fullScreen { window.invalidateShadow() }
    let held = URL(fileURLWithPath: dir).appendingPathComponent(heldFile)
    var watchSource: DispatchSourceFileSystemObject?
    var leaving = false
    let gone: () -> Void = {
      window.orderOut(nil)
      restart?.finish()
      exit(0)
    }
    let leave = {
      guard !leaving else { return }
      leaving = true
      watchSource?.cancel()
      watchSource = nil
      // Input belongs to the live window from the very first frame of the fade.
      window.ignoresMouseEvents = true
      if reducedMotion { return gone() }
      NSAnimationContext.runAnimationGroup({ context in
        context.duration = 0.12
        context.timingFunction = CAMediaTimingFunction(name: .easeOut)
        window.animator().alphaValue = 0
      }, completionHandler: gone)
    }
    if waits {
      DispatchQueue.global(qos: .userInitiated).async {
        guard readLine() == "go" else {
          restart?.cancel()
          return DispatchQueue.main.async { leave() }
        }
        restart?.commit()
        // Not before the quit goes ahead: a Bark that is left floats its playing video.
        DispatchQueue.main.async { takeFocus(window, handed) }
      }
    }
    // On screen: the old Bark quits once it reads this.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.017) {
      try? "\(getpid())".write(to: held, atomically: true, encoding: .utf8)
      // Start the fade as soon as the new Bark removes the file.
      let fd = open(held.path, O_EVTONLY)
      if fd >= 0 {
        let source = DispatchSource.makeFileSystemObjectSource(
          fileDescriptor: fd, eventMask: [.delete, .rename], queue: .main)
        source.setEventHandler { leave() }
        source.setCancelHandler { close(fd) }
        source.resume()
        watchSource = source
      }
      // The file may have gone before the watch began, or its folder with it.
      let missed = Timer(timeInterval: 0.05, repeats: true) { _ in
        if !FileManager.default.fileExists(atPath: held.path) { leave() }
      }
      RunLoop.main.add(missed, forMode: .common)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
      guard !leaving else { return }
      restart?.reopen()
      try? FileManager.default.removeItem(atPath: dir)
      leave()
    }
    // A headless replay needs timers and file events only. Starting the AppKit event loop here
    // can activate the otherwise invisible helper on macOS.
    if headless { RunLoop.main.run() } else { app.run() }
    return 0
  }

  /// Keeps the focus with Bark between the two: without this macOS gives it to the app behind as the old Bark
  /// ends, and what is typed goes there. Only when Bark has it now.
  private static func takeFocus(_ window: NSWindow, _ handed: Handed) {
    guard !headless, barkInFront else { return }
    let menu = NSMenu()
    for title in handed.menus {
      let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      item.submenu = NSMenu(title: title)
      menu.addItem(item)
    }
    NSApp.mainMenu = menu
    NSApp.activate(ignoringOtherApps: true)
    window.makeKey()
    yieldToBark()
  }
}

/// A Bark an update opened starts beside the one it replaces, which is still in front: winit makes every app
/// active as it launches, whatever it opens. Nothing does until it takes over (`Handoff.staysBehind`), nor is it
/// in the Dock, which would show a second Bark and leave it apart from the one kept there (`joinDock`).
/// Called before AppKit starts (`main.rs`).
@_cdecl("bark_start_behind")
public func startBehind() {
  guard !headless, Handoff.staysBehind else { return }
  Handoff.dockSettles = CACurrentMediaTime() + Handoff.dockSettling
  // Not here: Chromium makes the app of its own class first.
  _ = NotificationCenter.default.addObserver(
    forName: NSApplication.willFinishLaunchingNotification, object: nil, queue: nil
  ) { _ in NSApp.setActivationPolicy(.accessory) }
  let app: AnyClass = NSApplication.self
  let with = #selector(NSApplication.activate(ignoringOtherApps:))
  swap(
    app, with,
    to: { (app: NSApplication, others: Bool) in
      guard !Handoff.staysBehind else { return }
      typealias Call = @convention(c) (NSApplication, Selector, Bool) -> Void
      unsafeBitCast(original(NSApplication.self, with), to: Call.self)(app, with, others)
    } as @convention(block) (NSApplication, Bool) -> Void)
  let plain = NSSelectorFromString("activate")
  swap(
    app, plain,
    to: { (app: NSApplication) in
      guard !Handoff.staysBehind else { return }
      typealias Call = @convention(c) (NSApplication, Selector) -> Void
      unsafeBitCast(original(NSApplication.self, plain), to: Call.self)(app, plain)
    } as @convention(block) (NSApplication) -> Void)
}

/// Rune has submitted its first frame containing the shell. Page loads continue independently.
@_cdecl("bark_handoff_drawn")
public func handoffDrawn() {
  Handoff.reveal()
}

/// `bark-rune --hold <dir>`: the stand-in (`Handoff.hold`), called from `main` (`main.rs`).
@_cdecl("bark_hold")
public func holdFrame(_ dir: UnsafePointer<CChar>) -> Int32 {
  Handoff.hold(String(cString: dir))
}

/// For `cargo test`: composites a synthetic UI image + rounded page snapshot into `frame.tiff` +
/// `handoff.json` without `CGWindowListCreateImage` or Screen Recording permission, loads it via `Handed`,
/// and checks the status layers with and without motion. 0 on success.
@_cdecl("bark_handoff_check")
public func handoffCheck() -> Int32 {
  guard let space = CGColorSpace(name: CGColorSpace.sRGB) else { return 1 }
  func solid(_ w: Int, _ h: Int, _ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGImage? {
    guard
      let ctx = CGContext(
        data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space,
        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
    else { return nil }
    ctx.setFillColor(CGColor(srgbRed: r, green: g, blue: b, alpha: a))
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    return ctx.makeImage()
  }
  let scale = 2
  guard let ui = solid(320 * scale, 200 * scale, 0.15, 0.2, 0.3),
    let page = solid(200 * scale, 180 * scale, 0.9, 0.85, 0.8),
    let blank = solid(320 * scale, 200 * scale, 0, 0, 0, 0)
  else { return 2 }
  if Handoff.hasVisiblePixels(blank) { return 11 }
  if !Handoff.hasVisiblePixels(ui) { return 12 }
  let pageRect = CGRect(x: 110, y: 10, width: 200, height: 180)
  guard
    let composed = Handoff.composeImage(
      size: CGSize(width: 320, height: 200), scale: CGFloat(scale), dark: true, ui: ui,
      pages: [(rect: pageRect, cornerRadius: 8, maskPath: nil, image: page)])
  else { return 3 }
  if composed.width != 320 * scale || composed.height != 200 * scale { return 4 }
  if !Handoff.hasVisiblePixels(composed) { return 13 }
  guard let fallback = Handoff.composeImage(
    size: CGSize(width: 320, height: 200), scale: 2, dark: true, ui: nil, pages: []),
    Handoff.hasVisiblePixels(fallback)
  else { return 17 }
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent("bark-handoff-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: dir) }
  do { try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) } catch {
    return 5
  }
  let saved: [String: Any] = [
    "frame": [100.0, 100.0, 320.0, 200.0],
    "fullScreen": true,
    "at": Date().timeIntervalSince1970,
  ]
  guard let json = try? JSONSerialization.data(withJSONObject: saved),
    Handoff.saveFrame(composed, json: json, into: dir.path)
  else { return 8 }
  guard let handed = Handed(dir.path), handed.fullScreen else { return 9 }
  guard let cover = UpdateCover(handed, dir: dir.path, reducedMotion: false),
    cover.layer?.contents != nil, let status = cover.layer?.sublayers?.first,
    status.position == CGPoint(x: 160, y: 100),
    let rotation = status.sublayers?.last?.animation(forKey: "spin")
  else { return 10 }
  // Saved just now, so its status is still to come: hidden until then, however late either process is.
  guard let appear = status.animation(forKey: "appear") as? CABasicAnimation,
    appear.fillMode == .backwards, appear.fromValue as? Int == 0, appear.beginTime > CACurrentMediaTime()
  else { return 16 }
  let initial = updateStatus(reducedMotion: false, scale: 2, delay: statusAfter)
  guard initial.animation(forKey: "appear") != nil, initial.bounds == status.bounds,
    rotation.beginTime > 0, initial.sublayers?.last?.animation(forKey: "spin")?.beginTime == rotation.beginTime
  else { return 15 }
  let still = updateStatus(reducedMotion: true, scale: 2, delay: 0)
  guard still.animationKeys() == nil, still.sublayers?.count == 1,
    still.sublayers?.first is CATextLayer else { return 14 }
  return 0
}
