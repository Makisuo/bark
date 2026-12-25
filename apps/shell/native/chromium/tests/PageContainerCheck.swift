import AppKit

/// Chromium's view of a page, which takes the keyboard as its renderer's does.
private final class Renderer: NSView {
  override var acceptsFirstResponder: Bool { true }
}

// No window is ordered in and the app is never hidden: AppKit's own notifications are posted by hand.
@main
struct PageContainerCheck {
  @MainActor static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.borderless],
      backing: .buffered, defer: true)
    let views = (0..<3).map { _ in ChromiumView(frame: NSRect(x: 0, y: 0, width: 400, height: 300)) }
    let (page, behind, driven) = (views[0], views[1], views[2])
    for view in views { window.contentView?.addSubview(view) }
    let renderer = Renderer()
    page.addSubview(renderer)
    behind.shown = false
    driven.driven = true
    window.makeFirstResponder(renderer)
    var returns = 0
    page.returned = { returns += 1 }

    func post(_ name: Notification.Name) { NotificationCenter.default.post(name: name, object: app) }
    func say(_ when: String) {
      let hidden = views.map { $0.isHidden ? "hidden" : "shown" }.joined(separator: " ")
      print("\(when): \(hidden), keyboard \(window.firstResponder === renderer), returned \(returns)")
    }
    say("in sight")
    post(NSApplication.didHideNotification)
    say("app hidden")
    // The tab in front changes and the agent lets go meanwhile.
    behind.shown = true
    driven.driven = false
    say("changed")
    post(NSApplication.willUnhideNotification)
    say("back")
  }
}
