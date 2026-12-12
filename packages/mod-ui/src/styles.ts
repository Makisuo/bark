import { htmlStyle } from "./html-style.ts"
import type { Style } from "./style.ts"

// Emit class defaults so an author's styled() call can override individual properties.
const declarations = (style: Style) =>
	Object.entries(htmlStyle(style))
		.filter(([, value]) => value !== undefined)
		.map(([name, value]) => name.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase()) + ":" + value)
		.join(";")

/** Everything except the small document reset is opt-in. The host supplies the window's live theme. */
export const styles = `
* { box-sizing: border-box }
:root {
	--hz-color-fg: var(--text);
	--hz-color-muted-fg: var(--text-muted);
	--hz-color-fg-2: var(--text-muted);
	--hz-color-primary: var(--accent);
	--hz-color-accent-fg: var(--accent);
	--hz-color-border: var(--line);
	--hz-color-bg: var(--palette);
	--hz-color-secondary: var(--key);
	--hz-color-toggle-track: var(--pressed);
	--hz-color-toggle-edge: var(--line);
}
:where(button[data-hz], [data-hz] button) { border: 0; padding: 0; background: transparent }
body { margin: 0; padding: 4px 6px 6px; font: 13px/1.35 system-ui, sans-serif; color: var(--text); overflow-wrap: anywhere }
button, input { font: inherit; color: inherit }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px }
.bk-stack, .bk-row { min-width: 0 }
.bk-stack { ${declarations({ layout: "column", gap: 7 })} }
.bk-row { ${declarations({ layout: "row", gap: 7 })} }
.bk-card { ${declarations({ radius: 9, background: "field", padding: 9 })}; box-shadow: var(--field-shadow) }
.bk-title { ${declarations({ font: "heading" })} }
.bk-caption { ${declarations({ font: "caption", foreground: "muted" })} }
.bk-badge { border-radius: 6px; background: var(--key); padding: 2px 6px; font: 600 11px/1.35 system-ui; font-variant-numeric: tabular-nums }
.bk-spacer { flex: 1 }
.bk-divider { width: 100%; margin: 2px 0; border: 0; border-top: 1px solid var(--line) }
.bk-field, .bk-button { border: 0; border-radius: 7px; padding: 5px 9px; min-width: 0; min-height: 28px }
.bk-field { background: var(--field); box-shadow: var(--field-shadow); width: 100% }
.bk-field::placeholder { color: var(--text-muted) }
.bk-button { background: var(--key); font-size: 12px; font-weight: 550 }
.bk-button:enabled:hover { background: var(--hover) }
.bk-button:enabled:active { background: var(--pressed) }
.bk-primary { background: var(--text); color: var(--palette) }
.bk-primary:enabled:hover { background: color-mix(in srgb, var(--text) 86%, var(--palette)) }
.bk-primary:enabled:active { background: color-mix(in srgb, var(--text) 74%, var(--palette)) }
.bk-button:disabled, .bk-field:disabled, .bk-switch:disabled { opacity: .48 }
.bk-progress { height: 5px; background: var(--line); border-radius: 5px; overflow: hidden }
.bk-progress > div { background: var(--accent); height: 100%; border-radius: inherit }
.bk-switch { display: flex; align-items: center; justify-content: space-between; gap: 8px; background: none; border: 0; min-height: 26px; padding: 0 }
.bk-track { flex: none; border-radius: 12px; width: 30px; padding: 2px; background: var(--line) }
.bk-track::after { display: block; content: ""; height: 14px; width: 14px; border-radius: 50%; background: white; box-shadow: 0 1px 3px #0003 }
.bk-switch[aria-checked=true] .bk-track { background: var(--accent) }
.bk-switch[aria-checked=true] .bk-track::after { transform: translateX(12px) }
:is([data-surface=toolbar],[data-surface=littleArc]) body { padding:0; overflow:hidden }
:is([data-surface=command],[data-surface=window]) body { padding:14px 16px }
.bk-list {display:grid;gap:2px}
.bk-item, .bk-actions, .bk-more summary,.bk-compact {display:flex;align-items:center;gap:6px}
.bk-item {padding:6px 8px;border-radius:7px}
.bk-item:focus-within,.bk-compact:hover,.bk-more summary:hover,.bk-menu button:is(:hover,:focus-visible){background:var(--hover)}
.bk-compact {width:100%;height:28px;justify-content:center; font-weight:600; font-size:12px; font-variant-numeric:tabular-nums; background:transparent; border:0;border-radius:7px; padding:0 3px}
.bk-compact:focus-visible {outline-offset:-2px}
.bk-actions {justify-content:flex-end; padding-top:10px;border-top:1px solid var(--line);margin-top:5px}
.bk-more {position:relative}
.bk-more summary {padding:4px 8px;border-radius:7px;cursor:default;font-size:12px;font-weight:550}
.bk-key {font:500 11px/1.5 system-ui; padding:0 5px;border-radius:4px;background:var(--key)}
.bk-button .bk-key {margin-left:7px;background:color-mix(in srgb,currentColor 15%,transparent)}
.bk-menu {position:absolute;right:0;bottom:calc(100% + 6px);display:grid;width:min(205px,80vw);max-height:calc(100vh - 60px);overflow:auto;padding:5px;background:var(--palette);box-shadow:0 8px 24px #0002,0 0 0 1px var(--line);border-radius:11px}
.bk-menu button {border:0;border-radius:6px;background:transparent;text-align:start;padding:7px 9px}
.bk-menu button:disabled {opacity:.5}
@media (prefers-reduced-motion: no-preference) {
 .bk-progress > div { transition: width 180ms ease-out }
 .bk-track::after { transition: transform 140ms ease-out }
 .bk-button, .bk-track { transition: background-color 120ms ease-out }
}
`
