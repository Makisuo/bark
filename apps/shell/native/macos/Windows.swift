import AppKit
import BarkHost

/// Applies the shell's `fullScreenable` flag to a window's collection behavior: macOS 26 refuses
/// native full screen unless `.fullScreenPrimary` is explicitly set (winit leaves it at 0).
func fullScreenBehavior(
  _ current: NSWindow.CollectionBehavior, fullScreenable: Bool
) -> NSWindow.CollectionBehavior {
  var next = current
  if fullScreenable {
    next.remove(.fullScreenNone)
    next.insert(.fullScreenPrimary)
  } else {
    next.remove(.fullScreenPrimary)
    next.insert(.fullScreenNone)
  }
  return next
}

final class Surface: NSView { override var isFlipped: Bool { true } }
final class Host: NSObject, NSWindowDelegate {
  var promotesOnZoom = false
  let window: NSWindow
  let id: Int
  init(_ id: Int, _ cmd: Object) {
    self.id = id
    promotesOnZoom = cmd["role"] as? String == "little"
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: cmd.number("width"), height: cmd.number("height")),
      styleMask: [.titled, .resizable, .closable, .miniaturizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    super.init()
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.minSize = NSSize(width: cmd.number("minWidth"), height: cmd.number("minHeight"))
    window.collectionBehavior = fullScreenBehavior(
      window.collectionBehavior, fullScreenable: cmd["fullScreenable"] as? Bool != false)
    window.title = "Bark"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.contentView = Surface()
    window.center()
  }
  func windowShouldZoom(_ window: NSWindow, toFrame newFrame: NSRect) -> Bool {
    // Let Little Arc perform its own growth into a tab from the current frame.
    guard promotesOnZoom else { return true }
    emit("Maximized", id)
    return false
  }
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    emit("Close", id)
    return false
  }
  func windowDidMove(_ notification: Notification) { publishBounds() }
  func windowDidResize(_ notification: Notification) { publishBounds() }
  func publishBounds() {
    guard let size = window.contentView?.bounds.size else { return }
    let origin = window.contentRect(forFrameRect: window.frame).origin
    emit("Size", id, ["x": origin.x, "y": origin.y, "width": size.width, "height": size.height])
  }
  func windowDidBecomeKey(_ notification: Notification) { emit("Key", id, ["active": true]) }
  func windowDidResignKey(_ notification: Notification) { emit("Key", id, ["active": false]) }
  func windowDidMiniaturize(_ notification: Notification) { emit("Minimized", id, ["value": true]) }
  func windowDidDeminiaturize(_ notification: Notification) {
    emit("Minimized", id, ["value": false])
  }
  func windowDidEnterFullScreen(_ notification: Notification) {
    emit("FullScreen", id, ["value": true])
  }
  func windowDidExitFullScreen(_ notification: Notification) {
    emit("FullScreen", id, ["value": false])
  }
}
private var windows = [Int: Host]()

/// Full screen as the shell last asked for it, per window. macOS ignores `toggleFullScreen` while the
/// window is still animating in or out, so a request made mid-animation (a page that leaves full screen a
/// moment after entering it) would strand the window: it is kept here and applied once the animation ends.
private var wantedFullScreen = [ObjectIdentifier: Bool]()
private var settlingFullScreen = Set<ObjectIdentifier>()
private var fullScreenObservers = [ObjectIdentifier: [NSObjectProtocol]]()

/// Puts `window` in or out of full screen, now or as soon as an animation under way ends.
func setFullScreen(_ window: NSWindow, _ value: Bool) {
  let key = ObjectIdentifier(window)
  wantedFullScreen[key] = value
  if fullScreenObservers[key] == nil {
    let center = NotificationCenter.default
    var tokens = [NSObjectProtocol]()
    for name in [NSWindow.willEnterFullScreenNotification, NSWindow.willExitFullScreenNotification] {
      tokens.append(
        center.addObserver(forName: name, object: window, queue: .main) { [weak window] _ in
          settlingFullScreen.insert(key)
          // A transition that fails posts no `did` notification (only the delegate hears it): let go of
          // it after longer than any animation takes.
          DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
            guard let window, settlingFullScreen.remove(key) != nil, let wanted = wantedFullScreen[key]
            else { return }
            applyFullScreen(window, wanted)
          }
        })
    }
    for name in [NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification] {
      tokens.append(
        center.addObserver(forName: name, object: window, queue: .main) { [weak window] _ in
          settlingFullScreen.remove(key)
          // Asked for the other way while it animated: go there now, on the next turn of the run loop.
          DispatchQueue.main.async {
            guard let window, let wanted = wantedFullScreen[key] else { return }
            applyFullScreen(window, wanted)
          }
        })
    }
    tokens.append(
      center.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) {
        _ in
        wantedFullScreen.removeValue(forKey: key)
        settlingFullScreen.remove(key)
        if let saved = fullScreenObservers.removeValue(forKey: key) {
          for token in saved { center.removeObserver(token) }
        }
      })
    fullScreenObservers[key] = tokens
  }
  applyFullScreen(window, value)
}

private func applyFullScreen(_ window: NSWindow, _ value: Bool) {
  let key = ObjectIdentifier(window)
  // `willEnter`/`willExit` mark the animation as it starts; a window that cannot go full screen posts
  // neither, and is left as it is.
  guard !settlingFullScreen.contains(key), window.styleMask.contains(.fullScreen) != value else { return }
  window.toggleFullScreen(nil)
}
public func secondaryWindow(_ id: Int) -> NSWindow? { windows[id]?.window }
public func secondaryId(_ window: NSWindow?) -> Int? {
  windows.first(where: { $0.value.window === window })?.key
}

/// Secondary windows belong to the desktop, even when they contain only UI.
public func windowCommand(_ op: String, _ id: Int, _ cmd: Object) -> Bool {
  let window = windows[id]?.window
  let value = cmd["value"] as? Bool ?? false
  switch op {
  case "window":
    let host = Host(id, cmd)
    windows[id] = host
    host.publishBounds()
  case "frame":
    if let window { window.setFrame(window.frameRect(forContentRect: cmd.rect), display: true) }
  case "buttons":
    for button: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
      window?.standardWindowButton(button)?.isHidden = !value
    }
  case "show":
    window?.makeKeyAndOrderFront(nil)
    activateApp()
  case "showInactive": window?.orderBack(nil)
  case "focusWindow": window?.makeKey()
  case "giveFocusBack":
    if let window, let app = cmd["app"] as? String { SourceApp.giveBack(app, from: window) }
  case "close":
    if let closed = windows.removeValue(forKey: id)?.window { SourceApp.close(closed) }
  case "fullscreen":
    if let window { setFullScreen(window, value) }
  case "minimize": window?.miniaturize(nil)
  case "maximize":
    // Match a title-bar double-click without synchronously animating a
    // simulated press of the green button before the delegate sees it.
    window?.zoom(nil)
  default: return false
  }
  return true
}

/// For `cargo test`: verifies macOS window full-screen collection behavior (`fullScreenPrimary` vs
/// `fullScreenNone`) without touching AppKit off the main thread. 0 on success.
@_cdecl("bark_fullscreen_check")
public func fullscreenCheck() -> Int32 {
  let primary = fullScreenBehavior([], fullScreenable: true)
  guard primary.contains(.fullScreenPrimary), !primary.contains(.fullScreenNone) else { return 1 }
  let optedOut = fullScreenBehavior(primary, fullScreenable: false)
  guard optedOut.contains(.fullScreenNone), !optedOut.contains(.fullScreenPrimary) else { return 2 }
  return 0
}
