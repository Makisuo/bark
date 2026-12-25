import AppKit
import ObjectiveC

/// Chromium's view of a page, which takes the keyboard as its renderer's does.
private final class Renderer: NSView {
  override var acceptsFirstResponder: Bool { true }
}

/// What `NSApp.isHidden` answers here.
private var appHidden = false

// No window is ordered in and the app is never hidden: AppKit's own notifications are posted by hand, and
// `isHidden` answers as it would then.
@main
struct PageContainerCheck {
  @MainActor static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let hidden: @convention(block) (AnyObject) -> ObjCBool = { _ in ObjCBool(appHidden) }
    class_replaceMethod(
      object_getClass(app), #selector(getter: NSApplication.isHidden), imp_implementationWithBlock(hidden),
      "B@:")

    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.borderless],
      backing: .buffered, defer: true)
    func container() -> (ChromiumView, Renderer) {
      let view = ChromiumView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
      let renderer = Renderer()
      view.addSubview(renderer)
      view.refocus = { [weak view] in window.makeFirstResponder(view?.subviews.first { !$0.isHidden }) }
      window.contentView?.addSubview(view)
      return (view, renderer)
    }
    func post(_ name: Notification.Name) { NotificationCenter.default.post(name: name, object: app) }
    func hide() {
      appHidden = true
      post(NSApplication.didHideNotification)
    }
    func unhide(between: () -> Void = {}) {
      post(NSApplication.willUnhideNotification)
      between()
      appHidden = false
      post(NSApplication.didUnhideNotification)
    }
    func state(_ view: NSView) -> String { view.isHidden ? "hidden" : "shown" }

    do {
      let (page, renderer) = container()
      let (behind, _) = container()
      let (driven, _) = container()
      behind.shown = false
      driven.driven = true
      window.makeFirstResponder(renderer)
      var returns = 0
      page.returned = { returns += 1 }
      func say(_ when: String) {
        print(
          "\(when): \([page, behind, driven].map(state).joined(separator: " ")),",
          "keyboard \(window.firstResponder === renderer), returned \(returns)")
      }
      say("in sight")
      hide()
      say("app hidden")
      // The tab in front changes and the agent lets go meanwhile.
      behind.shown = true
      driven.driven = false
      say("changed")
      unhide()
      say("back")
    }
    do {
      // The page went to another site meanwhile: Chromium draws it in another view, and keeps the last one,
      // hidden, to go back to, or lets it go.
      for kept in [true, false] {
        let (page, renderer) = container()
        window.makeFirstResponder(renderer)
        hide()
        if kept { renderer.isHidden = true } else { renderer.removeFromSuperview() }
        let next = Renderer()
        page.addSubview(next)
        unhide()
        print("another renderer, the last \(kept ? "kept" : "gone"): keyboard \(window.firstResponder === next)")
      }
    }
    do {
      let (_, renderer) = container()
      let (other, field) = container()
      window.makeFirstResponder(renderer)
      other.driven = true
      hide()
      window.makeFirstResponder(field)
      unhide()
      print("taken meanwhile: keyboard \(window.firstResponder === field)")
    }
    do {
      let (page, renderer) = container()
      window.makeFirstResponder(renderer)
      hide()
      page.shown = false
      unhide()
      print("not shown on return: \(state(page)), keyboard \(window.firstResponder === window)")
      page.shown = true
      hide()
      unhide()
      print("shown later: \(state(page)), keyboard \(window.firstResponder === window)")
    }
    do {
      hide()
      let (page, _) = container()
      print("made while hidden: \(state(page))")
      var late: ChromiumView?
      unhide { late = container().0 }
      print("back: \(state(page)), made as Bark comes back \(late.map(state) ?? "none")")
    }
  }
}
