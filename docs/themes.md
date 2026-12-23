# Themes

As in Arc, a theme is one to three colours (more blend as a gradient), an intensity (how much of the
desktop shows through), film grain, and Light, Dark or Auto, which follows the system. Click the Bark mark
at the sidebar's foot, or run Edit Theme…, for the editor, a popover over the page in the overlay view: drag the handles on the colour pad, add or drop
colours with `+` and `−`, and pick a theme below. Edits to a preset save a copy. **Import from Arc** reads
Arc's `StorableSidebar.json` (where it is, see [Importing from Arc](importing.md)) and adds each Arc space's theme, named after the
space; without Arc on the computer, pick that file copied from another one. Themes are saved to `themes.json` in
the profile.

## Textures

The row under the themes shows the theme in each texture, in its own colours. Smooth is the plain gradient.
The others are drawn by a shader ([`shapes.wgsl`](../apps/ui/native/rune/src/shapes.wgsl)):

- **Mesh**: pools of colour that run into one another.
- **Silk**: cloth lying in folds.
- **Aurora**: curtains of light.
- **Halo**: a great soft sun, behind the middle of the sidebar.
- **Dither**: a gradient in an ordered dither.
- **Custom**: a shader of your own ([below](#your-own-shader)).

In these the grain moves each point along the colours, so one breaks up into the next, as well as laying a
film over them. Every colour drawn is a mix of the theme's, plus no more light than a Smooth theme has, so the
sidebar's text keeps its contrast. A theme of one colour is given a neighbour to draw with.

A texture flows for about three seconds as its theme comes on and then holds still, so a window at rest draws no
frames for it. It does not flow under Reduce Motion. The shapes are kept in a small picture and drawn again only
as they flow or the window is resized ([`texture.rs`](../apps/ui/native/rune/src/texture.rs)).

## Your own shader

Custom, the last texture, opens a panel beside the editor to write a shader in. It starts from Marble, or the
theme's own if it has one, and the row at its top has more to start from: Dunes, Ripples, Cells, Beams and
Contours. The window draws the shader as you type. A mistake is named with its line, and the window keeps the last
one that worked. What you wrote stays in the row as **Yours** while you try the others.

A shader is one function in [WGSL](https://www.w3.org/TR/WGSL/):

```wgsl
const RINGS = 5; // 1..14

fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f {
    let wave = .5 + .5 * sin(distance(p, vec2f(sidebar, .5)) * RINGS * 6.28 - t);
    return vec2f(wave, 0.);
}
```

- `p.y` runs from 0 to 1 down the window and `p.x` from 0 to `aspect`, its width over its height. `t` is the time in
  seconds, which runs for about three as the theme comes on and then stops. `sidebar` is where the middle of the
  sidebar is on `p.x`.
- It returns how far along the theme's colours the point is and how much light falls there, each 0 to 1. It never
  says a colour: Bark mixes the theme's own and lays the grain over them, so the sidebar's text stays readable
  whatever a shader does.
- A line like `const RINGS = 5; // 1..14` is a slider in the panel, up to eight of them.
- It may call `hash12(p)`, `value_noise(p)`, `fbm(p)`, `stir(p, t)`, and Bark's own textures: `mesh(p, t)`,
  `silk(p, t)`, `aurora(p, t)`, `slope(p, t)` and `halo(p, t, sidebar)`.

A shader may come from an agent or a synced theme, so Bark checks each before it draws it
([`shader.rs`](../apps/ui/native/rune/src/shader.rs)). It holds only functions, constants and private variables,
in at most 6000 characters, and reaches nothing of the graphics card's but its own numbers. Its loops stop once a
point has taken about 40,000 steps in them, and one that does too much besides is refused. An index past the end
of an array reads its last value. Rune compiles the shader, and does not know a few of WGSL's functions: those on
the bits of a whole number (`countOneBits`, `extractBits` and the like), the `pack` and `unpack` ones, `modf`,
`frexp`, `faceForward`, `dot` of whole numbers, and the `Fine` and `Coarse` derivatives. A shader that calls one is
refused, with its line. So is one nested too deep for the graphics card to build, as a sum of some 120 terms or a
chain of 40 `else if`s is. Where a saved one is refused, Mesh is drawn in its place.

## From an agent

An agent connected to Bark can design themes too, with `theme_preview`, `theme_save` and the rest: see
[Agents](agents.md).

## Presets

Ten presets follow the system appearance. Honey, Poppy, Lilac and Mint stay light. Lagoon, Midnight,
Orchid and Ember stay dark. You can switch any of them to Auto in the theme editor.

Afterglow (Mesh), Satin (Silk), Borealis (Aurora), Solstice (Halo) and Arcade (Dither) have a texture and follow
the system. Sherbet (Mesh) stays light.
