# Media

As in Arc, while a tab other than the one on screen plays audio or video, a player sits at the sidebar's
foot: the media's artwork, title and site, with play and pause, previous and next track, and mute. Click
the artwork or the title to go to the tab. It shows the tab heard most recently, one still playing before
one that was paused, and stays for a paused tab until the tab loads another page, sleeps or closes. A tab
row whose page is making sound shows a speaker; click it to mute the tab (a muted tab keeps a crossed-out
speaker to unmute it). A tab left while it plays a video with sound floats the video in Picture in
Picture, and takes it back on return. So does Bark itself: switching to another app, minimizing or hiding
the window floats the video on screen, and coming back to the window takes it back.

The title, artist and artwork come from the page's Media Session when it sets one, and otherwise the
player shows the tab's title and icon. A preload each tab's page runs, in its top frame (`apps/shell/src/media-preload.ts`),
watches the session from inside the page and reports it to the shell (`MediaReport`); the player's buttons
call the handlers the page gave the session. Without a handler, play and pause act on the page's media
elements that make sound (a muted clip looping in a header is left alone); previous and next need the
page's own, so they are dimmed without one. Artwork shows only from `http(s)` URLs. Media playing in a frame
of another site (a YouTube player embedded in an article) reports nothing, so the player shows the tab,
and plays and pauses the media in every frame.

Protected video (Prime Video, Netflix, Disney+) uses Widevine DRM: Bark ships castLabs' Electron build
(`+wvcus`), waits for Widevine's CDM (`components.whenReady()` in `ElectronEngine.ts`), VMP-signs packaged
macOS and Windows builds with castLabs EVS, and grants `Bark Helper.app` `disable-library-validation` on
macOS so Google's signed CDM loads under the hardened runtime.
