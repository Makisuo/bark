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
  private var event: MTLSharedEvent?
  /// What `event` reaches when the GPU has drawn the latest underlays. Nil when nothing need wait.
  private var fence: UInt64?
  /// Whether the GPU has drawn the latest underlays, waited for once a frame however many there are. A frame
  /// it never finishes keeps the picture before it, and the main thread moving.
  private var drawn: Bool?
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
    if event?.device !== device { event = device.makeSharedEvent() }
    guard let event else { return nil }
    let value = max(event.signaledValue, issued) + 1
    issued = value
    fence = value
    return (event, value)
  }
  private var issued: UInt64 = 0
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
      let drawn = drawn ?? fence.map { event?.wait(untilSignaledValue: $0, timeoutMS: 100) ?? false } ?? true
      self.drawn = drawn
      if drawn { drawable.present() }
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
