# Settings

**Settings…** (⌘, or the Bark menu) opens a sheet over the page with its sections down the side: General
(default browser, where the address bar goes, the sidebar, off macOS whether the window's buttons show, the search engine, how long Today tabs wait for the Archive, whether ⌘Q
asks before quitting, import from Arc and from Chrome and its kind), Appearance (light, dark or auto, window
opacity, edit theme, on macOS the app icon, the active profile's theme and importing themes from Arc), Profiles (rename, switch, and
each one's menu for its icon, colour and delete), Extensions (browse the [Bark Store](mods.md), manage mods, open the Chrome Web Store, paste a store link
or id to install it, add a popular one in a click, pin or remove what is installed), Privacy (share anonymous
usage, privacy policy and clear browsing data), Agents (agent control, connected agents, the `bark` command)
and About (version, updates, help). It keeps no settings of its own: each control sends the command its menu item or the sidebar
already sends (installing is `InstallExtension`, which reports how it goes in `extensionInstall`), so it always shows what `BrowserState` says (`apps/ui/src/Settings.ts`).

Use ↑ and ↓ to move between sections. Each section opens at the top, with the title and close button
always in reach. In General ▸ Layout, the previews show the address bar in each available position using
the current profile’s theme. Use the arrow keys to change a selection, including the app icon on macOS.

## Window buttons

On Linux and Windows Bark has no system title bar: it draws the window's minimize, maximize and close itself,
at the top of the sidebar (and at the start of the top bar while the sidebar is hidden), or at the right end
of the unified top bar. **Show window
buttons** in General ▸ Layout turns them off, for tiling window managers such as niri, Hyprland or sway, where
keys move, resize and close windows. It applies at once, without a relaunch: the buttons go, and with the
address bar on top the sidebar's top row goes with them, so the tabs move up to the top of the window. With
the address bar in the sidebar the row stays for Back, Forward and Reload. In the unified layout the bar
loses its buttons and keeps its height, its navigation and its pinned extensions, with the address still
centred in the window. Everything else is unchanged: the
sidebar's empty space and the top bar still drag the window, and every keyboard shortcut still works (they
are the app menu's accelerators, which work with its bar hidden). The choice is kept in `layout.json`
(`windowButtonsShown`, shown when missing). macOS keeps its traffic lights and does not offer the switch.

`BARK_DRAWN_BUTTONS=1` makes a Bark run from this workspace on macOS draw its own buttons, as on Linux, with
the traffic lights hidden, so the switch can be tried there; a packaged Bark ignores it.

## App icon

On macOS, Appearance ▸ **App icon** picks Bark's icon in the Dock and the app switcher, as Arc's does: Bark's
own, or one of twelve alternates (Gold, Gold Onyx, Chrome, Chrome Onyx, Rose Gold, Pearl, Holo, Obsidian,
Glass, Midnight, Ember and Forest). The chosen one shows large above the grid with **Use default** beside it,
and **Change App Icon…** in the Bark menu and the palette opens Settings there. It applies at once and at
every launch, and is kept in `layout.json` (`appIcon`, Bark's own when missing or one this Bark does not
know). Finder, Launchpad and the Applications folder keep Bark's own icon: macOS lets an app change only its
Dock picture while it runs (`app.dock.setIcon`).

Each icon is an Icon Composer document: Bark's own is `assets/brand/Bark.icon`, the alternates are in
`assets/brand/app-icons`. The shell's build renders them with Xcode 26's `ictool` into
`apps/shell/dist/dock-icons` (256 pixels; again only when a document changes), which the Mac app carries in
its Resources (`scripts/pack-mac.sh`). A packaged Bark with its own icon chosen leaves the Dock to its bundle,
which macOS draws in light, dark, clear or tinted; once another was shown, Bark's own comes back as a picture
in the system's light or dark, and follows it (`apps/shell/src/app-icon.ts`). The pictures Settings shows are
committed in `apps/ui/public/app-icons`; `scripts/app-icons.sh` renders them again after a document changes.

Installing an extension asks first, as Chrome does, whether it comes from the Web Store's Add button or
from Settings: "Add “Dark Reader”?", with what it can do in Chrome's words (read and change your data on
all websites or on the sites it names, read your browsing history, manage your downloads, …) and Add
Extension or Cancel. The lines come from its manifest's permissions, host permissions and where its content
scripts run (`apps/shell/src/extension-manifest.ts`); a permission Chrome installs without a word says
nothing, and one Bark has no words for is named as it is. Settings downloads the extension before asking
and deletes it again on Cancel. The store's button asks through `electron-chrome-web-store`'s
`beforeInstall`. Extensions an agent installs (it asks in its own dialog), Arc's that an import brings
over and `BARK_EXTENSIONS` are not asked about again.
