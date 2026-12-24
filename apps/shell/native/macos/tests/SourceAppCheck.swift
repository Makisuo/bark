import AppKit

// The rules of the app a link came from (`FrontApps`), and its name to the shell. Activates nothing.
@main
struct SourceAppCheck {
  static func main() {
    let mail = "501:1"
    let chat = "502:1"

    // A link from the app in front, and the person still behind it.
    var fronts = FrontApps()
    fronts.otherCame(mail, regular: true)
    precondition(fronts.linkCame(front: mail, regular: true, isBark: false, at: 10) == mail)
    fronts.barkCame(at: 10.1)
    precondition(fronts.stillBehind(mail))
    // A visit to the app and back changes nothing; one to another app does, for good.
    fronts.otherCame(mail, regular: true)
    fronts.barkCame(at: 20)
    precondition(fronts.stillBehind(mail))
    fronts.otherCame(chat, regular: true)
    fronts.barkCame(at: 30)
    precondition(!fronts.stillBehind(mail))
    // A link while the person is in Bark is from no app, and changes nothing.
    precondition(fronts.linkCame(front: "500:1", regular: true, isBark: true, at: 40) == nil)
    precondition(fronts.stillBehind(chat))

    // macOS brought Bark forward before it handed it the link, with word of that or not yet.
    fronts.otherCame(mail, regular: true)
    precondition(fronts.linkCame(front: "500:1", regular: true, isBark: true, at: 50) == mail)
    fronts.barkCame(at: 50)
    precondition(fronts.linkCame(front: "500:1", regular: true, isBark: true, at: 50.2) == mail)

    // A menu bar app's link has none to go back to, whichever way macOS brought Bark forward; and what came in
    // front for a moment is no app gone to.
    precondition(fronts.linkCame(front: "503:1", regular: false, isBark: false, at: 60) == nil)
    fronts.otherCame("503:1", regular: false)
    precondition(fronts.linkCame(front: "500:1", regular: true, isBark: true, at: 61) == nil)
    fronts.barkCame(at: 61)
    precondition(fronts.stillBehind(mail))

    // Never in a headless run, with another app active, or with another window of Bark's key.
    precondition(fronts.gives(to: mail, headless: false, active: true, keyElsewhere: false))
    precondition(!fronts.gives(to: mail, headless: true, active: true, keyElsewhere: false))
    precondition(!fronts.gives(to: mail, headless: false, active: false, keyElsewhere: false))
    precondition(!fronts.gives(to: mail, headless: false, active: true, keyElsewhere: true))
    precondition(!fronts.gives(to: chat, headless: false, active: true, keyElsewhere: false))

    // Bark started by the link: the launcher's process noted the app, and this one has seen none.
    precondition(FrontApps().stillBehind(mail))

    // A name is one process's: not another's given the same number since, nor that of one that has quit.
    guard let own = SourceApp.name(getpid()) else { fatalError("No name for this process") }
    precondition(SourceApp.process(own) == getpid())
    precondition(SourceApp.process("\(getpid()):1") == nil)
    let quit = Process()
    quit.executableURL = URL(fileURLWithPath: "/bin/cat")
    quit.standardInput = Pipe()
    try? quit.run()
    guard let gone = SourceApp.name(quit.processIdentifier) else { fatalError("No name for a child") }
    precondition(SourceApp.process(gone) == quit.processIdentifier)
    quit.terminate()
    quit.waitUntilExit()
    precondition(SourceApp.process(gone) == nil)
    for name in ["", ":", "x:1", "0:1", "-1:1"] { precondition(SourceApp.process(name) == nil) }
    print("ok")
  }
}
