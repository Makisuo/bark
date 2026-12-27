import AppKit

// When an update's new Bark takes over from the stand-in, and when it joins the Dock: `<dir> [full-screen]`,
// each said with the seconds since the process started. Nothing is shown and nothing takes the focus: the
// window only says it was ordered in, and the app that it was asked to join the Dock or go in front.
private let began = CACurrentMediaTime()
private var policy = NSApplication.ActivationPolicy.prohibited
private var said = Set<String>()

private func say(_ what: String) {
  said.insert(what)
  print(what, String(format: "%.2f", CACurrentMediaTime() - began))
}

private final class Unseen: NSWindow {
  override var isVisible: Bool { true }
  override func orderFront(_ sender: Any?) { say("shown") }
  override func makeKeyAndOrderFront(_ sender: Any?) {}
  override func toggleFullScreen(_ sender: Any?) { say("full-screen") }
}

@main
struct DockCheck {
  static func main() throws {
    _ = began
    let app: AnyClass = NSApplication.self
    swap(
      app, #selector(NSApplication.activate(ignoringOtherApps:)),
      to: { (_: NSApplication, _: Bool) in } as @convention(block) (NSApplication, Bool) -> Void)
    swap(
      app, NSSelectorFromString("activate"),
      to: { (_: NSApplication) in } as @convention(block) (NSApplication) -> Void)
    swap(
      app, #selector(NSApplication.activationPolicy),
      to: { (_: NSApplication) in policy }
        as @convention(block) (NSApplication) -> NSApplication.ActivationPolicy)
    swap(
      app, #selector(NSApplication.setActivationPolicy(_:)),
      to: { (_: NSApplication, next: NSApplication.ActivationPolicy) in
        policy = next
        say(next == .regular ? "joined" : "hidden")
        return true
      } as @convention(block) (NSApplication, NSApplication.ActivationPolicy) -> Bool)
    if CommandLine.arguments.contains("full-screen") {
      let saved: [String: Any] = [
        "frame": [0.0, 0.0, 320.0, 200.0], "fullScreen": true, "at": Date().timeIntervalSince1970,
      ]
      let file = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent("handoff.json")
      try JSONSerialization.data(withJSONObject: saved).write(to: file)
    }
    startBehind()
    NSApplication.shared.finishLaunching()
    let window = Unseen(
      contentRect: NSRect(x: 0, y: 0, width: 320, height: 200), styleMask: [.borderless], backing: .buffered,
      defer: true)
    window.isReleasedWhenClosed = false
    Handoff.coverAtLaunch(window)
    // The shell has drawn.
    Handoff.reveal()
    // As long as it takes on a busy machine, and a moment more for anything said twice.
    let deadline = Date(timeIntervalSinceNow: 20)
    while !said.isSuperset(of: ["shown", "joined"]) && Date() < deadline {
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
    }
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.3))
  }
}
