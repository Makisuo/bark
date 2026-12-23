import AppKit

/// The material moves with the pill, including the toast's spring and exit. Keep the same
/// content view when accessibility settings change so the label and its animations survive.
final class GlassPill: NSView {
  let content = NSView()
  private var effect: NSView?
  private var requested = false
  private var dark = false
  var hasGlass: Bool { effect != nil }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    content.wantsLayer = true
    content.frame = bounds
    content.autoresizingMask = [.width, .height]
    addSubview(content)
  }

  required init?(coder: NSCoder) { nil }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func configure(glass: Bool, dark: Bool) {
    requested = glass
    self.dark = dark
    updateMaterial()
  }

  func updateMaterial(
    reduceTransparency: Bool = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency,
    increaseContrast: Bool = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
  ) {
    guard #available(macOS 26.0, *) else { return }
    guard requested, !reduceTransparency, !increaseContrast else {
      if let glass = effect as? NSGlassEffectView {
        glass.contentView = nil
        glass.removeFromSuperview()
        effect = nil
        content.frame = bounds
        addSubview(content)
      }
      return
    }
    let glass = effect as? NSGlassEffectView ?? NSGlassEffectView(frame: bounds)
    glass.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    if effect == nil {
      glass.style = .regular
      glass.autoresizingMask = [.width, .height]
      glass.cornerRadius = bounds.height / 2
      glass.contentView = content
      addSubview(glass)
      effect = glass
    }
  }

  override func setFrameSize(_ size: NSSize) {
    super.setFrameSize(size)
    if #available(macOS 26.0, *), let glass = effect as? NSGlassEffectView {
      glass.cornerRadius = size.height / 2
    }
  }
}

