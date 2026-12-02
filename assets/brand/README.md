# Bark brand assets

The mark is a lowercase **b**: a rounded stem flowing into a round bowl, one flat colour, no detail. The app
icon is that mark in ink on a plain white squircle.

| Colour | Hex                    | Use                                           |
| ------ | ---------------------- | --------------------------------------------- |
| Ink    | `#1C1C1E`              | The mark                                      |
| Paper  | `#FFFFFF` to `#F2F2F4` | App icon body, top to bottom (barely a shade) |

- `mark.svg`: single path, `currentColor`. Use in the UI (sidebar header, favicon, anywhere it gets tinted).
- `mark-color.svg`: the mark in ink on a transparent background. Use in docs and marketing.
- `app-icon.svg`: 1024 macOS icon (824 squircle, shadow included). Source for the `.icns` export.
- `app-icon.png`: `app-icon.svg` rendered at 1024 (`rsvg-convert -w 1024`); the shell sets it as the Dock icon.

All three are hand-written on a 64-unit grid; keep at least 8 units of clear space around the mark.
