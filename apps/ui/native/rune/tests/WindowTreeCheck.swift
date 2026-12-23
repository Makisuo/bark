import AppKit

/// A part of a tree: a row that has a name of its own, or the box that holds one.
private func part(_ name: String?, _ box: NSRect, in view: NSView) -> NSAccessibilityElement {
  let part = NSAccessibilityElement()
  part.setAccessibilityRole(.group)
  part.setAccessibilityIdentifier(name)
  part.setAccessibilityFrame(view.window!.convertToScreen(view.convert(box, to: nil)))
  part.setAccessibilityParent(view)
  return part
}

/// A surface that covers the window and draws nothing there, so its tree answers with its root.
final class SurfaceView: NSView {
  let speaks = true
  private lazy var root = part(nil, bounds, in: self)
  override var acceptsFirstResponder: Bool { true }
  override func accessibilityChildren() -> [Any]? { [root] }
  override func accessibilityHitTest(_ point: NSPoint) -> Any? { root }
}

/// Does as Rune's view (`rune-window/src/macos/a11y.rs`): its own parts and then its subviews', and under a
/// point what AppKit finds before what its own tree has there.
private class Shell: NSView {
  lazy var box = part("box", bounds, in: self)
  lazy var row = part("row", NSRect(x: 0, y: 0, width: 100, height: 40), in: self)
  override var acceptsFirstResponder: Bool { true }
  override dynamic func accessibilityChildren() -> [Any]? { [box] + (super.accessibilityChildren() ?? []) }
  override dynamic func accessibilityHitTest(_ point: NSPoint) -> Any? {
    let found = super.accessibilityHitTest(point) as AnyObject?
    // Neither the view nor what it is in says anything of the point.
    if let found, found !== self, found !== window, found !== NSApp { return found }
    return row.accessibilityFrame().contains(point) ? row : box
  }
}

/// A view over all of the window that says it is only where its pill is (`Toast.swift`).
private final class Toast: NSView {
  override func accessibilityFrame() -> NSRect {
    window!.convertToScreen(convert(NSRect(x: 150, y: 250, width: 100, height: 30), to: nil))
  }
}

// Run on the main thread, with a window that is never shown.
@main
struct WindowTreeCheck {
  static func main() {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let frame = NSRect(x: 0, y: 0, width: 400, height: 300)
    let window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let shell = Shell(frame: frame)
    let stack = NSView(frame: frame)
    let toast = Toast(frame: frame)
    toast.setAccessibilityElement(true)
    toast.setAccessibilityIdentifier("toast")
    toast.isHidden = true
    shell.addSubview(stack)
    shell.addSubview(toast)
    window.contentView = shell
    WindowTree.install(shell: shell, stack: stack, toast: toast)

    func expect(_ x: CGFloat, _ y: CGFloat, _ want: String?, _ place: String) {
      let hit = shell.accessibilityHitTest(window.convertPoint(toScreen: NSPoint(x: x, y: y)))
      let name = (hit as? NSAccessibilityProtocol)?.accessibilityIdentifier()
      guard name != want else { return }
      print("\(place): met \(name ?? "nothing with a name"), not \(want ?? "nothing with a name")")
      exit(1)
    }
    expect(50, 20, "row", "on a row")
    let surface = SurfaceView(frame: frame)
    stack.addSubview(surface)
    expect(50, 20, "row", "on a row under the clear part of a surface")
    toast.isHidden = false
    expect(200, 265, "toast", "on the toast")
    expect(50, 20, "row", "on a row beside the toast")
    // With the keyboard the surface is a sheet, and nothing under it is there.
    window.makeFirstResponder(surface)
    expect(50, 20, nil, "on a row under a sheet")
  }
}
