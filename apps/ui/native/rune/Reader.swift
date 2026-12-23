import BarkHost
import AppKit

// A screen reader's way to what AppKit stacks over Rune's window view.
//
// Rune's view answers for its own tree, then lists whatever AppKit finds in its subviews, and its
// hit test finds nothing in them. It cannot know that a sheet hides what is under it, or which of
// its subviews are only drawn. So a page (an engine view) and a surface (an overlay, a Little
// Arc's toolbar or a mod's window, each drawn by a Rune runtime of its own) would not be in the
// window for VoiceOver as they are for the eye and the pointer.
//
// A surface answers AppKit from the tree Rust keeps of it (`reader.rs`), and `WindowTree` puts
// its parts, and each page, among the window's.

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

/// The content of Rune's own window as a reader meets it: the shell, then each page, then what
/// is open over them.
enum WindowTree {
  private static weak var shell: NSView?
  private static weak var stack: NSView?
  private static weak var toast: NSView?
  private static var waiting = [NSWindow]()

  /// `shell` is Rune's view, `stack` the view that holds the pages and surfaces over it.
  static func install(shell: NSView, stack: NSView, toast: NSView) {
    guard self.shell == nil else { return }
    let children = #selector(NSView.accessibilityChildren)
    // Rune's class for the view, under any that key-value observing put over it since: the one
    // whose answer is its own. A view that answers as every view does has no tree to add to.
    guard let type = answering(children, for: shell) else { return }
    (self.shell, self.stack, self.toast) = (shell, stack, toast)

    if let method = class_getInstanceMethod(type, children),
      let plain = class_getMethodImplementation(NSView.self, children)
    {
      typealias Answer = @convention(c) (AnyObject, Selector) -> Unmanaged<AnyObject>?
      // SAFETY: `accessibilityChildren` takes no argument and returns an autoreleased array.
      let own = unsafeBitCast(method_getImplementation(method), to: Answer.self)
      // SAFETY: as above, and `NSView`'s own answers for any view.
      let subviews = unsafeBitCast(plain, to: Answer.self)
      let all: @convention(block) (AnyObject) -> NSArray? = { view in
        let parts = own(view, children)?.takeUnretainedValue() as? [Any] ?? []
        guard view === WindowTree.shell, Thread.isMainThread else { return parts as NSArray }
        // Rune puts what AppKit finds in the subviews after its own parts. `elements` says which
        // of those a reader can reach, and in what order.
        let native = subviews(view, children)?.takeUnretainedValue() as? [Any] ?? []
        return elements(over: parts.dropLast(native.count)) as NSArray
      }
      class_replaceMethod(
        type, children, imp_implementationWithBlock(all), method_getTypeEncoding(method))
    }
    let hit = #selector(NSView.accessibilityHitTest(_:))
    if let method = class_getInstanceMethod(type, hit) {
      typealias Answer = @convention(c) (AnyObject, Selector, NSPoint) -> Unmanaged<AnyObject>?
      // SAFETY: `accessibilityHitTest:` takes a point and returns an autoreleased element.
      let own = unsafeBitCast(method_getImplementation(method), to: Answer.self)
      let top: @convention(block) (AnyObject, NSPoint) -> AnyObject? = { view, point in
        guard view === WindowTree.shell, Thread.isMainThread else {
          return own(view, hit, point)?.takeUnretainedValue()
        }
        let (over, under) = WindowTree.element(at: point)
        return over ?? (under ? own(view, hit, point)?.takeUnretainedValue() : nil)
      }
      class_replaceMethod(type, hit, imp_implementationWithBlock(top), method_getTypeEncoding(method))
    }
  }

  /// The class of `view` whose method for `question` is not the one it inherits, below `NSView`.
  private static func answering(_ question: Selector, for view: NSView) -> AnyClass? {
    var type: AnyClass? = object_getClass(view)
    while let each = type, each !== NSView.self, let parent = class_getSuperclass(each) {
      if class_getMethodImplementation(each, question)
        != class_getMethodImplementation(parent, question)
      {
        return each
      }
      type = parent
    }
    return nil
  }

  /// The views over the shell that can be reached, bottom first, and whether the shell under
  /// them can. A surface over the whole window that has the keyboard, or lies under what has
  /// it (Peek's frame under its page), is a sheet: it takes every press and every key, so
  /// nothing under it is there for a reader either. One that covers less (the find bar), or
  /// leaves the keyboard where it was (the downloads shown on hover), hides nothing.
  private static func reachable() -> (views: [NSView], shell: Bool) {
    guard let stack else { return ([], true) }
    let keyboard = stack.window?.firstResponder as? NSView
    var held = false
    var views = [NSView]()
    for view in stack.subviews.reversed() where !view.isHidden {
      held = held || keyboard?.isDescendant(of: view) == true
      guard let surface = view as? SurfaceView else {
        views.append(view)
        continue
      }
      guard surface.speaks else { continue }
      views.append(surface)
      if held && surface.frame.insetBy(dx: -1, dy: -1).contains(stack.bounds) {
        return (views.reversed(), false)
      }
    }
    return (views.reversed(), true)
  }

  private static func elements(over shell: ArraySlice<Any>) -> [Any] {
    let (views, under) = reachable()
    var all = under ? Array(shell) : []
    // A surface is no element itself, and a page is one: each gives what a reader stops on.
    all += NSAccessibility.unignoredChildren(from: views)
    if under, let toast, !toast.isHidden { all.append(toast) }
    return all
  }

  /// What is under a point of the screen in the views over the shell, topmost first, and
  /// whether the shell is there to ask when nothing is. A surface is clear wherever it draws
  /// no part: there it answers with its tree's root, which alone has no identifier, and the
  /// view under it is asked. A sheet's root is the answer when nothing under it can be reached.
  private static func element(at screen: NSPoint) -> (over: AnyObject?, shell: Bool) {
    guard let stack, let window = stack.window else { return (nil, true) }
    let point = stack.convert(window.convertPoint(fromScreen: screen), from: nil)
    let (views, under) = reachable()
    var clear: AnyObject?
    for view in views.reversed() where view.frame.contains(point) {
      let hit = view.accessibilityHitTest(screen) as AnyObject?
      guard view is SurfaceView else { return (hit, under) }
      if (hit as? NSAccessibilityProtocol)?.accessibilityIdentifier() != nil { return (hit, under) }
      clear = clear ?? hit
    }
    return (under ? nil : clear, under)
  }

  /// What a window holds changed: a surface opened, closed, took or gave up the keyboard, or
  /// began or stopped taking presses.
  /// A reader that has the window's parts by heart is told to look again, once per turn.
  static func changed(_ window: NSWindow?) {
    guard let window, !waiting.contains(where: { $0 === window }) else { return }
    waiting.append(window)
    DispatchQueue.main.async {
      waiting.removeAll { $0 === window }
      NSAccessibility.post(element: window, notification: .layoutChanged)
    }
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
