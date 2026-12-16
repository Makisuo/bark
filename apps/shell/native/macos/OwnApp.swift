import Foundation

// A smoke run's Bark as its own app (`BARK_OWN_APP=1`, set by the trial's launcher). Started from a shell,
// a process answers to the app the shell runs in: macOS asks that app about the camera, and names it as
// the one WebKit's web content, networking and GPU processes work for. Launched from the Finder, Bark
// answers for itself; so does this, which starts Bark again, disclaiming the shell's app, as launchd
// does an app it launches. The run then counts WebKit's processes as Bark's, and the camera prompt is
// Bark's, with the usage description built into the executable (`build.rs`).

// Both are private to libSystem, so they are looked up as the step runs, never linked: were macOS to drop
// one, a linked name would keep Bark from launching at all, where a missing one only skips this step.
private typealias SetDisclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
private typealias ResponsibleFor = @convention(c) (pid_t) -> pid_t

/// A function of the libraries already loaded, by name (`RTLD_DEFAULT`), or nil when there is none.
private func loaded<Function>(_ name: String, as _: Function.Type) -> Function? {
  guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else { return nil }
  return unsafeBitCast(symbol, to: Function.self)
}

/// The Bark started, which a signal to this process is passed on to.
private var ownApp: pid_t = 0

/// What would stop this process stops Bark: its parent asks this one, by the pid it started.
private let forwarded = [SIGTERM, SIGINT, SIGHUP]

/// Starts this executable again as its own app, if asked and it is not one: its exit status, once it ends,
/// or -1 to go on as Bark. Called first in `main` (`main.rs`).
@_cdecl("bark_own_app")
public func runOwnApp() -> Int32 {
  guard let asked = getenv("BARK_OWN_APP"), String(cString: asked) == "1" else { return -1 }
  // Not asked of the Bark started, nor of its helpers.
  unsetenv("BARK_OWN_APP")
  guard
    let setDisclaim = loaded("responsibility_spawnattrs_setdisclaim", as: SetDisclaim.self),
    let responsibleFor = loaded("responsibility_get_pid_responsible_for_pid", as: ResponsibleFor.self),
    responsibleFor(getpid()) != getpid(),
    let path = Bundle.main.executablePath
  else { return -1 }
  var attributes: posix_spawnattr_t?
  posix_spawnattr_init(&attributes)
  defer { posix_spawnattr_destroy(&attributes) }
  _ = setDisclaim(&attributes, 1)
  // The signals wait until Bark is started, then go to it: none is lost in between. Bark starts with
  // this process's mask as it was, and its own handlers, as `posix_spawn` gives it.
  var held = sigset_t()
  var before = sigset_t()
  sigemptyset(&held)
  for each in forwarded { sigaddset(&held, each) }
  sigprocmask(SIG_BLOCK, &held, &before)
  defer { sigprocmask(SIG_SETMASK, &before, nil) }
  posix_spawnattr_setsigmask(&attributes, &before)
  posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSIGMASK))
  for each in forwarded { signal(each) { if ownApp > 0 { kill(ownApp, $0) } } }
  guard posix_spawn(&ownApp, path, nil, &attributes, CommandLine.unsafeArgv, environ) == 0 else {
    for each in forwarded { signal(each, SIG_DFL) }
    return -1
  }
  sigprocmask(SIG_SETMASK, &before, nil)
  var status: Int32 = 0
  while waitpid(ownApp, &status, 0) == -1 && errno == EINTR {}
  // Exited: its code; ended by a signal: as a shell reports it.
  let signalled = status & 0x7f
  return signalled == 0 ? (status >> 8) & 0xff : 128 + signalled
}
