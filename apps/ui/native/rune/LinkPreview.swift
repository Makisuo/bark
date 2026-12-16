import AppKit
import BarkHost
import QuartzCore

/// Arc's link preview (`LinkPreview.ts` in the UI, `link-preview.ts` in the protocol): the link under the
/// pointer in a capsule at the bottom left of the page it is over. A sibling of the web surfaces that
/// takes no pointer, so the link under it stays the page's, as the toast does (`Toast.swift`). The shell
/// sends the words, the fill and the page's frame in the window (`linkPreview` in `Rune.ts`); every size
/// and colour is Arc's, as measured from it (24 points tall, a white rim at 20%, 12 point medium words 10
/// in from the ends, 6 in from the page's corner, the dim words 175/255).
final class LinkPreviewSurface: NSView {
  private let bubble = NSView()
  private let label = NSTextField(labelWithString: "")
  weak var surface: NSView?
  /// The page's frame in the window, top left first, as the shell has it.
  private var page: NSRect?
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override init(frame: NSRect) {
    super.init(frame: frame)
    isHidden = true
    wantsLayer = true
    bubble.wantsLayer = true
    bubble.layer?.cornerRadius = 12
    bubble.layer?.cornerCurve = .continuous
    bubble.layer?.borderWidth = 1
    bubble.layer?.borderColor = NSColor(white: 1, alpha: 0.2).cgColor
    label.lineBreakMode = .byTruncatingMiddle
    label.maximumNumberOfLines = 1
    addSubview(bubble)
    addSubview(label)
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { nil }

  /// `{ lead, emphasis, trail, fill, x, y, width, height }`, or none of them while no link is under the
  /// pointer.
  func update(_ cmd: Object) {
    guard let fill = cmd["fill"] as? String, let x = cmd["x"] as? Double, let y = cmd["y"] as? Double,
      let width = cmd["width"] as? Double, let height = cmd["height"] as? Double
    else {
      page = nil
      isHidden = true
      return
    }
    let font = NSFont.systemFont(ofSize: 12, weight: .medium)
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingMiddle
    let dim = NSColor(srgbRed: 175 / 255, green: 175 / 255, blue: 175 / 255, alpha: 1)
    let shown = NSMutableAttributedString()
    var words = ""
    for (key, color) in [("lead", dim), ("emphasis", NSColor.white), ("trail", dim)] {
      guard let part = cmd[key] as? String, !part.isEmpty else { continue }
      words += part
      shown.append(
        NSAttributedString(
          string: part, attributes: [.font: font, .foregroundColor: color, .paragraphStyle: paragraph]))
    }
    label.attributedStringValue = shown
    bubble.layer?.backgroundColor = Self.color(fill).cgColor
    page = NSRect(x: x, y: y, width: width, height: height)
    isHidden = words.isEmpty
    place()
  }

  func place() {
    guard !isHidden, let page, let parent = superview, let surface else { return }
    frame = parent.bounds
    // The shell's frame is the flipped stack's; this view is the window's, its origin at the bottom.
    let corner = convert(NSPoint(x: page.minX, y: page.maxY), from: surface)
    let room = max(0, page.width - 12)
    let width = min(ceil(label.attributedStringValue.size().width) + 20, room)
    bubble.frame = NSRect(x: corner.x + 6, y: corner.y + 6, width: width, height: 24)
    let line = ceil(label.intrinsicContentSize.height)
    // A label keeps two points clear of its words on either side.
    label.frame = NSRect(
      x: bubble.frame.minX + 8, y: bubble.frame.minY + (24 - line) / 2, width: max(0, width - 16),
      height: line)
  }

  /// `#rrggbb`, as the shell writes the fill.
  private static func color(_ hex: String) -> NSColor {
    let n = UInt32(hex.dropFirst(), radix: 16) ?? 0x121212
    return NSColor(
      srgbRed: CGFloat(n >> 16) / 255, green: CGFloat((n >> 8) & 255) / 255,
      blue: CGFloat(n & 255) / 255, alpha: 1)
  }
}
