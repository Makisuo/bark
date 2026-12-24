import AppKit
import BarkHost
import WebKit

/// A page being printed, kept until the person has printed it or cancelled.
private final class Printing: NSObject {
  private static var running = Set<Printing>()
  private let done: () -> Void
  /// Where a headless run prints to, which nobody is there to choose.
  private let file: URL?

  init(_ file: URL?, _ done: @escaping () -> Void) {
    self.file = file
    self.done = done
    super.init()
    Self.running.insert(self)
  }

  @objc func ended(_ operation: NSPrintOperation, success: Bool, context: UnsafeMutableRawPointer?) {
    Self.running.remove(self)
    if let file {
      unshownPrint = try? Data(contentsOf: file)
      try? FileManager.default.removeItem(at: file)
    }
    done()
  }
}

/// Prints the page in `view`, or `frame` of it alone, over its window, and says when that is over. WebKit's
/// print view has no size of its own and prints blank pages without one, and its operation only ends when it
/// is run as a sheet: a page is drawn in another process.
func printPage(_ view: WKWebView, frame: NSObject? = nil, done: @escaping () -> Void = {}) {
  guard let window = view.window, !view.isHiddenOrHasHiddenAncestor else { return done() }
  let info = NSPrintInfo(dictionary: NSPrintInfo.shared.dictionary() as? [NSPrintInfo.AttributeKey: Any] ?? [:])
  var file: URL?
  if headless {
    let to = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).pdf")
    info.jobDisposition = .save
    info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = to
    file = to
  }
  let ofFrame = frame.flatMap {
    WebKitPrivate.object(view, "_printOperationWithPrintInfo:forFrame:", info, $0) as? NSPrintOperation
  }
  let operation = ofFrame ?? view.printOperation(with: info)
  operation.view?.frame = view.bounds
  if headless {
    operation.showsPrintPanel = false
    operation.showsProgressPanel = false
  }
  operation.runModal(
    for: window, delegate: Printing(file, done),
    didRun: #selector(Printing.ended(_:success:context:)), contextInfo: nil)
}
