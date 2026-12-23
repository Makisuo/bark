import AppKit

// Restart to Update shows its progress in a window of the Bark that is about to quit, and Rune closes every
// window of the app as its loop ends. Closing must not release the window a second time: with
// `NSZombieEnabled`, the pool that drains after it traps on the extra release. Headless: nothing is shown.
@main
struct ProgressCheck {
  static func main() {
    installHeadless()
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let parent = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 320, height: 200), styleMask: [.borderless], backing: .buffered,
      defer: false)
    parent.isReleasedWhenClosed = false
    parent.orderFront(nil)
    let before = app.windows.count
    autoreleasepool {
      Handoff.showProgress(on: parent, dir: CommandLine.arguments[1])
      guard app.windows.count > before else { exit(2) }
      for window in app.windows { window.close() }
    }
    // The timer that takes the progress away outlives the close, and lets go of the window as it ends.
    autoreleasepool { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.2)) }
    print("closed")
  }
}
