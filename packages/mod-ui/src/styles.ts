/** Everything except the small document reset is opt-in. The host supplies the window's live theme. */
export const styles = `
* { box-sizing: border-box }
body { margin: 0; padding: 4px 6px 6px; font: 13px/1.35 system-ui, sans-serif; color: var(--text); overflow-wrap: anywhere }
button, input { font: inherit; color: inherit }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px }
.bk-stack, .bk-row { display: flex; gap: 7px; min-width: 0 }
.bk-stack { flex-direction: column }
.bk-row { align-items: center }
.bk-card { border-radius: 9px; background: var(--field); box-shadow: var(--field-shadow); padding: 9px }
.bk-title { font-weight: 600; letter-spacing: -.01em }
.bk-caption { color: var(--text-muted); font-size: 12px }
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
@media (prefers-reduced-motion: no-preference) {
 .bk-progress > div { transition: width 180ms ease-out }
 .bk-track::after { transition: transform 140ms ease-out }
 .bk-button, .bk-track { transition: background-color 120ms ease-out }
}
`
