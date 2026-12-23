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

  /// The last app in front that was not Bark.
  private var before: String?
  /// The app the person was last in: an app with a Dock icon as it comes in front, or a link's own as the link
  /// comes in. What else comes in front for a moment (a password's panel, the lock screen) is no app gone to.
  private var last: String?
  /// When Bark came in front, until another app does.
  private var barkSince: TimeInterval?

  mutating func otherCame(_ app: String?, regular: Bool) {
    before = app
    if regular { last = app }
    barkSince = nil
  }

  mutating func barkCame(at now: TimeInterval) { barkSince = now }

  /// The app a link that comes in now is from: the one in front, or, if that is Bark, the one before it when
  /// the link is what brought Bark forward. None for a link that comes while the person is in Bark.
  mutating func linkCame(front: String?, isBark: Bool, at now: TimeInterval) -> String? {
    let source: String?
    if !isBark {
      source = front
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
}

public enum SourceApp {
  private static var fronts = FrontApps()

  /// Whether the focus is on its way to another app, Bark still being the active one.
  private static var leaving = false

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
    fronts.otherCame(name(app.processIdentifier), regular: app.activationPolicy == .regular)
  }

  /// Follows which app is in front, from before Bark first is.
  public static func follow() {
    if let front = NSWorkspace.shared.frontmostApplication { came(front) }
    _ = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { note in
      if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { came(app) }
    }
  }

  /// The line that hands the shell a link (`open-url` or `open-file`), with the app it came from. Asked as
  /// the link comes in, before Bark shows anything for it.
  public static func line(_ link: String) -> String {
    let front = NSWorkspace.shared.frontmostApplication
    let source = fronts.linkCame(
      front: front.flatMap { name($0.processIdentifier) }, isBark: front.map(isBark) ?? false,
      at: ProcessInfo.processInfo.systemUptime)
    return source.map { "from \($0) \(link)" } ?? link
  }

  /// Gives the focus back to the app `name` names, whose windows alone come forward. Nothing in a headless run,
  /// which never activates an app (`Headless.swift`); nor once the person is in another app, or went to one
  /// since, or the app has quit.
  public static func giveBack(_ name: String) {
    guard !headless, NSApp.isActive, fronts.stillBehind(name), let pid = process(name),
      let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated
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
    leaving = true
    var token: NSObjectProtocol?
    let left = {
      leaving = false
      if let observer = token { NotificationCenter.default.removeObserver(observer) }
      token = nil
      let closing = waiting
      waiting = []
      for close in closing { close() }
    }
    token = NotificationCenter.default.addObserver(
      forName: NSApplication.didResignActiveNotification, object: nil, queue: .main
    ) { _ in left() }
    // An app that does not take the focus after all leaves Bark active, and its window closes all the same.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { if token != nil { left() } }
  }

  private static var waiting: [() -> Void] = []

  /// Closes `window`: at once, or, while the focus is on its way to another app, out of sight at once and
  /// closed when it has gone. AppKit makes another window of the active app key as its key window closes,
  /// which would bring Bark's main window in front of the others.
  public static func close(_ window: NSWindow) {
    guard leaving else { return window.close() }
    window.alphaValue = 0
    window.ignoresMouseEvents = true
    waiting.append { window.close() }
  }
}
