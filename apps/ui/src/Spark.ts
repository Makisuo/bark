/**
 * A burst of short lines out of a button the moment a quick action is done (Copy Link, a screenshot), as
 * React Bits' Click Spark draws them. It is drawn while the button shows its check, so it plays once when
 * the check appears; `styles.css` lays each ray out around the button's centre (`.spark`).
 */
import type { Html } from "@effect/ui/html"

const RAYS = 8

export const Spark = <M>(h: Html.H<M>) =>
	h.span
		.class("spark")
		.attr("aria-hidden", "true")
		.children(...Array.from({ length: RAYS }, () => h.span.class("spark-ray")))
