# The landing page

`apps/web` is Bark's landing page. It opens and closes on a dark stage with one ribbon of light across it,
in the colours the intro floods in with, under film grain (`src/ribbon.svg`); between the two it is paper
and ink, light or dark as the system is. It is one Effect UI component (`src/Page.ts`).
`bun run build` in `apps/web` builds it with Vite and then renders it into `dist/index.html`
(`scripts/prerender.ts`, with `HtmlServer.renderToHtml`), so the words and the head are in the HTML as it
arrives, and `src/main.ts` hydrates it. `dist/` is the whole site, with relative paths, for any static
host. `bun run dev` in `apps/web` serves it at `http://localhost:5198`, mounted in the browser instead.

The browser in the hero is the browser: Bark's own UI and renderer, on made-up sites
([its README](../apps/web/README.md)). A picture holds its place until it has drawn a frame, and stays
where there is no WebGPU. That picture, one for each theme the swatches offer, and the pieces of the
sidebar on the cards (an agent's group, the Stop bar) are frames of the same demo, so the two look alike.
They are in `public/shots`, with the pieces' sizes in `src/shots.json`. After a change to how the sidebar,
the themes or the demo look, take them again and commit them, or the page opens on the old browser:

```sh
bun run build && bun run shots   # in apps/web; needs Chrome, and cwebp from `brew install webp`
```

It runs Chrome headless, and takes `public/og.jpg` too. The question Bark asks before an agent types into
a password field (`ask-*.webp`) is macOS's own alert, taken by hand.

The page asks for a GPU adapter before it hydrates. Once the window nears the screen it fetches the demo,
the renderer's script and its Wasm side by side. `scripts/rune.ts` puts the renderer in a folder named by
its contents, which browsers keep for good (`public/_headers`). The Wasm is most of the page's weight. It is
built with link-time optimization. `wasm-opt` is left out on purpose: it makes the file smaller but the
compressed download larger.

Primary download buttons use the latest stable release’s versionless installer name. The version beside
each button links to the notes for that published build, even if the shell has already bumped its version.

`/releases` lists stable and beta builds. Each has a page at `/releases/<version>` (without the tag’s
leading `v`), which **What’s new** opens after an update. These pages and the sitemap are generated
from `src/releases.json` during the build. They work without JavaScript.

Run `bun run sync:releases` in `apps/web` to refresh that snapshot from the public GitHub releases.
The sync keeps existing titles and derives new ones from the notes. Edit the title in the snapshot
for a shorter headline. Edit the notes on GitHub, as the next sync replaces them. Local builds use
the saved snapshot offline. `bun run deploy` syncs before building and publishing.

`/privacy` is the privacy policy (`src/Privacy.ts`): what Bark keeps on the computer, what it sends if the
user lets it and where that goes, written from the shell's `usage.ts`, `telemetry.ts`, `scrub.ts` and
`consent.ts`, and the events proxy, so it changes when they do. The app's welcome and Settings ▸ Privacy
open it. It is rendered into `dist/privacy.html` with the styles and without the script, as nothing on it
is touched; the footer links it, the changelog (the releases) and support (the releases repo's issues).
Every page a search engine may list takes its title, description, canonical address and sharing tags from
`pageHead` (`src/Site.ts`). The landing page adds structured data (`ABOUT_BARK` in `src/Page.ts`): the site's
name, and Bark as a free Mac browser at its latest stable version. `src/Search.test.ts` checks them, so keep
what they say to what the page and the code do. The pages for a missing address are `noindex`.
`public/` also has `robots.txt` and the PNG icons for what does not take `favicon.svg`,
drawn from `assets/brand` by `scripts/icons.sh`.

It is served from Cloudflare at [barkbrowser.com](https://barkbrowser.com/), as static assets
(`apps/web/wrangler.jsonc`). A small Worker (`apps/web/worker/index.ts`) stands in front of the Wasm alone.
It sends the copy the build compressed as far as Brotli goes, a fifth smaller than what Cloudflare makes of
it on the way out. Its calls count towards the account's limit, which files' do not. `bun run deploy` in `apps/web` builds it and publishes
it, with Wrangler signed in to the account the domain is in (`wrangler login`, or `CLOUDFLARE_API_TOKEN`
and `CLOUDFLARE_ACCOUNT_ID`). `public/_headers` sets how long the built files and the pictures are kept,
and `public/og.jpg` is the hero at 1200 by 630, the picture a link to the page is shared with.
