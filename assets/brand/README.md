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
- `app-icon.svg`: 1024 macOS icon (824 squircle, shadow included). Source for the `.icns` export.
- `app-icon.png`: `app-icon.svg` rendered at 1024 (`rsvg-convert -w 1024`); the shell sets it as the Dock icon.

All are drawn on a 64-unit grid; keep at least 6 units of clear space around the mark.
