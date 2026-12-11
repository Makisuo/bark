# Boosts

To combine a site change with a sidebar widget or palette command, see [Bark mods](mods.md).

As in Arc, a boost is what you change about a site for yourself. Each profile keeps its own in
`boosts.json`. A boost is for one site, a host without `www.`, and covers its subdomains; where two
match, the closer one wins. The site controls' **Boost** section makes one (Boost example.com) and
edits it:

- **Font**, **Colours** (Original, Dark, Grey, Sepia) and **Tint** (a colour washed over the page) are
  chips that apply at once. Dark inverts the page and turns pictures and video back.
- **Zap** closes the popover and lets you click elements on the page to hide them for good, one after
  another, until Escape or the page navigates. Each one is saved as a CSS selector, and turns the boost on
  (the first zap on a site makes one).
  The round button by Zap shows the zapped elements again.
- **Code** opens the boost's CSS and JavaScript in the popover. The JavaScript runs in the page's own
  world, once per document, in every frame of the site (a cross-site iframe gets its own site's boost), as
  an async function whose errors go to the page's console. Saving a change to the JavaScript reloads the
  page on screen, since JavaScript that already ran cannot be taken back. **Delete Boost** is there too.
- The switch by the heading turns the boost off without deleting it: nothing of it applies until it is
  turned back on, and picking a chip turns it on again.

The CSS goes on as a constructed style sheet (`adoptedStyleSheets`), which a site's Content Security
Policy does not block, when a frame commits its document and again when the document is ready. Edits
restyle every open page of the site at once. `apps/shell/src/boosts.ts` makes the CSS and the scripts.
The JavaScript only runs from boosts you wrote or allowed: agents can list boosts (`boost_list`), and
making, changing or deleting one (`boost_save`, `boost_delete`) asks you first, showing all of its CSS and
JavaScript (an agent's may be 3000 characters each). New JavaScript is asked about every time, even
after Allow Until Stopped. A boost cannot be for a bare top-level domain (`com`) or a shared suffix
(`co.uk`, `github.io`), which would cover every site under it. Ports and schemes are not told apart: a
`localhost` boost is on every local server. `@import` in a boost's CSS is ignored, and shadow roots are
not styled. Zap picks in the page's top frame only.
