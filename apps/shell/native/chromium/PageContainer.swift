import AppKit

/// The container of a Chromium page (`Pages.swift`), which Chromium's own view fills.
///
/// It is hidden while Bark is (⌘H). AppKit says then that the window is out of sight, which stops a WebKit
/// page, but Chromium went on taking its page for visible: it drew every frame, and ran timers and videos at
/// full speed, for a window nobody saw. A hidden view is what tells it, as for a tab put away.
final class ChromiumView: NSView {
  /// Whether the shell shows the page.
  var shown = true { didSet { settle() } }
  /// Whether an agent drives the page, which keeps drawing for it while Bark is hidden.
  var driven = false { didSet { settle() } }
  /// Called when Bark is back and the page shows again.
  var returned: () -> Void = {}
  /// Gives the page the keyboard (`focusPage`).
  var refocus: () -> Void = {}
  /// Whether Bark is hidden.
  private var away = NSApplication.shared.isHidden
  /// Whether a view inside had the keyboard as Bark was hidden, and which: AppKit takes it from a hidden view.
  private var hadKeyboard = false
  private weak var keyboard: NSView?

  /// The page's size when the picture being taken of it was asked for (`chromiumPicture`).
  var pictured: NSSize?

  override init(frame: NSRect) {
    super.init(frame: frame)
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(leave), name: NSApplication.didHideNotification, object: nil)
    // Before the window is back, so the page is already there in it.
    center.addObserver(
      self, selector: #selector(comeBack), name: NSApplication.willUnhideNotification, object: nil)
    // For a page made after that, while the app still counted as hidden.
    center.addObserver(
      self, selector: #selector(comeBack), name: NSApplication.didUnhideNotification, object: nil)
    settle()
  }
  required init?(coder: NSCoder) { nil }

  @objc private func leave() {
    if let focused = window?.firstResponder as? NSView, focused.isDescendant(of: self) {
      hadKeyboard = true
      keyboard = focused
    }
    away = true
    settle()
  }

  @objc private func comeBack() {
    guard away else { return }
    away = false
    settle()
    let (had, focused) = (hadKeyboard, keyboard)
    hadKeyboard = false
    keyboard = nil
    guard !isHidden else { return }
    // Never from what took the keyboard meanwhile.
    if had, let window, window.firstResponder === window {
      // Chromium draws the page in another view once it went to another site, and may keep the last one, hidden.
      if let focused, focused.isDescendant(of: self), !focused.isHiddenOrHasHiddenAncestor {
        window.makeFirstResponder(focused)
      } else {
        refocus()
      }
    }
    returned()
  }

  private func settle() {
    let hide = !shown || (away && !driven)
    if isHidden != hide { isHidden = hide }
  }

  override var isFlipped: Bool { true }
  // A reader stops on the page, as on a `WKWebView`, and finds Chromium's tree of it inside.
  override func isAccessibilityElement() -> Bool { true }
  override func accessibilityRole() -> NSAccessibility.Role? { .group }
  override func didAddSubview(_ subview: NSView) {
    super.didAddSubview(subview)
    subview.frame = bounds
    subview.autoresizingMask = [.width, .height]
  }
}
