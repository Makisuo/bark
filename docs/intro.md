# The intro

As Arc did, Bark opens with an animation and a sound the first time it launches: on grainy paper the mark
is put together in ink (a dot, its counter, its stem), colour floods in behind it, and then the window opens
through the mark's counter onto the browser, the cover crumbling away in grain. Its paper and ink are light
or dark as the window is. A click or any key skips it, and **Help > Replay Intro** (or Replay Intro in the
command palette) shows it again. It is drawn in the overlay view (`Intro.ts`), and `intro.json` in the
profile directory records that it has played.

## The onboarding

On that first launch the window does not open straight away. As Arc's did, the intro goes on into a few
steps on the same paper: the dog steps up out of the way and each step shows under it, one thing to decide
at a time, with Return for its main button and **Not Now** to pass it by.

- **Welcome to Bark**, which also asks whether to share anonymous usage (see [Usage data](privacy-and-telemetry.md)): it says
  what is sent and what never is (including the daily anonymous count when sharing is off), with a switch,
  on until it is turned off, and **What Bark shares**, which opens the privacy policy
  (`barkbrowser.com/privacy`) in a Little Arc over the steps. The switch, as it stands, is the answer once
  the user goes on from the step; nothing is sent before then.
- **Bring Arc with you**, on a computer that has Arc with something in it (macOS and Windows): its tabs
  (Favorites and every space's pinned tabs), its sign-ins (macOS) and its extensions, each to tick or leave.
  It is the import sheet's import in three ticks, and File → Import from Arc… still has every space and
  extension to choose from later. The import carries on behind the steps after it, and behind the browser.
- **Bring your bookmarks**, on a computer with Chrome or its kind: the profile to bring, when there are a
  few, and its bookmarks and history, each to tick or leave, as the sheet has them.
- **Make it yours**: the themes, with the browser drawn in small in the one picked. The paper turns dark
  under a dark theme, as the window it opens onto will be.
- **Open links in Bark**, unless Bark is the default browser already: Make Bark the Default Browser,
  which macOS asks to confirm. On Windows it says first that Settings is where Bark is chosen.

After the last step the dog comes back to the middle, and the window opens through its eye as it does
after the intro alone. Nothing is asked twice: like the intro, the onboarding is marked seen as it
starts, and every step is a thing the browser also has a menu item for. **Help > Welcome to Bark…** (or
the command palette) shows it again; **Replay Intro** plays the intro without it.

The shell says the intro has steps after it (`Overlay.Intro.onboarding`) and reads Arc and looks for
Chrome while the dog is built, into the same `BrowserState.arcImport` and `BrowserState.chromiumImport`
the sheets show. `Intro.ts` draws the cover and the dog,
`Onboarding.ts` the steps, and `onboarding-steps.ts` says which of them a launch has.

Before the dog is built, the cover holds still for a moment and everything after it is rehearsed under
it: the build, the opening and every step are drawn once at an opacity no screen shows. The first time a
Mac draws a kind of thing, its GPU first builds what it draws it with, and holds every frame while it
does; a first launch is the first time for all of it. Rehearsed, that happens while nothing moves, and
the cover waits for its frames to come evenly again (four seconds at most) before the first beat. What
moves on a step only slides and fades, and what can be pressed keeps a layer of its own, so the
compositor runs a step without the page's main thread.

The sound is `apps/ui/public/intro.mp3`: ["Startup sound computer"](https://freesound.org/people/xkeril/sounds/827123/)
by xkeril, from Freesound, which its author put in the public domain (CC0). The animation is timed to its
notes: the beats (`INTRO_BEATS` in `introBeats.ts`) are defined once, and the animation's CSS takes its
timing from them.
