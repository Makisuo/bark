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
  /// An engine may defer stacking while a page is in its own full-screen window.
  func deferStack(_ window: Int, pages: [Int], resume: @escaping () -> Void) -> Bool
  /// Says on the engine's line that a person pressed on the page that `view` is, or is inside,
  /// holding `keys` (`Pressed`), and whether it is one of this engine's pages.
  func pressed(_ view: NSView, _ keys: NSEvent.ModifierFlags) -> Bool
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
}

// Only the parent owns stdin. Web pages never receive this transport.
public typealias Object = [String: Any]
public func emit(_ tag: String, _ id: Int, _ fields: Object = [:]) {
  var event = fields
  event["_tag"] = tag
  event["id"] = id
  guard var line = try? JSONSerialization.data(withJSONObject: event) else { return }
  line.append(10)
  FileHandle.standardOutput.write(line)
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
  public func receive(_ command: Object) {
    let tag = command["engine"] as? String
    engines.first { $0.tag == tag }?.pages.receive(command)
  }
  public func deferStack(_ window: Int, pages: [Int], resume: @escaping () -> Void) -> Bool {
    engines.contains { $0.pages.deferStack(window, pages: pages, resume: resume) }
  }
  public func pressed(_ view: NSView, _ keys: NSEvent.ModifierFlags) -> Bool {
    engines.contains { $0.pages.pressed(view, keys) }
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
