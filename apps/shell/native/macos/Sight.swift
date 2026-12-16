import AppKit
import BarkHost
import CoreGraphics

/// What the window server says of a browser window, for automatic Picture in Picture: the shell decides
/// whether it is out of sight (`picture-in-picture.ts`). Every frame is in
/// the window server's space: points from the main display's top left.
enum Sight {
  /// Hiding Bark (⌘H) is under way: `NSApp.isHidden` may not say so yet as the app resigns.
  private(set) static var hiding = false

  static func install() {
    let center = NotificationCenter.default
    _ = center.addObserver(forName: NSApplication.willHideNotification, object: nil, queue: .main) {
      _ in hiding = true
    }
    _ = center.addObserver(forName: NSApplication.didUnhideNotification, object: nil, queue: .main) {
      _ in hiding = false
    }
  }

  /// The `Sight` event's fields for `window`: whether it is on screen, whether Bark is hidden, its frame,
  /// the windows in front of it (front last), and the displays' frames.
  static func of(_ window: NSWindow) -> Object {
    // A window the window server has no number for yet (never ordered in) or any more is off screen.
    guard window.windowNumber > 0, let number = CGWindowID(exactly: window.windowNumber) else {
      return [
        "onScreen": false, "hidden": NSApp.isHidden || hiding, "frame": rect(.zero), "inFront": [],
        "displays": [],
      ]
    }
    let pid = Int(ProcessInfo.processInfo.processIdentifier)
    let own = (CGWindowListCopyWindowInfo([.optionIncludingWindow], number) as? [Object])?.first
    let above = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow], number) as? [Object] ?? []
    let inFront: [Object] = above.reversed().compactMap { listed in
      guard let frame = frame(listed) else { return nil }
      return [
        "frame": rect(frame),
        "alpha": (listed[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1,
        "layer": (listed[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0,
        "owner": listed[kCGWindowOwnerName as String] as? String ?? "",
        "own": (listed[kCGWindowOwnerPID as String] as? NSNumber)?.intValue == pid,
      ]
    }
    let primary = NSScreen.screens.first?.frame.height ?? 0
    return [
      "onScreen": own?[kCGWindowIsOnscreen as String] as? Bool ?? false,
      "hidden": NSApp.isHidden || hiding,
      "frame": rect(own.flatMap(frame) ?? .zero),
      "inFront": inFront,
      // AppKit's screens start at the main display's bottom left, the window server's at its top left.
      "displays": NSScreen.screens.map { screen in
        let f = screen.frame
        return rect(CGRect(x: f.minX, y: primary - f.maxY, width: f.width, height: f.height))
      },
    ]
  }

  private static func frame(_ listed: Object) -> CGRect? {
    guard let bounds = listed[kCGWindowBounds as String] as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: bounds)
  }

  private static func rect(_ r: CGRect) -> Object {
    ["x": r.minX, "y": r.minY, "width": r.width, "height": r.height]
  }
}

/// Chromium's Picture in Picture window never takes the keys, yet AppKit kept it in the window cycle: ⌘`
/// from the browser window could pick it, and nothing came forward. It floats over every
/// desktop at the floating level, and is none of Bark's own windows: once it shows, it leaves the cycle
/// and the Window menu.
enum PictureInPictureCycle {
  static func install(isBarks: @escaping (NSWindow) -> Bool) {
    _ = NotificationCenter.default.addObserver(
      forName: NSWindow.didChangeOcclusionStateNotification, object: nil, queue: .main
    ) { note in
      guard let window = note.object as? NSWindow, !isBarks(window), isPictureInPicture(window)
      else { return }
      // The two are exclusive: AppKit refuses a window with both.
      window.collectionBehavior.remove(.participatesInCycle)
      window.collectionBehavior.insert(.ignoresCycle)
      window.isExcludedFromWindowsMenu = true
    }
  }

  /// A floating window over every desktop, of no parent: how Chromium shows its Picture in Picture player.
  static func isPictureInPicture(_ window: NSWindow) -> Bool {
    window.parent == nil && window.level == .floating
      && window.collectionBehavior.contains(.canJoinAllSpaces)
  }
}
