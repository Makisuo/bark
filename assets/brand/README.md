# Bark brand assets

The mark is a dog sitting in profile, one flat colour, no detail. It comes in two cuts: a small one without
the gap round its ear, which fills in below 32px, and a full one with its ear and hind leg drawn in. The app
icon is the full cut in ink on a plain white squircle.

| Colour | Hex                    | Use                                           |
| ------ | ---------------------- | --------------------------------------------- |
| Ink    | `#1C1C1E`              | The mark                                      |
| Paper  | `#FFFFFF` to `#F2F2F4` | App icon body, top to bottom (barely a shade) |

- `mark.svg`: the small cut, single path, `currentColor`. Use in the UI (sidebar header, favicon, anywhere it gets tinted).
- `mark-color.svg`: the full cut in ink on a transparent background. Use in docs and marketing.
- `Bark.icon`: the packaged Mac app's icon, an Icon Composer document (open it in Xcode 26's Icon Composer).
  Ink on paper by default, paper on ink in dark mode, and a white mark in the clear and tinted modes, so
  macOS 26 can draw it in each. `scripts/pack-mac.sh` compiles it with `actool` into the app's
  `Assets.car` and a flat `.icns` for older macOS. Its `Assets/mark.svg` is `mark-color.svg`'s path.
- `app-icons/`: the alternate app icons Settings ▸ Appearance offers on macOS, one Icon Composer document
  each, with the mark and its background as SVG layers. See [App icon](../../docs/settings.md#app-icon).
- `app-icon.svg`: 1024 macOS icon (824 squircle, shadow included), the light look flattened.
- `app-icon.png`: `app-icon.svg` rendered at 1024 (`rsvg-convert -w 1024`); the Dock icon when run as
  `electron .`, and the Windows and Linux icon.

All are drawn on a 64-unit grid; keep at least 6 units of clear space around the mark.
