import Foundation

// Bark's window process as its own app (`BARK_OWN_APP=1`, set by the installed app's shell and the trial's
// launcher). macOS holds each process to the one responsible for it, which one it starts takes from it. In
// Bark.app that is the launcher (`Launcher.swift`), which goes once the window is up: macOS then refuses the
// window's helpers the local network, whatever the person allowed Bark, since the launcher they answer to is
// no more. A smoke run answers to the app its shell runs in: macOS asks that app about the camera, and names
// it as the one WebKit's web content, networking and GPU processes work for. So the process starts again in
// place, disclaiming whoever started it, as launchd does an app it launches: Bark then answers for itself, and
// the camera prompt is Bark's, with the usage description built into the executable (`build.rs`).

// Private to libSystem, so it is looked up as the step runs, never linked: were macOS to drop it, a linked
// name would keep Bark from launching at all, where a missing one only skips this step.
private typealias SetDisclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32

/// A function of the libraries already loaded, by name (`RTLD_DEFAULT`), or nil when there is none.
private func loaded<Function>(_ name: String, as _: Function.Type) -> Function? {
  guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else { return nil }
  return unsafeBitCast(symbol, to: Function.self)
}

/// Starts this executable again as its own app, if asked, in this process: its pid, pipes and parent stay.
/// Returns only to go on as Bark: not asked, or it could not. Called first in `main` (`main.rs`). It does not
/// ask macOS whether this is its own app already: once the responsible process has gone, macOS names this one,
/// and still holds it to the one gone.
@_cdecl("bark_own_app")
public func runOwnApp() {
  guard let asked = getenv("BARK_OWN_APP"), String(cString: asked) == "1" else { return }
  // Not asked again of the Bark started, nor of its helpers.
  unsetenv("BARK_OWN_APP")
  guard
    let setDisclaim = loaded("responsibility_spawnattrs_setdisclaim", as: SetDisclaim.self),
    let path = Bundle.main.executablePath
  else { return }
  var attributes: posix_spawnattr_t?
  posix_spawnattr_init(&attributes)
  defer { posix_spawnattr_destroy(&attributes) }
  posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETEXEC))
  guard setDisclaim(&attributes, 1) == 0 else { return }
  // Replaces this process, as `exec` does, so it returns only when it fails.
  posix_spawn(nil, path, nil, &attributes, CommandLine.unsafeArgv, environ)
}
