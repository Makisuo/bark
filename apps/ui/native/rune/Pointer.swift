import AppKit

/// A view that draws its own parts, and lights them under the pointer, over Rune's view.
protocol PointerCover: NSView {}
extension SurfaceView: PointerCover {}

/// Where a pointer move over Rune's view goes, when it reaches the relay.
enum PointerRoute: Equatable {
  /// Rune's view has the keyboard in the key window, and hears every move, one over a surface too.
  case heard
  /// Rune's view hears the move: the pointer is on it, or on a page in its stack.
  case move
  /// A surface over Rune's view has the pointer, which has left what Rune draws.
  case leave
}

/// What Rune's view hears of the pointer. Its own tracking area tells it of every move over the window, those
/// over a menu or a sheet among them, and knows nothing of the surfaces: the rows under one lit up as the
/// pointer went over it. The relay takes that area's place with one of its own, which AppKit fills with every
/// move and every exit whoever has the keyboard and whichever window is key, and hands on those that are for
/// what Rune draws. One over a surface that took the keyboard, or with another window key, it makes a leave.
final class PointerRelay: NSResponder {
  private weak var shell: NSView?
  // A leave already sent: Rune's pointer stays away until it is over Rune's view again.
  private var away = false
  /// The last move or exit Rune's view heard from the relay, for the smoke run (`testHover`).
  private(set) var relayed: NSEvent?
  /// Whether a window is key. The smoke run takes it for one that is not, as when a popup, a panel or
  /// another app is in front (`testHover`).
  var isKey: (NSWindow) -> Bool = { $0.isKeyWindow }

  @discardableResult
  static func install(on shell: NSView) -> PointerRelay {
    let relay = PointerRelay(shell)
    for area in shell.trackingAreas where area.owner === shell && area.options.contains(.mouseMoved) {
      shell.removeTrackingArea(area)
    }
    // Kept alive by the tracking area, which the view keeps as long as it lives.
    shell.addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect],
        owner: relay, userInfo: nil))
    return relay
  }

  private init(_ shell: NSView) {
    self.shell = shell
    super.init()
  }

  required init?(coder: NSCoder) { nil }

  /// The route of a move: `responder` is the window's, `key` whether the window is key, and `hit` the
  /// view under the pointer.
  static func route(shell: NSView, responder: NSResponder?, key: Bool, hit: NSView?) -> PointerRoute {
    if key && responder === shell { return .heard }
    var view = hit
    while let at = view, at !== shell {
      if at is PointerCover { return .leave }
      view = at.superview
    }
    return .move
  }

  override func mouseMoved(with event: NSEvent) {
    guard let shell, let window = shell.window, event.window === window else { return }
    let at = shell.superview?.convert(event.locationInWindow, from: nil) ?? event.locationInWindow
    let route = Self.route(
      shell: shell, responder: window.firstResponder, key: isKey(window), hit: shell.hitTest(at))
    switch route {
    case .heard, .move:
      away = false
      relayed = event
      shell.mouseMoved(with: event)
    case .leave: leave(event)
    }
  }

  // The pointer left the window. Rune's own tracking rectangle says so only in the key window.
  override func mouseExited(with event: NSEvent) {
    guard let shell, let window = shell.window, event.window === window else { return }
    leave(event)
  }

  private func leave(_ event: NSEvent) {
    relayed = event
    if !away { shell?.mouseExited(with: event) }
    away = true
  }
}

/// For `cargo test`: a page or a surface holding the keyboard, or another window being key, no longer
/// keeps the pointer from Rune's view, and a surface over it takes the pointer from it. 0 when every
/// case holds.
@_cdecl("bark_pointer_check")
public func pointerCheck() -> Int32 {
  final class Cover: NSView, PointerCover {}
  let shell = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
  let stack = NSView(frame: shell.bounds)
  let page = NSView(frame: NSRect(x: 200, y: 0, width: 200, height: 300))
  let cover = Cover(frame: shell.bounds)
  let part = NSView(frame: NSRect(x: 10, y: 10, width: 20, height: 20))
  shell.addSubview(stack)
  stack.addSubview(page)
  stack.addSubview(cover)
  cover.addSubview(part)
  // Rune's own, which would tell it of the moves over a surface as well.
  shell.addTrackingArea(
    NSTrackingArea(rect: .zero, options: [.mouseMoved, .activeAlways, .inVisibleRect], owner: shell, userInfo: nil))
  let relay = PointerRelay.install(on: shell)
  if shell.trackingAreas.contains(where: { $0.owner === shell }) { return 101 }
  let cases: [(NSResponder?, Bool, NSView?, PointerRoute)] = [
    (shell, true, shell, .heard),
    // Rune's view has the keyboard, but a popup, a panel or another app is key: AppKit gives it no move.
    (shell, false, shell, .move),
    (shell, false, page, .move),
    (shell, false, part, .leave),
    // The sidebar under the pointer while a page has the keyboard.
    (page, true, shell, .move),
    (page, true, nil, .move),
    (page, true, page, .move),
    // Clicked into a surface, then back over the sidebar.
    (cover, true, shell, .move),
    (page, true, cover, .leave),
    (cover, true, part, .leave),
    (nil, true, shell, .move),
  ]
  for (index, (responder, key, hit, want)) in cases.enumerated()
  where PointerRelay.route(shell: shell, responder: responder, key: key, hit: hit) != want {
    return Int32(index + 1)
  }
  let relays = shell.trackingAreas.filter {
    $0.owner === relay && $0.options.contains(.mouseMoved)
      && $0.options.contains(.mouseEnteredAndExited) && $0.options.contains(.activeAlways)
  }
  return relays.count == 1 ? 0 : 100
}
