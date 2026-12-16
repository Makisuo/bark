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
    FileHandle.standardOutput.write(Data((dark ? "appearance Dark\n" : "appearance Light\n").utf8))
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point), hit !== self else { return nil }
    var view = hit
    while let parent = view.superview, parent !== self { view = parent }
    if let mask = view.layer?.mask as? CAShapeLayer, mask.name == "sidebar",
      let path = mask.path, !path.contains(view.convert(point, from: superview)) { return nil }
    return hit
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
    FileHandle.standardOutput.write(Data("sidebar-frame \(generation) \(fraction)\n".utf8))
    if fraction >= 1 {
      stop?()
      stop = nil
    }
  }
}

private let sidebarClock = SidebarClock()
private var pointerRelay: PointerRelay?
private let content = Pages()
private let toast = ToastSurface(frame: .zero)
// Accessibility traversal stops at a page, whose engine supplies its own tree.
var isPageView: (NSView) -> Bool = { _ in false }

public func attach(
  _ pointer: UnsafeMutableRawPointer, _ render: RuneDriver, _ read: RuneReader,
  isPage: @escaping (NSView) -> Bool
) -> any RendererHost {
  isPageView = isPage
  driver = render
  reader = read
  let parent = Unmanaged<NSView>.fromOpaque(pointer).takeUnretainedValue()
  content.frame = parent.bounds
  content.autoresizingMask = [.width, .height]
  parent.addSubview(content)
  toast.surface = content
  parent.addSubview(toast)
  WindowTree.install(shell: parent, stack: content, toast: toast)
  // Rune's view hears the pointer whoever has the keyboard and whichever window is key (`Pointer.swift`).
  pointerRelay = PointerRelay.install(on: parent)
  content.publishAppearance()
  func publishMotion() {
    toast.updateMotion()
    surfaces.values.forEach { $0.updateMotion() }
    let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    FileHandle.standardOutput.write(Data("motion \(reduced ? "reduce" : "full")\n".utf8))
  }
  publishMotion()
  _ = NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main
  ) { _ in publishMotion() }
  return RuneRenderer()
}

private struct RuneRenderer: RendererHost {
  var container: NSView { content }
  func surface(_ id: Int) -> (any FileDragView)? { surfaces[id] }
  func stackChanged(_ window: NSWindow?) { WindowTree.changed(window) }
  func layoutChanged() { toast.place() }

  func receive(_ op: String, _ id: Int, _ cmd: Object, _ window: NSWindow) {
    switch op {
    case "sidebarClock": sidebarClock.run(cmd)
    case "surface": surfaces[id] = SurfaceView(id)
    case "toast":
      toast.update(cmd)
      if ProcessInfo.processInfo.environment["BARK_TRIAL_SMOKE"] == "1" {
        FileHandle.standardOutput.write(Data("toast \(toast.probe())\n".utf8))
      }
    case "focusShell": window.makeFirstResponder(content.superview)
    case "testHover": testHover(cmd, window)
    case "axRead", "axAct": _ = smokeReader(op, cmd, window)
    default:
      surfaces[id]?.receive(op, cmd)
    }
  }
}

// Deliver the smoke test through AppKit so a web surface covering the sidebar fails the test.
@_cdecl("bark_click")
public func click(_ id: Int32, _ x: Float, _ y: Float) {
  guard ProcessInfo.processInfo.environment["BARK_TRIAL_SMOKE"] == "1" else { return }
  DispatchQueue.main.async {
    guard let view: NSView = id == 0 ? content : surfaces[Int(id)], let window = view.window else {
      return
    }
    let location = view.convert(NSPoint(x: CGFloat(x), y: CGFloat(y)), to: nil)
    for type: NSEvent.EventType in [.leftMouseDown, .leftMouseUp] {
      if let event = NSEvent.mouseEvent(
        with: type, location: location, modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, eventNumber: 1, clickCount: 1, pressure: 1)
      {
        window.sendEvent(event)
      }
    }
  }
}

/// The smoke run's pointer moved over Rune's view to `x` `y`, or `out` of the window, as AppKit moves a
/// person's: the relay's tracking area hears every move and exit, and AppKit itself gives a move to the
/// key window's first responder only. Rune's view holds the keyboard meanwhile, and the window is taken
/// for one that is not key, as whenever a popup, a panel or another app is in front. Says whether Rune's
/// view heard it, so that what it draws under the pointer follows the pointer.
private func testHover(_ cmd: Object, _ window: NSWindow) {
  guard ProcessInfo.processInfo.environment["BARK_TRIAL_SMOKE"] == "1", let relay = pointerRelay,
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
  FileHandle.standardOutput.write(Data("hovered \(heard ? "heard" : "missed")\n".utf8))
}
