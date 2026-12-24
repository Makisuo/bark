import AppKit
import ObjectiveC

/// One clear point, off every display: ordered in with the guard gone, nobody could see or click it.
private final class Unseen: NSPanel {
  static func make() -> Unseen {
    let panel = Unseen(
      contentRect: NSRect(x: -30000, y: -30000, width: 1, height: 1), styleMask: [.borderless],
      backing: .buffered, defer: false)
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    return panel
  }
  override func constrainFrameRect(_ frame: NSRect, to screen: NSScreen?) -> NSRect { frame }
  // An app-modal window is centred as it comes up.
  override func setFrameOrigin(_ point: NSPoint) {}
  override func center() {}

  /// How clear it is, and whether clicks pass through it.
  var seen: String { "\(alphaValue) \(ignoresMouseEvents)" }
}

@main
struct HeadlessCheck {
  @MainActor static func main() {
    precondition(headless)
    let app = NSApplication.shared
    precondition(app.activationPolicy() != .regular)
    switch CommandLine.arguments.dropFirst().first {
    case "modal": modal(app)
    case "shown": shown(app)
    default: key()
    }
  }

  /// An app-modal window, which AppKit orders in by private calls, as it does CEF's own alerts.
  @MainActor static func modal(_ app: NSApplication) {
    installHeadless()
    let alert = NSAlert().window
    print("alert \(alert.alphaValue) \(alert.ignoresMouseEvents)")
    let panel = Unseen.make()
    let session = app.beginModalSession(for: panel)
    print("modal \(panel.isVisible) \(panel.seen)")
    app.updateWindows()
    app.endModalSession(session)
    panel.orderOut(nil)
  }

  /// A window made clear and then shown by some way the guard does not know.
  @MainActor static func shown(_ app: NSApplication) {
    installHeadless()
    let panel = Unseen.make()
    panel.orderFront(nil)
    let selector = #selector(setter: NSWindow.alphaValue)
    typealias Call = @convention(c) (NSWindow, Selector, CGFloat) -> Void
    unsafeBitCast(original(NSWindow.self, selector), to: Call.self)(panel, selector, 1)
    print("before \(panel.alphaValue)")
    app.updateWindows()
    app.updateWindows()
    print("after \(panel.seen)")
    panel.orderOut(nil)
  }

  // Intercept both AppKit entry points before Bark wraps them. No window is ever ordered in,
  // including if the headless guard regresses and forwards the key-window request unchanged.
  @MainActor static func key() {
    let window = NSWindow(
      contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: true)
    var orders = [String]()
    func record(_ selector: Selector, _ name: String) {
      guard let method = class_getInstanceMethod(NSWindow.self, selector) else {
        fatalError("Missing window method")
      }
      let spy: @convention(block) (NSWindow, Any?) -> Void = { _, _ in orders.append(name) }
      method_setImplementation(method, imp_implementationWithBlock(spy))
    }
    record(#selector(NSWindow.makeKeyAndOrderFront(_:)), "key")
    record(#selector(NSWindow.orderFront(_:)), "front")
    // Nor is an app made active, this one or another, by either way AppKit has.
    let app14 = NSSelectorFromString("activateFromApplication:options:")
    let activate = #selector(NSRunningApplication.activate(options:))
    let spy: @convention(block) (NSRunningApplication, UInt) -> Bool = { _, _ in
      orders.append("activate")
      return true
    }
    let spyFrom: @convention(block) (NSRunningApplication, NSRunningApplication, UInt) -> Bool = {
      _, _, _ in
      orders.append("activate from")
      return true
    }
    method_setImplementation(
      class_getInstanceMethod(NSRunningApplication.self, activate)!, imp_implementationWithBlock(spy))
    if #available(macOS 14, *) {
      method_setImplementation(
        class_getInstanceMethod(NSRunningApplication.self, app14)!,
        imp_implementationWithBlock(spyFrom))
    }
    installHeadless()
    precondition(!NSRunningApplication.current.activate(options: []))
    if #available(macOS 14, *) {
      precondition(!NSRunningApplication.current.activate(from: .current, options: []))
    }
    window.makeKeyAndOrderFront(nil)
    print(orders.joined(separator: ","))
    precondition(!window.isVisible && !window.isKeyWindow)
    precondition(window.alphaValue == 0 && window.ignoresMouseEvents)
  }
}
