import BarkHost
import AppKit

// A screen reader's way to a surface (an overlay, a Little Arc's toolbar or a mod's window, each drawn by
// a Rune runtime of its own), which answers AppKit from the tree Rust keeps of it (`reader.rs`).
// `WindowTree` puts its parts among the window's.

/// A surface's reader in Rust: the surface, what is asked (`Asks`), the view when it attaches,
/// and a point on the screen for a hit test. The answer is an autoreleased object, or nothing.
public typealias RuneReader =
  @convention(c) (Int32, Int32, UnsafeMutableRawPointer?, Double, Double) -> UnsafeMutableRawPointer?
var reader: RuneReader!

enum Asks: Int32 {
  case attach = 0
  case children, focused, hit
}

extension SurfaceView {
  func ask(_ question: Asks, at point: NSPoint = .zero) -> AnyObject? {
    // AppKit asks from another thread while the process queries itself. The tree is the main
    // thread's, and has no answer there.
    guard Thread.isMainThread else { return nil }
    let view = question == .attach ? Unmanaged.passUnretained(self).toOpaque() : nil
    guard let answer = reader(Int32(id), question.rawValue, view, point.x, point.y) else {
      return nil
    }
    // SAFETY: the reader answers with an autoreleased Objective-C object.
    return Unmanaged<AnyObject>.fromOpaque(answer).takeUnretainedValue()
  }
}

// The smoke run reads a window as an assistive client does: from the `NSWindow` down through
// `accessibilityChildren`, with no knowledge of what drew a part. `main.ts` asserts on what it met.
private enum Heard {
  static func window(_ window: NSWindow) -> Object {
    let focused = window.accessibilityFocusedUIElement as AnyObject?
    var owners = [ObjectIdentifier: Int]()
    for (id, surface) in surfaces where surface.window === window {
      for part in surface.accessibilityChildren() ?? [] {
        owners[ObjectIdentifier(part as AnyObject)] = id
      }
    }
    let parts = (window.accessibilityChildren() ?? []).map { part -> Object in
      var node = element(part, focused, 0)
      if let surface = owners[ObjectIdentifier(part as AnyObject)] { node["surface"] = surface }
      return node
    }
    var heard: Object = ["children": parts, "frame": rect(window.frame)]
    // Whatever has the keyboard, in the walk or not: one that is not would be out of the tree.
    if let focused { heard["focused"] = element(focused, nil, .max) }
    return heard
  }

  private static func rect(_ frame: NSRect) -> [CGFloat] {
    [frame.minX, frame.minY, frame.width, frame.height]
  }

  private static func element(_ part: Any, _ focused: AnyObject?, _ depth: Int) -> Object {
    var node: Object = ["type": NSStringFromClass(type(of: part as AnyObject))]
    if part as AnyObject === focused { node["focused"] = true }
    // A page's parts are its web process's, which this process cannot walk.
    if let page = part as? NSView, isPageView(page) {
      node["page"] = true
      node["frame"] = rect(page.accessibilityFrame())
      return node
    }
    guard let part = part as? NSAccessibilityProtocol else { return node }
    node["frame"] = rect(part.accessibilityFrame())
    if let role = part.accessibilityRole()?.rawValue { node["role"] = role }
    if let subrole = part.accessibilitySubrole()?.rawValue { node["subrole"] = subrole }
    for (name, words) in [
      ("label", part.accessibilityLabel()), ("title", part.accessibilityTitle()),
      ("id", part.accessibilityIdentifier()), ("help", part.accessibilityHelp()),
    ] {
      if let words, !words.isEmpty { node[name] = words }
    }
    if let value = part.accessibilityValue() { node["value"] = "\(value)" }
    if !part.isAccessibilityEnabled() { node["disabled"] = true }
    if part.isAccessibilitySelected() { node["selected"] = true }
    if part.isAccessibilityModal() { node["modal"] = true }
    if depth < 64, let children = part.accessibilityChildren(), !children.isEmpty {
      node["children"] = children.map { element($0, focused, depth + 1) }
    }
    return node
  }

  /// The part of `window` whose identifier is `key`, under the surface `owner` when one is given.
  static func part(_ key: String, in window: NSWindow, of owner: Int?) -> NSAccessibilityProtocol? {
    func find(_ parts: [Any], _ depth: Int) -> NSAccessibilityProtocol? {
      for part in parts {
        if let view = part as? NSView, isPageView(view) { continue }
        guard let part = part as? NSAccessibilityProtocol else { continue }
        if part.accessibilityIdentifier() == key { return part }
        if depth < 64, let found = find(part.accessibilityChildren() ?? [], depth + 1) {
          return found
        }
      }
      return nil
    }
    let roots = owner.map { surfaces[$0]?.accessibilityChildren() ?? [] }
    return find(roots ?? window.accessibilityChildren() ?? [], 0)
  }
}

/// The smoke run's two requests: `axRead` says what a reader meets in the window, and `axAct`
/// does to one part what a reader does (`press`, `value`, `increment`, `decrement`, `menu`).
func smokeReader(_ op: String, _ cmd: Object, _ window: NSWindow) -> Bool {
  guard op == "axRead" || op == "axAct" else { return false }
  guard smokeRun else { return true }
  let serial = cmd["serial"] as? Int ?? 0
  var answer: Object = [:]
  if op == "axRead" {
    answer = Heard.window(window)
  } else if let key = cmd["key"] as? String,
    let part = Heard.part(key, in: window, of: cmd["surface"] as? Int)
  {
    switch cmd["action"] as? String {
    case "press": answer["done"] = part.accessibilityPerformPress()
    case "increment": answer["done"] = part.accessibilityPerformIncrement()
    case "decrement": answer["done"] = part.accessibilityPerformDecrement()
    case "menu": answer["done"] = part.accessibilityPerformShowMenu()
    case "value":
      part.setAccessibilityValue(cmd["value"] as? String)
      answer["done"] = true
    default: answer["done"] = false
    }
  } else {
    answer["done"] = false
  }
  if let json = try? JSONSerialization.data(withJSONObject: answer),
    let line = String(data: json, encoding: .utf8)
  {
    writeLine("ax \(serial) \(line)")
  }
  return true
}
