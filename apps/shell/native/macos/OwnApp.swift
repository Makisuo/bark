import Foundation

// A smoke run's Bark as its own app (`BARK_OWN_APP=1`, set by the trial's launcher). Started from a shell,
// a process answers to the app the shell runs in: macOS asks that app about the camera, and names it as
// the one WebKit's web content, networking and GPU processes work for. Launched from the Finder, Bark
// answers for itself; so does this, which starts Bark again, disclaiming the shell's app, as launchd
// does an app it launches. The run then counts WebKit's processes as Bark's, and the camera prompt is
// Bark's, with the usage description built into the executable (`build.rs`).

@_silgen_name("responsibility_spawnattrs_setdisclaim")
private func setDisclaim(_ attributes: UnsafeMutablePointer<posix_spawnattr_t?>, _ disclaim: Int32) -> Int32

@_silgen_name("responsibility_get_pid_responsible_for_pid")
private func responsibleFor(_ pid: pid_t) -> pid_t

/// The Bark started, which a signal to this process is passed on to.
private var ownApp: pid_t = 0

/// Starts this executable again as its own app, if asked and it is not one: its exit status, once it ends,
/// or -1 to go on as Bark. Called first in `main` (`main.rs`).
@_cdecl("bark_own_app")
public func runOwnApp() -> Int32 {
  guard let asked = getenv("BARK_OWN_APP"), String(cString: asked) == "1" else { return -1 }
  // Not asked of the Bark started, nor of its helpers.
  unsetenv("BARK_OWN_APP")
  if responsibleFor(getpid()) == getpid() { return -1 }
  var attributes: posix_spawnattr_t?
  posix_spawnattr_init(&attributes)
  defer { posix_spawnattr_destroy(&attributes) }
  _ = setDisclaim(&attributes, 1)
  guard let path = Bundle.main.executablePath,
    posix_spawn(&ownApp, path, nil, &attributes, CommandLine.unsafeArgv, environ) == 0
  else { return -1 }
  // What would stop this process stops Bark: its parent asks this one, by the pid it started.
  for each in [SIGTERM, SIGINT, SIGHUP] { signal(each) { kill(ownApp, $0) } }
  var status: Int32 = 0
  while waitpid(ownApp, &status, 0) == -1 && errno == EINTR {}
  // Exited: its code; ended by a signal: as a shell reports it.
  let signalled = status & 0x7f
  return signalled == 0 ? (status >> 8) & 0xff : 128 + signalled
}
