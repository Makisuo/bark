/**
 * Tessera extension for Bark's sidebar media players (`app/Media.ts`).
 * Draws the `.media-stack` and `.media-player` cards with artwork haze, animated bars, timeline slider
 * and transport controls while `app/Media.ts` is `barkScreen`.
 */
import { extension } from "@mapletechlabs/tessera"
import { Schema } from "effect"
import { NativeClass } from "../native-contract.ts"
import type { Drawn } from "./overlays.ts"

const decodeValue = Schema.decodeUnknownOption(Schema.Struct({ value: Schema.String }))

const MediaPlayerData = Schema.Struct({
	id: Schema.String,
	title: Schema.String,
	byline: Schema.String,
	playing: Schema.Boolean,
	behind: Schema.Boolean,
	video: Schema.Boolean,
	muted: Schema.Boolean,
	favicon: Schema.NullOr(Schema.String),
	artwork: Schema.NullOr(Schema.String),
	timeline: Schema.Union([
		Schema.TaggedStruct("None", {}),
		Schema.TaggedStruct("Live", {}),
		Schema.TaggedStruct("Seekable", {
			elapsed: Schema.String,
			remaining: Schema.String,
			percent: Schema.String,
			valueText: Schema.String,
		}),
	]),
	showPip: Schema.Boolean,
	skips: Schema.Boolean,
	skipSeconds: Schema.Int,
	canPrevious: Schema.Boolean,
	canNext: Schema.Boolean,
})

export const MediaStackView = extension({
	name: "bark.mediaStack",
	props: Schema.Struct({
		players: Schema.Array(MediaPlayerData),
	}),
	events: {
		open: Schema.Struct({ id: Schema.String }),
		close: Schema.Struct({ id: Schema.String }),
		play: Schema.Struct({ id: Schema.String }),
		pause: Schema.Struct({ id: Schema.String }),
		previous: Schema.Struct({ id: Schema.String }),
		next: Schema.Struct({ id: Schema.String }),
		skip: Schema.Struct({ id: Schema.String, by: Schema.Finite }),
		scrub: Schema.Struct({ id: Schema.String, percent: Schema.Finite }),
		sound: Schema.Struct({ id: Schema.String }),
		pip: Schema.Struct({ id: Schema.String }),
	},
	platforms: ["web"],
})

const decodeMedia = Schema.decodeUnknownOption(MediaStackView.props)

