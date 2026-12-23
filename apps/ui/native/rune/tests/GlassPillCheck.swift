import AppKit

// Run on the main thread without a window or changing the Mac's display options.
@main
struct GlassPillCheck {
  static func main() {
    if #available(macOS 26.0, *) {
      checkPanel()
      checkFence()
    }
    let pill = GlassPill(frame: .zero)
    let label = NSTextField(labelWithString: "Copied URL")
    pill.content.addSubview(label)
    pill.configure(glass: true, dark: false)
    pill.updateMaterial(reduceTransparency: false, increaseContrast: false)
    if #available(macOS 26.0, *) {
      for height: CGFloat in [40, 32, 24] {
        pill.frame.size = NSSize(width: 128, height: height)
        pill.layoutSubtreeIfNeeded()
        guard let glass = pill.subviews.first as? NSGlassEffectView else { fatalError("Missing glass") }
        precondition(glass.contentView === pill.content && glass.cornerRadius == height / 2)
        precondition(glass.tintColor == nil && glass.style == .regular)
        precondition(glass.frame == pill.bounds && pill.content.frame == pill.bounds)
        precondition(pill.hitTest(NSPoint(x: 12, y: 12)) == nil)
      }
    } else {
      precondition(!pill.hasGlass)
    }
    for transparency in [true, false] {
      pill.updateMaterial(reduceTransparency: transparency, increaseContrast: !transparency)
      precondition(!pill.hasGlass && pill.content.superview === pill)
      pill.updateMaterial(reduceTransparency: false, increaseContrast: false)
      if #available(macOS 26.0, *) { precondition(pill.hasGlass) }
      precondition(pill.subviews.count == 1 && label.isDescendant(of: pill))
    }
    pill.configure(glass: false, dark: true)
    precondition(!pill.hasGlass && pill.content.frame == pill.bounds)
  }

  @available(macOS 26.0, *)
  private static func checkPanel() {
    let host = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
    host.wantsLayer = true
    let canvas = NSView(frame: host.bounds)
    host.addSubview(canvas)
    let panel = PanelGlass()
    func show(_ rect: NSRect, _ alpha: CGFloat, key: UInt64 = 1) {
      panel.show(in: host, key: key, frame: rect, radius: 10, alpha: alpha, dark: true, shell: false)
    }
    show(NSRect(x: 16, y: 16, width: 340, height: 44), 0.5)
    guard let glass = host.subviews.first as? NSGlassEffectView else { fatalError("Missing panel glass") }
    precondition(glass.frame == NSRect(x: 16, y: 540, width: 340, height: 44))
    precondition(panel.visible && glass.tintColor == nil && glass.style == .regular)
    precondition(glass.alphaValue == 0.5 && glass.cornerRadius == 10)
    precondition(glass.hitTest(NSPoint(x: 25, y: 550)) == nil)
    show(NSRect(x: 80, y: 100, width: 640, height: 320), 1)
    precondition(host.subviews.first === glass && host.subviews.last === canvas)
    precondition(glass.frame.height == 320 && glass.alphaValue == 1)
    show(NSRect(x: 320, y: 120, width: 248, height: 128), 1, key: 2)
    precondition(host.subviews.count == 3 && host.subviews[1] is NSGlassEffectView)
    precondition(host.subviews.first === glass && host.subviews.last === canvas)
    if let device = MTLCreateSystemDefaultDevice() {
      let texture = panel.acquire(key: 2, device: device, size: host.bounds.size, srgb: false)
      precondition(texture?.width == 800 && texture?.height == 600 && texture?.pixelFormat == .bgra8Unorm)
      show(NSRect(x: 320, y: 120, width: 248, height: 128), 0.4, key: 2)
      precondition(host.subviews.count == 4 && host.subviews.first === glass && host.subviews.last === canvas)
      let underlay = host.subviews[1]
      precondition(underlay.layer is CAMetalLayer && underlay.hitTest(.zero) == nil)
      precondition(host.subviews[2] is NSGlassEffectView && host.subviews[2].alphaValue == 0.4)
      precondition(underlay.alphaValue == 1 && glass.alphaValue == 1)
    }
    show(.zero, 0, key: 2)
    precondition(panel.visible && host.subviews == [glass, canvas])
    show(.zero, 0)
    precondition(!panel.visible && host.subviews == [canvas])

    let sidebar = NSRect(x: 5, y: 5, width: 260, height: 590)
    for dark in [false, true] {
      panel.show(in: host, key: 3, frame: sidebar, radius: 12, alpha: 1, dark: dark, shell: true)
      guard let backing = host.subviews.first as? NSGlassEffectView else { fatalError("Missing sidebar") }
      precondition(host.subviews.count == 2 && backing.frame.size == sidebar.size)
      precondition(backing.cornerRadius == 12 && backing.layer?.zPosition == -0.5)
      precondition(backing.appearance?.name == (dark ? .darkAqua : .aqua))
    }
  }

  /// A frame the GPU is long over is waited for once: those after it hold the main thread no longer, and once
  /// it is done one more is asked for, whose panels are drawn over what is there now.
  @available(macOS 26.0, *)
  private static func checkFence() {
    guard let device = MTLCreateSystemDefaultDevice() else { return }
    let host = NSView(frame: NSRect(x: 0, y: 0, width: 80, height: 60))
    let panel = PanelGlass()
    var asked = 0
    panel.redraw = { asked += 1 }
    precondition(panel.nextFence(device: device, transaction: true) == nil)

    /// Draws a panel over earlier paint, as `bark_underlay`, `bark_underlay_fence` and `bark_glass` do. The
    /// value its frame is to signal, and how long the main thread was held for it.
    func frame(done: Bool) -> (event: MTLSharedEvent, value: UInt64, held: Double) {
      precondition(panel.acquire(key: 1, device: device, size: host.bounds.size, srgb: false) != nil)
      guard let fence = panel.nextFence(device: device, transaction: false) else { fatalError("No fence") }
      if done { fence.event.signaledValue = fence.value }
      let start = CACurrentMediaTime()
      panel.show(in: host, key: 1, frame: host.bounds, radius: 0, alpha: 1, dark: true, shell: false)
      return (fence.event, fence.value, CACurrentMediaTime() - start)
    }
    let first = frame(done: true)
    let late = frame(done: false)
    precondition(late.event === first.event && late.value > first.value, "An event a frame")
    precondition(late.held > 0.05, "Shown before the GPU drew it")
    let after = (0..<8).map { _ in frame(done: false).held }
    precondition(after.reduce(0, +) < 0.4, "Each frame after a late one waits as well: \(after)")
    precondition(asked == 0)

    late.event.signaledValue = late.value + 8
    let limit = Date(timeIntervalSinceNow: 5)
    while asked == 0, Date() < limit { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01)) }
    precondition(asked == 1, "The panels stay as they were before the late frame")
    let again = frame(done: false)
    precondition(again.held > 0.05, "None is waited for again")
    // The GPU stays behind: the next is asked for later, and not as soon as this one is done.
    again.event.signaledValue = again.value
    let asking = CACurrentMediaTime()
    // Nor is one drawn until then for something else, as the pointer goes over a row, waited for.
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.2))
    let between = (0..<3).map { _ in frame(done: false).held }
    precondition(asked == 1 && between.reduce(0, +) < 0.05, "Held between two late frames: \(between)")
    while asked == 1, CACurrentMediaTime() < asking + 5 {
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01))
    }
    precondition(asked == 2 && CACurrentMediaTime() - asking > 0.8, "Asked \(asked) times")
  }
}