/// AppKit draws the entire surface. The transparent Metal canvas above it carries the
/// controls and can also draw outside the panel, for example when a submenu opens.
/// Empty frames remove the view, including when a surface switches to a different overlay.
final class PanelGlass {
  @available(macOS 26.0, *)
  private final class Backing: NSGlassEffectView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func isAccessibilityElement() -> Bool { false }
  }

  static var enabled: Bool {
    guard #available(macOS 26.0, *) else { return false }
    let workspace = NSWorkspace.shared
    return !workspace.accessibilityDisplayShouldReduceTransparency
      && !workspace.accessibilityDisplayShouldIncreaseContrast
  }

  // Most panels have nothing behind them in Rune. Only allocate a second
  // drawable when this panel covers earlier paint in the same document.
  private final class Underlay: NSView {
    let metal = CAMetalLayer()
    var next: CAMetalDrawable?
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func isAccessibilityElement() -> Bool { false }

    override init(frame: NSRect) {
      super.init(frame: frame)
      autoresizingMask = [.width, .height]
      metal.isOpaque = false
      metal.presentsWithTransaction = true
      layer = metal
      wantsLayer = true
    }
    required init?(coder: NSCoder) { nil }
  }

  private var underlays: [UInt64: Underlay] = [:]
  /// What each frame signals as the GPU is done with it, and the device it is of, which it does not tell itself.
  private var signal: (device: MTLDevice, event: MTLSharedEvent)?
  private var issued: UInt64 = 0
  /// What `signal` reaches when the GPU has drawn the latest underlays. Nil when nothing need wait.
  private(set) var fence: UInt64?
  /// Whether the GPU has drawn the latest underlays, asked once a frame however many there are. A frame not
  /// drawn in time keeps the picture before it, and the main thread moving.
  private var drawn: Bool?
  /// The frame that was not. No other is waited for until it is done.
  private var late: UInt64?
  /// How many frames waited for in a row were late.
  private var misses = 0
  /// How often an underlay was shown, for the smoke run (`testGlass`).
  private(set) var shown = 0
  /// Asks for a frame, on the main thread, when a late one is done: its picture was not shown.
  var redraw: () -> Void = {}
  private var views: [UInt64: NSView] = [:]

  func acquire(key: UInt64, device: MTLDevice, size: CGSize, srgb: Bool) -> MTLTexture? {
    let view = underlays[key] ?? Underlay(frame: .zero)
    let layer = view.metal
    if layer.device !== device { layer.device = device }
    let format: MTLPixelFormat = srgb ? .bgra8Unorm_srgb : .bgra8Unorm
    if layer.pixelFormat != format { layer.pixelFormat = format }
    if layer.drawableSize != size { layer.drawableSize = size }
    view.next = layer.nextDrawable()
    guard let texture = view.next?.texture else { return nil }
    underlays[key] = view
    return texture
  }
  /// The event the frame being encoded signals when it is drawn, or nil when Rune presents it in a
  /// transaction, as a surface's with glass: that waits for scheduling by itself.
  func nextFence(device: MTLDevice, transaction: Bool) -> (event: MTLSharedEvent, value: UInt64)? {
    (fence, drawn) = (nil, nil)
    if transaction { return nil }
    if signal?.device !== device {
      signal = device.makeSharedEvent().map { (device, $0) }
      (late, misses) = (nil, 0)
    }
    guard let event = signal?.event else { return nil }
    issued = max(event.signaledValue, issued) + 1
    fence = issued
    return (event, issued)
  }

  /// Whether the frame's underlays can be shown, once the GPU has drawn them or is taking too long.
  func underlaysDrawn(within limit: UInt64 = 100) -> Bool {
    if let drawn { return drawn }
    guard let fence, let event = signal?.event else { return true }
    guard late == nil else {
      let done = event.signaledValue >= fence
      drawn = done
      if done { misses = 0 }
      return done
    }
    let done = event.wait(untilSignaledValue: fence, timeoutMS: limit)
    drawn = done
    misses = done ? 0 : misses + 1
    guard !done else { return true }
    late = fence
    event.notify(Self.listener, atValue: fence) { [weak self] _, _ in
      // While the GPU stays behind, waiting for one frame after another would hold the main thread for good.
      let rest = self?.misses ?? 0 > 1 ? 1.0 : 0
      DispatchQueue.main.asyncAfter(deadline: .now() + rest) {
        guard let self, self.late == fence else { return }
        self.late = nil
        self.redraw()
      }
    }
    return false
  }
  private static let listener = MTLSharedEventListener(dispatchQueue: .main)
  var visible: Bool { !views.isEmpty }

  func show(
    in parent: NSView, key: UInt64, frame: NSRect, radius: CGFloat, alpha: CGFloat, dark: Bool, shell: Bool
  ) {
    guard #available(macOS 26.0, *) else { return }
    guard !frame.isEmpty else {
      underlays.removeValue(forKey: key)?.removeFromSuperview()
      views.removeValue(forKey: key)?.removeFromSuperview()
      return
    }
    var box = frame
    if !parent.isFlipped { box.origin.y = parent.bounds.maxY - frame.maxY }
    let view = views[key]
    let glass = view as? Backing ?? Backing(frame: box)
    if view == nil {
      glass.style = .regular
      glass.wantsLayer = true
      // Each submenu goes above its parent, below the shared Metal canvas.
      let front = parent.subviews.last { $0 is Backing }
      parent.addSubview(glass, positioned: front == nil ? .below : .above, relativeTo: front)
      // Between the window's vibrancy (-1) and Rune's Metal layer (0).
      if shell { glass.layer?.zPosition = -0.5 }
      views[key] = glass
    }
    if let view = underlays[key], let drawable = view.next {
      if view.superview == nil {
        view.frame = parent.bounds
        parent.addSubview(view, positioned: .below, relativeTo: glass)
        if shell { view.layer?.zPosition = -0.75 }
      }
      // Rune has submitted both passes: include this presentation in the same transaction.
      if underlaysDrawn() {
        drawable.present()
        shown += 1
      }
      view.next = nil
    } else {
      underlays.removeValue(forKey: key)?.removeFromSuperview()
    }
    if glass.frame != box { glass.frame = box }
    if glass.cornerRadius != radius { glass.cornerRadius = radius }
    if glass.alphaValue != alpha { glass.alphaValue = alpha }
    let name: NSAppearance.Name = dark ? .darkAqua : .aqua
    if glass.appearance?.name != name { glass.appearance = NSAppearance(named: name) }
  }
}
