import Foundation

// Bark's launch, in small, around the real `runOwnApp`. `launcher` starts `window` and goes, as Bark.app's
// launcher does, and the window waits until it has gone. `window` alone still has who started it. The window
// says who it is each time it starts, takes the step, and then reads the line its parent sent it.
@main
struct OwnAppCheck {
  static func main() {
    switch CommandLine.arguments[1] {
    case "launcher":
      // Launched by the system, the launcher answers for itself, and for what it starts.
      runOwnApp()
      let window = Process()
      window.executableURL = Bundle.main.executableURL
      window.arguments = ["orphan"]
      window.environment = ProcessInfo.processInfo.environment.merging(["BARK_OWN_APP": "1"]) { $1 }
      do { try window.run() } catch { exit(2) }
    case "orphan":
      // launchd takes in a process whose parent has gone.
      while getppid() != 1 { usleep(1000) }
      window()
    default:
      window()
    }
  }

  private static func window() {
    print("\(getpid()) answers to \(answersForItself() ? "itself" : "another")")
    fflush(stdout)
    runOwnApp()
    print("heard \(readLine() ?? "nothing")")
  }

  private static func answersForItself() -> Bool {
    typealias ResponsibleFor = @convention(c) (pid_t) -> pid_t
    guard
      let symbol = dlsym(
        UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid")
    else { exit(3) }
    return unsafeBitCast(symbol, to: ResponsibleFor.self)(getpid()) == getpid()
  }
}
