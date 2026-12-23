import AppKit

/// Runs Bark's shortcut for a key a page had and left unused, as its engine hands it back (CEF's `OnKeyEvent`,
/// WebKit's second `performKeyEquivalent:`): `true` when Bark ran one. The desktop sets it (`afterPage`).
public var pageLeftKey: (NSEvent) -> Bool = { _ in false }

/// The window stacks opaque page views alongside its own UI. Only the engine knows their concrete type.
public protocol PageHost {
  func processIds() -> Set<Int>
  func view(_ id: Int) -> NSView?
  func isPage(_ view: NSView) -> Bool
  func receive(_ command: Object)
  /// `receive`, with the line as the shell wrote it, for an engine that reads the line itself: it need not
  /// be written again from `command`.
  func receive(_ command: Object, line: Data)
  /// An engine may defer stacking while a page is in its own full-screen window.
  func deferStack(_ window: Int, pages: [Int], resume: @escaping () -> Void) -> Bool
  /// Says on the engine's line that a person pressed on the page that `view` is, or is inside,
  /// holding `keys` (`Pressed`), and whether it is one of this engine's pages.
  func pressed(_ view: NSView, _ keys: NSEvent.ModifierFlags) -> Bool
  /// Captures `view` in-process without Screen Recording permission, returning `true` when this engine
  /// owns `view` and will invoke `done` once on the main thread.
  func captureView(_ view: NSView, done: @escaping (CGImage?) -> Void) -> Bool
  /// Give a newly attached renderer focus if its container still holds the keyboard.
  func settleKeyboard(_ window: NSWindow?)
}

extension PageHost {
  public func settleKeyboard(_ window: NSWindow?) {}
  public func receive(_ command: Object, line: Data) { receive(command) }
  public func captureView(_ view: NSView, done: @escaping (CGImage?) -> Void) -> Bool { false }
}

/// The engine's page that `view` is, or is inside, as `id` finds each.
public func pageId(_ view: NSView, _ id: (NSView) -> Int?) -> Int? {
  sequence(first: view, next: \.superview).lazy.compactMap(id).first
}

/// A press's modifier keys as `Pressed` names them.
public func pressKeys(_ keys: NSEvent.ModifierFlags) -> Object {
  [
    "shift": keys.contains(.shift), "alt": keys.contains(.option), "meta": keys.contains(.command),
    "ctrl": keys.contains(.control),
  ]
}

/// A renderer surface may have the keyboard without editing text.
public protocol TextEditingSurface: NSView {
  var hasField: Bool { get }
}

public protocol FileDragView: NSView {
  func pressTaken(at point: NSPoint)
}

/// UI owned by the renderer. The desktop arranges its surfaces alongside opaque page views.
public protocol RendererHost {
  var container: NSView { get }
  func surface(_ id: Int) -> (any FileDragView)?
  func stackChanged(_ window: NSWindow?)
  func layoutChanged()
  func receive(_ op: String, _ id: Int, _ command: Object, _ window: NSWindow)
  /// Captures the main UI layer in-process for Restart to Update's `Handoff`, invoking `done` once on
  /// the main thread without requiring Screen Recording permission.
  func captureUi(_ done: @escaping (CGImage?) -> Void)
}

extension RendererHost {
  public func captureUi(_ done: @escaping (CGImage?) -> Void) { done(nil) }
}

// Only the parent owns stdin. Web pages never receive this transport.
// One dedicated serial queue writes every stdout line from Swift, Rust Rune, and Rust Chromium so:
// 1. Multi-kilobyte payloads (base64 captures, cookie lists) never interleave past PIPE_BUF.
// 2. Blocking pipe writes never stall the AppKit/CEF main thread if the parent pauses reading.
private let stdoutQueue = DispatchQueue(label: "bark.stdout", qos: .userInitiated)
private let stdoutQueueKey = DispatchSpecificKey<UInt8>()
private let stdoutRegistered: Void = {
  stdoutQueue.setSpecific(key: stdoutQueueKey, value: 1)
  atexit { flushStdout() }
}()
private var stdoutBroken = false

