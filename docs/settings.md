# Settings

**Settings…** (⌘, or the Bark menu) opens a sheet over the page with its sections down the side: General
(default browser, where the address bar goes, the sidebar, whether profiles [share Favorites](profiles.md), off macOS whether the window's buttons show, the search engine, how long Today tabs wait for the Archive, [Memory Saver](address-bar.md), whether ⌘Q
asks before quitting, import from Arc and from Chrome and its kind), Appearance (light, dark or auto, window
opacity, whether sites are darkened in Dark appearance ([Dark Mode](site-controls.md), where Chromium draws
pages), edit theme, on macOS the app icon, the active profile's theme and importing themes from Arc), Profiles (rename, switch, and
each one's menu for its icon, colour and delete, plus [encrypted folder sync](sync.md)), Extensions (browse the [Bark Store](mods.md), manage mods, and, on a host that runs Chrome extensions,
open the Chrome Web Store, paste a store link or id to install it, add a popular one in a click, pin or
remove what is installed; a host that runs none has no Chrome tab there), Privacy ([ad and tracker blocking](content-blocking.md) and its lists, share anonymous
usage, privacy policy and clear browsing data), [Shortcuts](#shortcuts), Agents (agent control, connected agents, the `bark` command)
and About (version, [updates and beta opt-in](updates.md), help). It keeps no settings of its own: each control sends the command its menu item or the sidebar
already sends (installing is `InstallExtension`, which reports how it goes in `extensionInstall`), so it always shows what `BrowserState` says (`apps/ui/src/Settings.ts`).

Search, over the sections, finds a setting by its name or by another word for it (“cookies” finds Clear
browsing data, “telemetry” the usage switch) and lists what it finds in place of the sections. The first is
chosen as you type and its page scrolls to it; Escape empties the search before it closes the sheet. A new
setting is found once `apps/ui/src/settings/settings-search.ts` names it. A window too narrow for the
sections' names has no search.

Use ↑ and ↓ to move between sections. Each section opens at the top, with the title and close button
always in reach. In General ▸ Layout, the previews show the address bar in each available position using
the current profile’s theme. Use the arrow keys to change a selection, including the app icon on macOS.

## Shortcuts

Search for **Undo Sidebar Action** to change the shortcut or press Delete while recording to turn it off.
Reset restores ⌘Z on macOS or Ctrl+Z on Windows and Linux, with **Prefer Websites**. With that priority,
editors and websites get the first chance to handle Undo. Bark's own text fields keep their usual Undo
shortcut regardless of priority. See [Undo in the palette](palette.md#history-and-closed-tabs) for which
actions it can reverse.

Settings ▸ Shortcuts lists the actions of the keyboard sheet (⌘/), in its sections, with their keys, and those that have none yet. Click the
keys to change them: the next keys pressed with ⌘ or ⌃ become the action's (keys another action had move
to this one, which is left without), Delete leaves it without any, and Escape keeps what it had. ⌘Q, ⌘H, ⌘M
the numbered keys and ⌃⌥⌘N stay the system's and Bark's. Editing keys (⌘X, ⌘C, ⌘V, ⌘A, ⌘Z and ⇧⌘Z)
are reserved, with the one exception for Undo Sidebar Action above. Switching section (Clear Browsing Data… opens Privacy),
clicking or typing in the search, or another overlay opening stops listening. Each action's menu picks who gets its keys first while
a website has the keyboard (Prefer Bark, Prefer Websites or Use Both; see [the sidebar](sidebar.md#keyboard-shortcuts-and-websites)),
and Reset brings back Bark's keys and priority. The search finds an action by its name or by its keys
spelled out: “command e”, “cmd+shift+k” and “⇧⌘K” each find that shortcut and no other. What changed is
kept in`keybindings.json` beside the other settings, and the app menu, the palette, the keyboard sheet
and every window take it at once (`packages/protocol/src/shortcuts.ts`).

## Window buttons

On Windows the main window has no title bar of its own, and Windows' minimize, maximize and close are over its
top right, with Snap Layouts on maximize: in the unified top bar or the bar over the page, or in a strip above
the page with the address in the sidebar. They stay in reach while Settings or the palette is open, when a
drag along the top still moves the window and a double click there maximizes it, and go in full screen (F11),
as in every browser there. A Little Arc keeps the system's title bar.

Where Bark draws the buttons itself, it draws the window's minimize, maximize and close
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
(`windowButtonsShown`, shown when missing). macOS keeps its traffic lights and Windows its own buttons, and
neither offers the switch.

`BARK_DRAWN_BUTTONS=1` makes a Bark run from this workspace on macOS draw its own buttons, as on Linux, with
the traffic lights hidden, so the switch can be tried there; a packaged Bark ignores it.

## App icon

On macOS, Appearance ▸ **App icon** picks Bark's icon in the Dock and the app switcher, as Arc's does: Bark's
own, or one of twelve alternates (Gold, Gold Onyx, Chrome, Chrome Onyx, Rose Gold, Pearl, Holo, Obsidian,
Glass, Midnight, Ember and Forest). The chosen one shows large above the grid with **Use default** beside it,
and **Change App Icon…** in the Bark menu and the palette opens Settings there. It applies at once and at
every launch, and is kept in `layout.json` (`appIcon`, Bark's own when missing or one this Bark does not
know). Finder, Launchpad and the Applications folder keep Bark's own icon: macOS lets an app change only its
Dock picture while it runs (`showDockIcon` in `apps/shell/native/macos/Desktop.swift`).

Each icon is an Icon Composer document: Bark's own is `assets/brand/Bark.icon`, the alternates are in
`assets/brand/app-icons`. The build renders them with Xcode 26's `ictool` into Dock pictures
(`apps/shell/scripts/dock-icons.ts`); built without it, Bark runs and the Dock keeps Bark's own icon. A
packaged Bark with its own icon chosen leaves the Dock to its bundle, which macOS draws in light, dark, clear
or tinted; once another was shown, Bark's own comes back as a picture in the system's light or dark, and
follows it (`apps/shell/src/app-icon.ts`). The pictures Settings shows are committed in
`apps/ui/public/app-icons`; `scripts/app-icons.sh` renders them again after a document changes.

Installing an extension from Settings asks first, as Chrome does: "Add “Dark Reader”?", with what it can do in
Chrome's words (read and change your data on all websites or on the sites it names, read your browsing
history, manage your downloads, …) and Add Extension or Cancel. The lines come from its manifest's
permissions, host permissions and where its content scripts run (`packages/engine/src/ExtensionManifest.ts`);
a permission Chrome installs without a word says nothing, and one Bark has no words for is named as it is.
Settings downloads the extension before asking and deletes it again on Cancel. Extensions an agent installs
(it asks in its own dialog), Arc's that an import brings over and `BARK_EXTENSIONS` are not asked about again.
