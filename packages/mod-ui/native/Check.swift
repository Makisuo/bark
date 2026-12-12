import SwiftUI

/// Render the actual resolved styles from TypeScript on macOS, without opening a window.
@main
struct Check {
	@MainActor static func main() throws {
		let input = FileHandle.standardInput.readDataToEndOfFile()
		let styles = try JSONDecoder().decode([String: BarkStyle].self, from: input)
		guard let display = styles["display"], let row = styles["row"], let column = styles["column"],
			let tile = styles["tile"] else {
			fatalError("Missing style fixture")
		}
		precondition(display.font?.size == 32 && display.font?.tracking == -1)
		precondition(display.font?.weight == .medium && display.foreground == .muted)
		let title = display.render(color: { _ in .gray }) { Text("23°") }
		let glyphs = ImageRenderer(content: title).cgImage
		precondition((glyphs?.height ?? 0) >= 30)
		for (style, width, height) in [(row, 36, 18), (column, 18, 36)] {
			let view = style.render(color: { role in role == .key ? .blue : .red }) {
				Color.red.frame(width: 10, height: 10)
				Color.red.frame(width: 10, height: 10)
			}
			let image = ImageRenderer(content: view).cgImage
			precondition(image?.width == width && image?.height == height)
		}
		precondition(tile.background == .text && tile.foreground == .palette)
		let counter = tile.render(color: { $0 == .text ? .black : .white }) { Text("1") }
		let renderer = ImageRenderer(content: counter)
		renderer.proposedSize = ProposedViewSize(width: 80, height: 100)
		let image = renderer.cgImage
		precondition(image?.width == 80 && image?.height == 44)
		print("SwiftUI rendered display text, stacks and the Focus tile")
	}
}
