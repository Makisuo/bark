import SwiftUI

/// The host supplies its current palette. Sizes and tracking arrive in logical points.
struct BarkStyle: Decodable {
	enum Role: String, Decodable {
		case text, muted, accent, key, field, card, line, palette, hover, pressed
	}

	enum Layout: String, Decodable { case row, column }

	struct Typography: Decodable {
		enum Weight: Int, Decodable {
			case regular = 400, medium = 550, semibold = 600

			var value: Font.Weight {
				switch self {
				case .regular: return .regular
				case .medium: return .medium
				case .semibold: return .semibold
				}
			}
		}

		let size: CGFloat
		let weight: Weight
		let tracking: CGFloat
	}

	let font: Typography?
	let foreground: Role?
	let background: Role?
	let layout: Layout?
	let gap: CGFloat?
	let padding: CGFloat?
	let radius: CGFloat?
	let width: CGFloat?
	let height: CGFloat?
	let expand: Bool?

	@ViewBuilder private func stack<Content: View>(_ axis: Layout?, @ViewBuilder content: () -> Content) -> some View {
		switch axis {
		case .row: HStack(spacing: gap ?? 0, content: content)
		case .column: VStack(alignment: .leading, spacing: gap ?? 0, content: content)
		case nil: content()
		}
	}

	@ViewBuilder private func text<Content: View>(_ view: Content, color: (Role) -> Color) -> some View {
		let painted = view.foregroundColor(foreground.map(color))
		if let font {
			painted.font(.system(size: font.size, weight: font.weight.value)).tracking(font.tracking)
		} else {
			painted
		}
	}

	func render<Content: View>(
		in defaultLayout: Layout? = nil,
		color: (Role) -> Color,
		@ViewBuilder content: () -> Content
	) -> some View {
		text(stack(layout ?? defaultLayout, content: content), color: color)
			.padding(padding ?? 0)
			.frame(width: width, height: height)
			.frame(maxWidth: expand == true ? .infinity : nil)
			.background(background.map(color) ?? .clear, in: RoundedRectangle(cornerRadius: radius ?? 0))
	}
}
