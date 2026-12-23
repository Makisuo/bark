// Bark.app's launcher path (`Contents/MacOS/Bark`, called from `main.rs` when Bark.app is opened
// directly without `BARK_RUNE_NATIVE=1`). Bark is two processes: the shell compiled ahead of time with
// Bun (`Contents/Resources/app/bark-shell`), and the native Rune/Chromium window (`Contents/MacOS/Bark`
// started with `BARK_RUNE_NATIVE=1`). Using one bundle executable (`CFBundleExecutable = Bark`) ensures
// macOS AMFI associates `Contents/embedded.provisionprofile` (Touch ID keychain group and Apple's
// browser passkey capability) with the Rune/Chromium process itself.
//
// macOS sends the link or web page that launched Bark to the process it launched, as an Apple event,
// before that process could hand it on: so this takes it, as an app, and passes it to the shell
// (`BARK_LAUNCH_LINKS`, one `open-url` or `open-file` line each, with the app it came from: `SourceApp`).
// One that arrives after the shell has started goes down a pipe that is the shell's standard input
// (`BARK_LAUNCH_LINKS_STDIN`). It shows nothing, and goes once the window's process has taken over as
// Bark (or after a while, if it never does), so links after that go there; what it wrote stays in the
// pipe for the shell to read.
import AppKit

/// How long the launcher waits for the window's process before exiting anyway.
private let giveUpAfter: TimeInterval = 60

private final class LauncherDelegate: NSObject, NSApplicationDelegate {
  private let contents = Bundle.main.bundleURL.appendingPathComponent("Contents")
  private var links: [String] = []
  private var shell: Process?
  /// The shell's standard input, for the links that arrive once it has started.
  private let late = Pipe()

  func application(_ application: NSApplication, open urls: [URL]) {
    for url in urls {
      let line = url.isFileURL ? "open-file \(url.path)" : "open-url \(url.absoluteString)"
      // One line each: a link or a path that would break it is no link.
      guard !line.contains(where: { $0 == "\n" || $0 == "\r" }) else { continue }
      if shell == nil {
        links.append(SourceApp.line(line))
      } else {
        // A shell that has gone reads nothing: the link goes with it.
        try? late.fileHandleForWriting.write(contentsOf: Data("\(SourceApp.line(line))\n".utf8))
      }
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    var environment = ProcessInfo.processInfo.environment
    environment["BARK_LAUNCH_LINKS"] = links.joined(separator: "\n")
    environment["BARK_LAUNCH_LINKS_STDIN"] = "1"
    // Safe Browsing's list updates need a Google API key, which Chromium reads from the environment in an
    // unbranded build. A release carries Bark's in Info.plist (`BarkGoogleAPIKey`, docs/releasing.md "Safe
    // Browsing"); one already set wins, for testing. An empty one is removed, not passed on: Chromium would
    // take it for a key it has (`api_key_cache.cc`). Without one Bark's Chromium asks for no list updates.
    if environment["GOOGLE_API_KEY"]?.isEmpty == true {
      environment.removeValue(forKey: "GOOGLE_API_KEY")
    }
    if environment["GOOGLE_API_KEY"] == nil,
      let key = Bundle.main.object(forInfoDictionaryKey: "BarkGoogleAPIKey") as? String, !key.isEmpty
    {
      environment["GOOGLE_API_KEY"] = key
    }
    let process = Process()
    process.executableURL = contents.appendingPathComponent("Resources/app/bark-shell")
    // Arguments given to the app (`open --args`, or this run from a terminal) go to the shell, which
    // takes an address to open.
    process.arguments = CommandLine.arguments.dropFirst().filter { !$0.hasPrefix("-psn_") }
    process.environment = environment
    process.standardInput = late
    process.terminationHandler = { _ in DispatchQueue.main.async { NSApp.terminate(nil) } }
    do {
      try process.run()
    } catch {
      if headless {
        // Nobody would answer the alert, which would keep the run waiting: it fails instead.
        FileHandle.standardError.write(
          Data("Bark could not start: \(error.localizedDescription)\n".utf8))
        exit(1)
      }
      let alert = NSAlert()
      alert.messageText = "Bark could not start"
      alert.informativeText = error.localizedDescription
      alert.runModal()
      NSApp.terminate(nil)
      return
    }
    shell = process
    let me = ProcessInfo.processInfo.processIdentifier
    NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didLaunchApplicationNotification, object: nil, queue: .main
    ) { note in
      let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
      if app?.bundleIdentifier == Bundle.main.bundleIdentifier && app?.processIdentifier != me {
        self.leave()
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + giveUpAfter) { self.leave() }
  }

  /// Goes, leaving the shell running: it is not this process's to stop. The shell reads to the end of
  /// what was written to it, and its pipe then ends.
  private func leave() {
    shell?.terminationHandler = nil
    try? late.fileHandleForWriting.close()
    exit(0)
  }
}

private var launcherDelegate: LauncherDelegate?

@_cdecl("bark_launch")
public func barkLaunch() -> Never {
  // A shell gone before a late link is written to it must not take this process with it.
  signal(SIGPIPE, SIG_IGN)
  let app = NSApplication.shared
  // Bark's Dock icon and menus are the window's process's: this one has none.
  app.setActivationPolicy(.prohibited)
  let delegate = LauncherDelegate()
  launcherDelegate = delegate
  app.delegate = delegate
  // Which app is in front is followed from here on, should macOS bring this one forward before the link comes.
  SourceApp.follow()
  app.run()
  exit(0)
}
