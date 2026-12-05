# The landing page

`apps/web` is Bark's landing page. It opens and closes on a dark stage with one ribbon of light across it,
in the colours the intro floods in with, under film grain (`src/ribbon.svg`); between the two it is paper
and ink, light or dark as the system is. It is one Effect UI component (`src/Page.ts`).
`bun run build` in `apps/web` builds it with Vite and then renders it into `dist/index.html`
(`scripts/prerender.ts`, with `HtmlServer.renderToHtml`), so the words and the head are in the HTML as it
arrives, and `src/main.ts` hydrates it. `dist/` is the whole site, with relative paths, for any static
host. `bun run dev` in `apps/web` serves it at `http://localhost:5198`, mounted in the browser instead.

The browser on the page is the browser, photographed: the window in the hero, in each theme the swatches
under it offer, and the pieces of it on the cards (an agent's group in the sidebar, the Stop bar, the
question Bark asks before an agent types into a password field). `bun run shots` in `apps/web` takes the
pictures again (`scripts/shots`), after `apps/ui` and `apps/shell` are built: it starts this workspace's
Bark in a profile of its own, on made-up `.example` sites it serves itself, opens a tab as a person does,
connects as an agent that opens three tabs in a group, and takes the window's picture with macOS's
`screencapture`, light and dark. The window comes forward for the half minute that takes. It needs a
screen that draws two pixels a point, `cwebp` (`brew install webp`) and `swift`, and writes WebP to
`public/shots` and the pieces' sizes to `src/shots.json`, which are committed. Take them again when the
sidebar's look changes.

Nothing on the page moves unless the reader makes it. The download button goes to the release of the
version in `apps/shell/package.json` (`src/release.ts`), so the site is built again after a release (see
[Releasing](releasing.md) for names that would make that unnecessary). The Mac's disk image is for Apple silicon, so the
button says "Download for Apple silicon" until the visitor's Mac says which chip it has: Chromium names
its architecture when asked, and other browsers name the graphics card WebGL draws with, which on Apple
silicon is the chip (`macChipOf` in `src/downloads.ts`). On an Intel Mac the button says "Apple silicon
only for now", and the download section says why, with the disk image anyway in case the guess is wrong.
Safari hides the card, so there the label stays honest rather than guessing.

`/privacy` is the privacy policy (`src/Privacy.ts`): what Bark keeps on the computer, what it sends if the
user lets it and where that goes, written from the shell's `usage.ts`, `telemetry.ts`, `scrub.ts` and
`consent.ts`, and the events proxy, so it changes when they do. The app's welcome and Settings ▸ Privacy
open it. It is rendered into `dist/privacy.html` with the styles and without the script, as nothing on it
is touched; the footer links it, the changelog (the releases) and support (the releases repo's issues).
`public/` also has `robots.txt`, `sitemap.xml` and the PNG icons for what does not take `favicon.svg`,
drawn from `assets/brand` by `scripts/icons.sh`.

It is served from Cloudflare at [barkbrowser.com](https://barkbrowser.com/), as static assets with no
Worker code in front (`apps/web/wrangler.jsonc`). `bun run deploy` in `apps/web` builds it and publishes
it, with Wrangler signed in to the account the domain is in (`wrangler login`, or `CLOUDFLARE_API_TOKEN`
and `CLOUDFLARE_ACCOUNT_ID`). `public/_headers` sets how long the built files and the pictures are kept,
and `public/og.jpg` is the hero at 1200 by 630, the picture a link to the page is shared with.