private func writeAllStdout(_ frame: Data) {
  guard !stdoutBroken else { return }
  frame.withUnsafeBytes { raw in
    guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return }
    var written = 0
    let total = raw.count
    while written < total {
      let n = Darwin.write(STDOUT_FILENO, base.advanced(by: written), total - written)
      if n > 0 {
        written += n
      } else if n < 0 && errno == EINTR {
        continue
      } else {
        stdoutBroken = true
        break
      }
    }
  }
}

/// Drains any queued stdout frames before process exit.
public func flushStdout() {
  guard DispatchQueue.getSpecific(key: stdoutQueueKey) == nil else { return }
  stdoutQueue.sync {}
}

/// Enqueues `bytes` followed by a newline onto the dedicated serial stdout writer queue.
@_cdecl("bark_stdout_write_line")
public func barkStdoutWriteLine(_ bytes: UnsafePointer<UInt8>?, _ count: Int) {
  _ = stdoutRegistered
  var frame = Data(capacity: max(0, count) + 1)
  if let bytes, count > 0 {
    frame.append(bytes, count: count)
  }
  frame.append(10)
  stdoutQueue.async {
    writeAllStdout(frame)
  }
}

/// Writes one complete line (without trailing newline) atomically to stdout.
public func writeLine(_ line: String) {
  var text = line
  text.withUTF8 { buffer in
    barkStdoutWriteLine(buffer.baseAddress, buffer.count)
  }
}

/// Writes raw UTF-8 line bytes (without trailing newline) atomically to stdout.
public func writeLine(_ data: Data) {
  data.withUnsafeBytes { raw in
    barkStdoutWriteLine(raw.bindMemory(to: UInt8.self).baseAddress, raw.count)
  }
}

public typealias Object = [String: Any]
public func emit(_ tag: String, _ id: Int, _ fields: Object = [:]) {
  var event = fields
  event["_tag"] = tag
  event["id"] = id
  guard let line = try? JSONSerialization.data(withJSONObject: event) else { return }
  writeLine(line)
}
/// The answer to request `serial` as the shell reads it: its value, or why there is none.
private func result(_ value: Any?, _ error: Error?) -> Object {
  var result: Object = ["value": value ?? NSNull()]
  if let error { result["error"] = error.localizedDescription }
  if !JSONSerialization.isValidJSONObject(result) {
    result = ["value": NSNull(), "error": "Unsupported JavaScript result"]
  }
  return result
}
/// Answers one of the host's own requests (a dialog, the Keychain), on an untagged line.
public func reply(_ serial: Int, _ value: Any? = nil, _ error: Error? = nil) {
  emit("Result", serial, result(value, error))
}

/// One engine's side of the native line, which the desktop gives each engine it has: everything the
/// engine's pages say, and every answer to a request of theirs, carries the engine's tag
/// (`"engine": "webkit"`), so the shell hears it on that engine's channel alone. Untagged lines are the
/// host's.
public struct EngineLine {
  public let tag: String
  public init(tag: String) { self.tag = tag }
  public func emit(_ name: String, _ id: Int, _ fields: Object = [:]) {
    var tagged = fields
    tagged["engine"] = tag
    BarkHost.emit(name, id, tagged)
  }
  public func reply(_ serial: Int, _ value: Any? = nil, _ error: Error? = nil) {
    emit("Result", serial, result(value, error))
  }
}

