import AppKit

// The app a link came from, which gets the focus back once the Little Arc the link opened closes
// (docs/peek-and-little-arc.md). As the link comes in, the app in front is noted and goes to the shell with
// it (`from`, `links.ts`); the shell keeps it with the Little Arc, and asks for the focus to go back to it
// (`giveFocusBack`) just before it closes the window. What only macOS knows is checked here, then: that
// Bark is still the active app, that the app still runs, and that the person went to no other since.

/// The apps in front of the person, Bark aside, each by the name `SourceApp` gives it: what tells the app a
/// link came from, and whether the person has left it since. Holds no app, so its rules are checked without one
/// (`tests/SourceAppCheck.swift`).
struct FrontApps {
  /// How long after macOS brings Bark forward a link that comes in still counts as what brought it: macOS
  /// may make Bark active before it hands it the link.
  static let bringsForward: TimeInterval = 1

  /// The app in front just before Bark, if it is one to go back to: an app with a Dock icon. A menu bar app may
  /// have no window left to take the focus.
  private var before: String?
  /// The app the person was last in. What comes in front for a moment without a Dock icon (a password's panel,
  /// the lock screen) is no app gone to.
  private var last: String?
  /// When Bark came in front, until another app does.
  private var barkSince: TimeInterval?

  mutating func otherCame(_ app: String?, regular: Bool) {
    before = regular ? app : nil
    if regular { last = app }
    barkSince = nil
  }

  mutating func barkCame(at now: TimeInterval) { barkSince = now }

  /// The app a link that comes in now is from: the one in front, or, if that is Bark, the one before it when
  /// the link is what brought Bark forward. None for a link that comes while the person is in Bark, nor from
  /// an app with no Dock icon.
  mutating func linkCame(front: String?, regular: Bool, isBark: Bool, at now: TimeInterval) -> String? {
    let source: String?
    if !isBark {
      source = regular ? front : nil
    } else if let barkSince, now - barkSince > Self.bringsForward {
      source = nil
    } else {
      source = before
    }
    if let source { last = source }
    return source
  }

  /// Whether the person has gone to no other app since they were in `app`, as far as Bark saw: a Bark just
  /// started by a link has seen none.
  func stillBehind(_ app: String) -> Bool { last == nil || last == app }

  /// Whether `app` gets the focus back as a Little Arc of its closes: never in a headless run, which makes no
  /// app active (`Headless.swift`), nor while the person is in another app, or in another window of Bark's
  /// (`keyElsewhere`), one the shell cannot see among them: a page's popup, the Web Inspector.
  func gives(to app: String, headless: Bool, active: Bool, keyElsewhere: Bool) -> Bool {
    !headless && active && !keyElsewhere && stillBehind(app)
  }
}

public enum SourceApp {
  private static var fronts = FrontApps()

  /// The window about to close while the focus is on its way to its app, Bark still being the active one; and
  /// what closes it then, once it was asked to.
  private static var leaving: (window: NSWindow, close: (() -> Void)?)?

  /// The app's name to the shell: its process, and when that started, in microseconds, so that another
  /// process given the same number later is not taken for it, by the launcher's process or by this one.
  static func name(_ pid: pid_t) -> String? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.stride)
    guard pid > 0, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
    return "\(pid):\(info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec)"
  }

  /// The process `name` names, while it runs.
  static func process(_ name: String) -> pid_t? {
    guard let pid = name.split(separator: ":").first.flatMap({ pid_t($0) }), Self.name(pid) == name
    else { return nil }
    return pid
  }

  /// This Bark, or another process of the same app: the launcher, an update's stand-in.
  private static func isBark(_ app: NSRunningApplication) -> Bool {
    if app.processIdentifier == getpid() { return true }
    guard let id = Bundle.main.bundleIdentifier else { return false }
    return app.bundleIdentifier == id
  }

  private static func came(_ app: NSRunningApplication) {
    if isBark(app) { return fronts.barkCame(at: ProcessInfo.processInfo.systemUptime) }
    fronts.otherCame(
      name(app.processIdentifier), regular: app.activationPolicy == .regular)
  }

  /// Follows which app is in front, from before Bark first is.
  public static func follow() {
    if let front = NSWorkspace.shared.frontmostApplication { came(front) }
    _ = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { note in
      if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { came(app) }
    }
    // Bark's own turn, said by AppKit too, sooner or later than the workspace says it.
    _ = NotificationCenter.default.addObserver(
      forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
    ) { _ in fronts.barkCame(at: ProcessInfo.processInfo.systemUptime) }
  }

  /// The line that hands the shell a link (`open-url` or `open-file`), with the app it came from. Asked as
  /// the link comes in, before Bark shows anything for it.
  public static func line(_ link: String) -> String {
    let front = NSWorkspace.shared.frontmostApplication
    let source = fronts.linkCame(
      front: front.flatMap { name($0.processIdentifier) }, regular: front?.activationPolicy == .regular,
      isBark: front.map(isBark) ?? false,
      at: ProcessInfo.processInfo.systemUptime)
    return source.map { "from \($0) \(link)" } ?? link
  }

  /// Gives the focus back to the app `name` names, whose windows alone come forward, as `window`, the Little Arc
  /// its link opened, is about to close: if it may (`FrontApps.gives`), and the app has not quit.
  public static func giveBack(_ name: String, from window: NSWindow) {
    let key = NSApp.keyWindow
    guard
      fronts.gives(
        to: name, headless: headless, active: NSApp.isActive,
        keyElsewhere: key != nil && key !== window && key?.sheetParent !== window),
      let pid = process(name), let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated
    else { return }
    let given: Bool
    if #available(macOS 14, *) {
      // From macOS 14 the active app says who may take over from it.
      NSApp.yieldActivation(to: app)
      given = app.activate(from: .current, options: [])
    } else {
      given = app.activate(options: .activateIgnoringOtherApps)
    }
    guard given else { return }
    left()
    leaving = (window, nil)
    var token: NSObjectProtocol?
    let done = {
      guard let observer = token else { return }
      NotificationCenter.default.removeObserver(observer)
      token = nil
      if leaving?.window === window { left() }
    }
    token = NotificationCenter.default.addObserver(
      forName: NSApplication.didResignActiveNotification, object: nil, queue: .main
    ) { _ in done() }
    // An app that does not take the focus after all leaves Bark active, and its window closes all the same.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { done() }
  }

  /// The focus has gone, or is not going: the window that waited on it closes.
  private static func left() {
    let close = leaving?.close
    leaving = nil
    close?()
  }

  /// Closes `window`: at once, or, while the focus is on its way to its app, out of sight at once and closed
  /// when it has gone. AppKit makes another window of the active app key as its key window closes, which would
  /// bring Bark's main window in front of the other apps'.
  public static func close(_ window: NSWindow) {
    guard leaving?.window === window else { return window.close() }
    window.alphaValue = 0
    window.ignoresMouseEvents = true
    leaving?.close = { window.close() }
  }
}
