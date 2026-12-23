import AppKit

private final class Cover: NSView, PointerCover {
  override var acceptsFirstResponder: Bool { true }
  // A surface keeps the moves over it (`SurfaceView`).
  override func mouseMoved(with event: NSEvent) {}
}

private final class Shell: NSView {
  var moves = 0
  override var acceptsFirstResponder: Bool { true }
  override func mouseMoved(with event: NSEvent) { moves += 1 }
}

/// Does as Rune's window (`rune-window/src/macos/window.rs`): once AppKit is done with a move, Rune's view
/// hears it too, unless it has the keyboard and heard it from AppKit.
private final class Window: NSWindow {
  // Sent as AppKit sends it, and not called straight, which would go past the relay.
  override dynamic func sendEvent(_ event: NSEvent) {
    super.sendEvent(event)
    guard event.type == .mouseMoved, let shell = contentView as? Shell, firstResponder !== shell else { return }
    shell.mouseMoved(with: event)
  }
}

// Run on the main thread, with a window that is never shown.
@main
struct PointerCheck {
  static func main() {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let box = NSRect(x: 0, y: 0, width: 400, height: 300)
    let window = Window(contentRect: box, styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.acceptsMouseMovedEvents = true
    let shell = Shell(frame: box)
    let cover = Cover(frame: NSRect(x: 200, y: 0, width: 200, height: 300))
    shell.addSubview(cover)
    window.contentView = shell
    let relay = PointerRelay.install(on: shell)
    relay.isKey = { _ in true }

    /// How often Rune's view hears of a move to `x`, sent to the window as each one is, while `holder` has
    /// the keyboard. `tracked` is whether AppKit fills the relay's tracking area with it as well.
    func heard(_ x: CGFloat, _ holder: NSView, tracked: Bool) -> Int {
      window.makeFirstResponder(holder)
      guard
        let event = NSEvent.mouseEvent(
          with: .mouseMoved, location: NSPoint(x: x, y: 50), modifierFlags: [], timestamp: 0,
          windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0)
      else { fatalError("No event") }
      precondition(event.window === window)
      shell.moves = 0
      if tracked { relay.mouseMoved(with: event) }
      window.sendEvent(event)
      return shell.moves
    }
    // A menu took the keyboard: nothing under it lights up as the pointer goes over it.
    for tracked in [true, false] { expect(heard(300, cover, tracked: tracked), 0, "over the menu") }
    // Beside it the rows still do.
    expect(heard(100, cover, tracked: false), 1, "beside the menu")
    // Rune's view has the keyboard, and AppKit tells it: the relay does not once more.
    expect(heard(100, shell, tracked: true), 1, "with the keyboard")
  }

  private static func expect(_ moves: Int, _ want: Int, _ place: String) {
    guard moves != want else { return }
    print("\(place): heard \(moves) times, not \(want)")
    exit(1)
  }
}
