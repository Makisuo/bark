/**
 * Feedback: a bug report or an idea, written in the feedback sheet (Help ▸ Send Feedback…, the bottom
 * bar's speech bubble, or the palette) and sent by the shell to Bark's events proxy (`apps/events`),
 * which files it as an issue. The proxy holds the GitHub token, so no Bark carries one.
 *
 * `FeedbackReport` is what goes over the wire, decoded by the proxy as it would anything from anyone.
 */
import { Schema } from "effect"

/** A bug report, which can carry a screenshot of the tab and what Bark runs on, or an idea, which does not. */
export const FeedbackKind = Schema.Literals(["Bug", "Idea"])
export type FeedbackKind = typeof FeedbackKind.Type

/** The longest title: GitHub's issue titles are cut far later, but a title is a line. */
export const MAX_FEEDBACK_TITLE = 200
/** The longest details, well under GitHub's 65,536 characters for an issue's body. */
export const MAX_FEEDBACK_DETAILS = 20_000
/** The largest screenshot, base64 included: a JPEG of the tab at most 1600 pixels wide is far less. */
export const MAX_FEEDBACK_SCREENSHOT = 3 * 1024 * 1024

/** What Bark runs on, attached to a bug report unless the user unticks it. */
export const FeedbackDiagnostics = Schema.Struct({
	version: Schema.String.check(Schema.isMaxLength(32)),
	platform: Schema.String.check(Schema.isMaxLength(32)),
	arch: Schema.String.check(Schema.isMaxLength(16)),
	osVersion: Schema.String.check(Schema.isMaxLength(64)),
	electron: Schema.String.check(Schema.isMaxLength(32)),
	chromium: Schema.String.check(Schema.isMaxLength(32)),
	extensions: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	profiles: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type FeedbackDiagnostics = typeof FeedbackDiagnostics.Type

/** One report as the shell posts it to the proxy's `/v1/feedback`. */
export const FeedbackReport = Schema.Struct({
	kind: FeedbackKind,
	title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_FEEDBACK_TITLE)),
	details: Schema.String.check(Schema.isMaxLength(MAX_FEEDBACK_DETAILS)),
	diagnostics: Schema.NullOr(FeedbackDiagnostics),
	/** A JPEG of the tab on screen, base64, or `null`. */
	screenshot: Schema.NullOr(Schema.String.check(Schema.isMaxLength(MAX_FEEDBACK_SCREENSHOT))),
})
export type FeedbackReport = typeof FeedbackReport.Type

/** What the proxy answers once the issue is filed. */
export const FeedbackFiled = Schema.Struct({ url: Schema.String })
export type FeedbackFiled = typeof FeedbackFiled.Type
