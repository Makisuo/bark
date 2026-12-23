import AppKit

// A page's `alert`, `confirm` and `prompt`, as either engine's pages show them: WebKit's and Chromium's
// each import this module, never each other.

/// Brings Bark in front of the other apps, as showing a window of its own does, unless the run is headless
/// (`Headless.swift`): it runs beside a person's own work, and the active app would take their typing.
/// Only the window just made key (and main) comes forward, never all of Bark's: a Little Arc opened from
/// another app stays apart from the main window, as Arc's does. `NSApp.activate` would raise them all.
public func activateApp() {
  // Without `.activateAllWindows`, activation brings forward only the key and main windows.
  if !headless && !Handoff.staysBehind { NSRunningApplication.current.activate(options: .activateIgnoringOtherApps) }
}

/// A site as a certificate, a sign-in or a dialog names it: the port only when it is not the scheme's own.
public func site(_ host: String, _ port: Int, secure: Bool = true) -> String {
  port == 0 || port == (secure ? 443 : 80) ? host : "\(host):\(port)"
}

/// A page's dialogs: sheets over the page's window, one at a time for a page and the windows it opened,
/// and only while the page is on screen. Each is answered exactly once, however it ends, since the engine
/// keeps the page's script waiting on it.
public final class PageDialogs {
  private struct Dialog {
    let view: NSView
    let alert: NSAlert
    /// Whether the first button was pressed, as the page hears it.
    let done: (Bool) -> Void
  }
  private var waiting = [Dialog]()
  private var showing: Dialog?
  /// How many dialogs the page asked for one after another, and when the last of them ended. A
  /// page past `burst` of them, each asked within `pause` of the last, is answered at once without
  /// a sheet until it pauses, as browsers stop a page "creating additional dialogs": a page that
  /// asks again whenever it is answered would otherwise hold the window.
  private var streak = 0
  private var lastEnded: CFTimeInterval = -.infinity
  private let burst = 3
  private let pause: CFTimeInterval = 3

  public init() {}

  /// "example.com says", as browsers title what a page says, so it does not read as Bark's own.
  public static func title(host: String, port: Int, secure: Bool, mainFrame: Bool) -> String {
    if host.isEmpty { return "This page says" }
    let who = site(host, port, secure: secure)
    return mainFrame ? "\(who) says" : "An embedded page at \(who) says"
  }

  /// Whether the page may put up another sheet now, a print's among them: not past its burst. One that is not
  /// a dialog here says when it ended (`ended`).
  public func mayAsk() -> Bool {
    let now = CACurrentMediaTime()
    let pressing = showing != nil || !waiting.isEmpty || now - lastEnded < pause
    streak = pressing ? streak + 1 : 1
    if streak > burst { lastEnded = now }
    return streak <= burst
  }

  public func ended() { lastEnded = CACurrentMediaTime() }

  public func ask(
    _ view: NSView, title: String, _ message: String, buttons: [String],
    field: NSTextField? = nil, _ done: @escaping (Bool) -> Void
  ) {
    // Dismissed as a person would: an alert is done, a question is "Cancel", a prompt is `null`.
    guard mayAsk() else { return done(false) }
    let alert = NSAlert()
    alert.messageText = title
    // A page can say as much as it likes. The sheet's buttons have to stay on screen.
    alert.informativeText = message.count > 1200 ? String(message.prefix(1200)) + "…" : message
    for button in buttons { alert.addButton(withTitle: button) }
    if let field {
      alert.accessoryView = field
      alert.window.initialFirstResponder = field
    }
    waiting.append(Dialog(view: view, alert: alert, done: done))
    advance()
  }

  /// Shows the next one whose page is on screen. A page out of sight waits until it is shown.
  public func advance() {
    guard showing == nil,
      let index = waiting.firstIndex(where: {
        $0.view.window != nil && !$0.view.isHiddenOrHasHiddenAncestor
      }), let window = waiting[index].view.window
    else { return }
    let dialog = waiting.remove(at: index)
    showing = dialog
    dialog.alert.beginSheetModal(for: window) { [weak self] response in
      self?.showing = nil
      self?.ended()
      dialog.done(response == .alertFirstButtonReturn)
      self?.advance()
    }
    // A smoke run has nobody to press the button.
    if smokeRun {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak window] in
        window?.endSheet(dialog.alert.window, returnCode: .alertFirstButtonReturn)
      }
    }
  }

  /// The page is gone, or its process is: nothing is left to hear an answer but the engine.
  public func dismiss() {
    let unseen = waiting
    waiting = []
    for dialog in unseen { dialog.done(false) }
    if let showing { showing.alert.window.sheetParent?.endSheet(showing.alert.window, returnCode: .cancel) }
  }
}