export const mediaExtensions: ReadonlyArray<readonly [string, Drawn]> = [
	[
		MediaStackView.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", {
					class: "media-stack",
					role: "group",
					"aria-label": "Now Playing",
				})
				const cards: Array<typeof node> = []

				const mediaBtn = (
					glyphName: string,
					label: string,
					role: "transport" | "primary" | "start" | "end",
					disabled: boolean,
					onClick: () => boolean,
				) => {
					const btn = kit.el("button", {
						type: "button",
						class: `media-button ${role}`,
						"aria-label": label,
						disabled: disabled ? "" : undefined,
					})
					kit.append(
						btn,
						kit.el("span", { class: `icon icon-${glyphName}`, "aria-hidden": "true" }),
					)
					kit.on(btn, { click: () => (disabled ? false : onClick()) })
					return btn
				}

				return {
					node,
					set: (args) => {
						const decoded = decodeMedia(args)
						if (decoded._tag === "None") return
						const { players } = decoded.value
						kit.attr(node, "class", players.length > 1 ? "media-stack stacked" : "media-stack")
						kit.attr(
							node,
							"aria-label",
							players.length > 1 ? `Now Playing, ${players.length} tabs` : "Now Playing",
						)
						for (const old of cards) kit.remove(old)
						cards.length = 0

						for (const p of players) {
							const id = p.id
							const cls: string[] = [NativeClass.mediaPlayer]
							if (p.playing) cls.push("playing")
							if (p.behind) cls.push("behind")
							const card = kit.el("div", {
								class: cls.join(" "),
								role: "group",
								"aria-label": p.title,
							})

							const head = kit.el("div", { class: "media-head" })
							const openBtn = kit.el("button", {
								type: "button",
								class: "media-open",
								"aria-label": `Go to ${p.title}`,
							})
							kit.on(openBtn, {
								click: (_payload, onMessage) => fire("open", { id }, onMessage),
							})

							const art = kit.el("span", { class: "media-artwork" })
							const tile = kit.el("span", { class: "media-tile" })
							if (p.favicon !== null) {
								kit.append(
									tile,
									kit.el("img", {
										class: "media-haze",
										src: p.favicon,
										alt: "",
										draggable: "false",
									}),
								)
								kit.append(
									tile,
									kit.el("img", {
										class: "media-icon",
										src: p.favicon,
										alt: "",
										draggable: "false",
									}),
								)
							} else {
								kit.append(
									tile,
									kit.el("span", {
										class: `icon icon-${p.video ? "video" : "sound"}`,
										"aria-hidden": "true",
									}),
								)
							}
							if (p.artwork !== null) {
								kit.append(
									tile,
									kit.el("img", {
										class: "media-art",
										src: p.artwork,
										alt: "",
										draggable: "false",
									}),
								)
							}
							kit.append(art, tile)
							if (p.playing) {
								const bars = kit.el("span", { class: "media-bars", "aria-hidden": "true" })
								kit.append(bars, kit.el("i"))
								kit.append(bars, kit.el("i"))
								kit.append(bars, kit.el("i"))
								kit.append(art, bars)
							}
							kit.append(openBtn, art)

							const textWrap = kit.el("span", { class: NativeClass.mediaText })
							const titleSpan = kit.el("span", { class: "media-title" })
							kit.append(titleSpan, kit.text(p.title))
							const bylineSpan = kit.el("span", { class: "media-byline" })
							kit.append(bylineSpan, kit.text(p.byline))
							kit.append(textWrap, titleSpan)
							kit.append(textWrap, bylineSpan)
							kit.append(openBtn, textWrap)

							const closeBtn = kit.el("button", {
								type: "button",
								class: "media-close",
								"aria-label": "Close Player",
							})
							kit.append(
								closeBtn,
								kit.el("span", { class: "icon icon-close", "aria-hidden": "true" }),
							)
							kit.on(closeBtn, {
								click: (_payload, onMessage) => fire("close", { id }, onMessage),
							})

							kit.append(head, openBtn)
							kit.append(head, closeBtn)
							kit.append(card, head)

							const timeline = kit.el("div", { class: "media-timeline" })
							if (p.timeline._tag === "Live") {
								const live = kit.el("span", { class: "media-live" })
								kit.append(live, kit.text("Live"))
								kit.append(timeline, live)
							} else if (p.timeline._tag === "Seekable") {
								const elapsed = kit.el("span", { class: "media-time" })
								kit.append(elapsed, kit.text(p.timeline.elapsed))
								const seek = kit.el("input", {
									class: "media-seek",
									type: "range",
									min: "0",
									max: "100",
									step: "1",
									"aria-label": "Playback Position",
									"aria-valuetext": p.timeline.valueText,
									value: p.timeline.percent,
								})
								kit.prop(seek, "value", p.timeline.percent)
								kit.on(seek, {
									input: (payload, onMessage) => {
										const iv = decodeValue(payload)
										return iv._tag === "Some"
											? fire(
													"scrub",
													{ id, percent: Number(iv.value.value) },
													onMessage,
												)
											: false
									},
								})
								const remaining = kit.el("span", { class: "media-time remaining" })
								kit.append(remaining, kit.text(p.timeline.remaining))
								kit.append(timeline, elapsed)
								kit.append(timeline, seek)
								kit.append(timeline, remaining)
							}
							kit.append(card, timeline)

							const controls = kit.el("div", { class: "media-controls" })
							if (p.showPip) {
								kit.append(
									controls,
									mediaBtn("pip", "Picture in Picture", "start", false, () =>
										fire("pip", { id }),
									),
								)
							}
							if (p.skips) {
								kit.append(
									controls,
									mediaBtn(
										"skip-back",
										`Back ${p.skipSeconds} Seconds`,
										"transport",
										false,
										() => fire("skip", { id, by: -p.skipSeconds }),
									),
								)
							} else {
								kit.append(
									controls,
									mediaBtn("previous", "Previous Track", "transport", !p.canPrevious, () =>
										fire("previous", { id }),
									),
								)
							}
							kit.append(
								controls,
								p.playing
									? mediaBtn("pause-solid", "Pause", "primary", false, () =>
											fire("pause", { id }),
										)
									: mediaBtn("play-solid", "Play", "primary", false, () =>
											fire("play", { id }),
										),
							)
							if (p.skips) {
								kit.append(
									controls,
									mediaBtn(
										"skip-forward",
										`Forward ${p.skipSeconds} Seconds`,
										"transport",
										false,
										() => fire("skip", { id, by: p.skipSeconds }),
									),
								)
							} else {
								kit.append(
									controls,
									mediaBtn("next", "Next Track", "transport", !p.canNext, () =>
										fire("next", { id }),
									),
								)
							}
							kit.append(
								controls,
								mediaBtn(
									p.muted ? "muted" : "sound",
									p.muted ? "Unmute" : "Mute",
									"end",
									false,
									() => fire("sound", { id }),
								),
							)
							kit.append(card, controls)

							cards.push(card)
							kit.append(node, card)
						}
					},
				}
			},
		},
	],
]
