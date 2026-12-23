import AppKit
import BarkHost

// What `Toast.swift` takes from the rest of the renderer.
enum SurfaceOp: Int32 { case glyph = 5 }
var driver = { (_: Int32, _: UnsafeMutableRawPointer?, _: Int32, _: Float, _: Float, _: Float, _: UnsafePointer<CChar>?) in 0.0 }
var surfaces = [Int: SurfaceView]()

/// A part of a tree in `parent`, which has a name of its own or not.
private func part(_ name: String?, _ box: NSRect, of view: NSView, in parent: Any?) -> NSAccessibilityElement {
  let part = NSAccessibilityElement()
  part.setAccessibilityRole(.group)
  part.setAccessibilityIdentifier(name)
  part.setAccessibilityFrame(view.window!.convertToScreen(view.convert(box, to: nil)))
  part.setAccessibilityParent(parent)
  return part
}

/// A surface as `reader.rs` answers for one. It covers the window, and draws two parts at its foot, only one
/// with a name. Anywhere else its tree answers with its root.
final class SurfaceView: NSView {
  let speaks = true
  private lazy var root = part(nil, bounds, of: self, in: accessibilityParent())
  private lazy var button = part("button", NSRect(x: 200, y: 0, width: 50, height: 40), of: self, in: root)
  private lazy var words = part(nil, NSRect(x: 250, y: 0, width: 50, height: 40), of: self, in: root)
  override var acceptsFirstResponder: Bool { true }
  override func accessibilityChildren() -> [Any]? { [root] }
  override func accessibilityHitTest(_ point: NSPoint) -> Any? {
    words.setAccessibilityLabel("words")
    return [button, words].first { $0.accessibilityFrame().contains(point) } ?? root
  }
}

/// A page: AppKit's own answer for a view that is an element.
private final class Page: NSView {
  override func isAccessibilityElement() -> Bool { true }
  override func accessibilityIdentifier() -> String { "page" }
}

/// Does as Rune's view (`rune-window/src/macos/a11y.rs`): its own parts and then its subviews', and under a
/// point what AppKit finds before what its own tree has there.
private class Shell: NSView {
  lazy var box = part("box", bounds, of: self, in: self)
  lazy var row = part("row", NSRect(x: 0, y: 0, width: 100, height: 40), of: self, in: self)
  override var acceptsFirstResponder: Bool { true }
  override dynamic func accessibilityChildren() -> [Any]? { [box] + (super.accessibilityChildren() ?? []) }
  override dynamic func accessibilityHitTest(_ point: NSPoint) -> Any? {
    let found = super.accessibilityHitTest(point) as AnyObject?
    // Neither the view nor what it is in says anything of the point.
    if let found, found !== self, found !== window, found !== NSApp { return found }
    return row.accessibilityFrame().contains(point) ? row : box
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
    let page = Page(frame: NSRect(x: 120, y: 60, width: 280, height: 240))
    let toast = ToastSurface(frame: .zero)
    toast.setAccessibilityIdentifier("toast")
    stack.addSubview(page)
    shell.addSubview(stack)
    shell.addSubview(toast)
    window.contentView = shell
    WindowTree.install(shell: shell, stack: stack, toast: toast)

    func expect(_ x: CGFloat, _ y: CGFloat, _ want: String?, _ place: String) {
      let hit = shell.accessibilityHitTest(window.convertPoint(toScreen: NSPoint(x: x, y: y)))
      let part = hit as? NSAccessibilityProtocol
      let name = part?.accessibilityIdentifier() ?? part?.accessibilityLabel()
      guard name != want else { return }
      print("\(place): met \(name ?? "nothing with a name"), not \(want ?? "nothing with a name")")
      exit(1)
    }
    expect(50, 20, "row", "on a row")
    expect(300, 200, "page", "on a page")
    let surface = SurfaceView(frame: frame)
    stack.addSubview(surface)
    surfaces[1] = surface
    expect(50, 20, "row", "on a row under the clear part of a surface")
    expect(300, 200, "page", "on a page under the clear part of a surface")
    expect(220, 20, "button", "on a part of a surface")
    expect(270, 20, "words", "on a part of a surface that has no identifier")

    // Over all of the window, with its pill 16 points from the foot in the middle.
    toast.surface = stack
    toast.update(["serial": 1, "text": "Copied", "overlay": 1])
    toast.place()
    expect(200, 30, "toast", "on the toast")
    expect(50, 20, "row", "on a row beside the toast")
    expect(300, 200, "page", "on a page beside the toast")

    // With the keyboard the surface is a sheet, and nothing under it is there.
    window.makeFirstResponder(surface)
    expect(220, 20, "button", "on a part of a sheet")
    expect(50, 20, nil, "on a row under a sheet")
    expect(300, 200, nil, "on a page under a sheet")
  }
}
