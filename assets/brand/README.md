# Bark brand assets

The mark is a lowercase **b** read as a tree: the stem is the trunk and the bowl is its cross-section, with
the counter and pith set slightly off-centre the way real growth rings are. One idea (tree bark), no dog.

| Colour        | Hex                    | Use                                                                              |
| ------------- | ---------------------- | -------------------------------------------------------------------------------- |
| Cedar         | `#C2542D`              | The mark, primary brand hue                                                      |
| Amber         | `#F2A541`              | The pith dot, the only accent (`#F9B954` on the app icon, for contrast on cedar) |
| Sapwood       | `#FFF4E3`              | The mark on cedar backgrounds                                                    |
| Icon gradient | `#DD7443` to `#A9431F` | App icon body, top to bottom                                                     |

- `mark.svg`: single path, `currentColor`. Use in the UI (sidebar header, favicon, anywhere it gets tinted).
- `mark-color.svg`: cedar and amber on a light or transparent background. Use in docs and marketing.
- `app-icon.svg`: 1024 macOS icon (824 squircle, shadow included). Source for the `.icns` export.
- `app-icon.png`: `app-icon.svg` rendered at 1024 (`rsvg-convert -w 1024`); the shell sets it as the Dock icon.

All three are hand-written on a 64-unit grid; keep at least 8 units of clear space around the mark.
