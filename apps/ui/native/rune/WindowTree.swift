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

/// The content of Rune's own window as a reader meets it: the shell, then each page, then what
/// is open over them.
enum WindowTree {
  private static weak var shell: NSView?
  private static weak var stack: NSView?
  private static weak var toast: NSView?
  private static var waiting = [NSWindow]()
  /// While Rune's view is asked what is under a point.
  private static var pointing = false

  /// `shell` is Rune's view, `stack` the view that holds the pages and surfaces over it.
  static func install(shell: NSView, stack: NSView, toast: NSView) {
    guard self.shell == nil else { return }
    let children = #selector(NSView.accessibilityChildren)
    // Rune's class for the view, whose answer is its own. A view that answers as every view does has no tree to add to.
    guard let type = implementer(of: children, for: shell, under: NSView.self) else { return }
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
        // Before its own tree Rune asks AppKit, which takes the first of these whose box has the point,
        // often a container. `element` has asked all that is not in that tree.
        if pointing { return [] }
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
        guard over == nil, under else { return over }
        pointing = true
        defer { pointing = false }
        return own(view, hit, point)?.takeUnretainedValue()
      }
      class_replaceMethod(type, hit, imp_implementationWithBlock(top), method_getTypeEncoding(method))
    }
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

  /// What is under a point of the screen in the toast and the views over the shell, topmost first, and
  /// whether the shell is there to ask when nothing is. A surface is clear wherever it draws
  /// no part: there it answers with its tree's root, and the view under it is asked. A sheet's
  /// root is the answer when nothing under it can be reached. The root has no identifier, as some
  /// parts have none (a menu button's words), but is in what the view is in, and those in a part.
  private static func element(at screen: NSPoint) -> (over: AnyObject?, shell: Bool) {
    guard let stack, let window = stack.window else { return (nil, true) }
    let point = stack.convert(window.convertPoint(fromScreen: screen), from: nil)
    let (views, under) = reachable()
    if under, let toast, !toast.isHidden, toast.accessibilityFrame().contains(screen) { return (toast, true) }
    var clear: AnyObject?
    for view in views.reversed() where view.frame.contains(point) {
      let hit = view.accessibilityHitTest(screen) as AnyObject?
      guard view is SurfaceView else { return (hit, under) }
      let part = hit as? NSAccessibilityProtocol
      let root = part?.accessibilityParent() as AnyObject? === view.accessibilityParent() as AnyObject?
      if part?.accessibilityIdentifier() != nil || !root { return (hit, under) }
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