/// The pages of every engine a build has, each under its tag (`EngineLine`): a command goes to the
/// engine it names, whatever its id, and one that names none is no page's. Nothing else decides.
public struct EnginePages: PageHost {
  let engines: [(tag: String, pages: any PageHost)]
  public init(_ engines: [(tag: String, pages: any PageHost)]) { self.engines = engines }
  public func processIds() -> Set<Int> {
    engines.reduce(into: Set<Int>()) { ids, engine in ids.formUnion(engine.pages.processIds()) }
  }
  public func view(_ id: Int) -> NSView? {
    engines.lazy.compactMap { $0.pages.view(id) }.first
  }
  public func isPage(_ view: NSView) -> Bool { engines.contains { $0.pages.isPage(view) } }
  public func settleKeyboard(_ window: NSWindow?) { engines.forEach { $0.pages.settleKeyboard(window) } }
  public func receive(_ command: Object) {
    let tag = command["engine"] as? String
    engines.first { $0.tag == tag }?.pages.receive(command)
  }
  public func receive(_ command: Object, line: Data) {
    let tag = command["engine"] as? String
    engines.first { $0.tag == tag }?.pages.receive(command, line: line)
  }
  public func deferStack(_ window: Int, pages: [Int], resume: @escaping () -> Void) -> Bool {
    engines.contains { $0.pages.deferStack(window, pages: pages, resume: resume) }
  }
  public func pressed(_ view: NSView, _ keys: NSEvent.ModifierFlags) -> Bool {
    engines.contains { $0.pages.pressed(view, keys) }
  }
  public func captureView(_ view: NSView, done: @escaping (CGImage?) -> Void) -> Bool {
    engines.contains { $0.pages.captureView(view, done: done) }
  }
}
public let invalid = URLError(.unsupportedURL)
extension Dictionary where Key == String, Value == Any {
  public func number(_ key: String) -> CGFloat {
    CGFloat((self[key] as? NSNumber)?.doubleValue ?? 0)
  }
  public var rect: NSRect {
    let r = self["rect"] as? Object ?? [:]
    return NSRect(
      x: r.number("x"), y: r.number("y"), width: r.number("width"), height: r.number("height"))
  }
}

/// The picture as `width` by `height` BGRA pixels (premultiplied, little-endian first: B, G, R, A in
/// memory), scaled to fill them, or `nil` when it cannot be drawn.
public func bgraPixels(_ image: CGImage, width: Int, height: Int) -> Data? {
  guard width > 0, height > 0 else { return nil }
  var bytes = Data(count: width * height * 4)
  let drawn = bytes.withUnsafeMutableBytes { buffer -> Bool in
    guard
      let context = CGContext(
        data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue
          | CGBitmapInfo.byteOrder32Little.rawValue)
    else { return false }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return true
  }
  return drawn ? bytes : nil
}

// MARK: - Squircle corners

/// The share of a CSS `border-radius` that Core Animation's continuous corner takes to follow the web's
/// `corner-shape: squircle`, the superellipse x⁴ + y⁴ = r⁴ (`SQUIRCLE` in `apps/ui/native/rune/src/paint.rs`).
public let squircleShare: CGFloat = 0.56

/// Rounds `layer` as the web rounds a box with `border-radius: radius` under `corner-shape: squircle`.
public func squircle(_ layer: CALayer?, radius: CGFloat) {
  guard let layer else { return }
  layer.cornerCurve = .continuous
  layer.cornerRadius = radius * squircleShare
}

/// The CSS `border-radius` a layer rounded by `squircle` was given.
public func squircleRadius(_ layer: CALayer?) -> CGFloat {
  guard let layer else { return 0 }
  return layer.cornerCurve == .continuous ? layer.cornerRadius / squircleShare : layer.cornerRadius
}

/// `rect` with `border-radius: radius` under `corner-shape: squircle`, each corner the superellipse
/// itself: for a mask, a hole or a shadow that has to meet a squircle's edge.
public func squirclePath(_ rect: CGRect, radius: CGFloat) -> CGPath {
  let r = max(0, min(radius, rect.width / 2, rect.height / 2))
  guard r > 0 else { return CGPath(rect: rect, transform: nil) }
  let centres = [
    CGPoint(x: rect.maxX - r, y: rect.maxY - r), CGPoint(x: rect.minX + r, y: rect.maxY - r),
    CGPoint(x: rect.minX + r, y: rect.minY + r), CGPoint(x: rect.maxX - r, y: rect.minY + r),
  ]
  // |x|⁴ + |y|⁴ = 1 is (sgn·√|cos t|, sgn·√|sin t|).
  let lobe = { (v: CGFloat) in v < 0 ? -(-v).squareRoot() : v.squareRoot() }
  let steps = 24
  let path = CGMutablePath()
  for (quarter, centre) in centres.enumerated() {
    for step in 0...steps {
      let t = (CGFloat(quarter) + CGFloat(step) / CGFloat(steps)) * .pi / 2
      let point = CGPoint(x: centre.x + r * lobe(cos(t)), y: centre.y + r * lobe(sin(t)))
      if quarter == 0 && step == 0 { path.move(to: point) } else { path.addLine(to: point) }
    }
  }
  path.closeSubpath()
  return path
}
