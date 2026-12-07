# Settings

**Settings…** (⌘, or the Bark menu) opens a sheet over the page with its sections down the side: General
(default browser, where the address bar goes, the sidebar, the search engine, how long Today tabs wait for the Archive, whether ⌘Q
asks before quitting, import from Arc and from Chrome and its kind), Appearance (light, dark or auto, window
opacity, edit theme, the active profile's theme and importing themes from Arc), Profiles (rename, switch, and
each one's menu for its icon, colour and delete), Extensions (open the Chrome Web Store, paste a store link
or id to install it, add a popular one in a click, pin or remove what is installed), Privacy (share anonymous
usage, privacy policy and clear browsing data), Agents (agent control, connected agents, the `bark` command)
and About (version, updates, help). It keeps no settings of its own: each control sends the command its menu item or the sidebar
already sends (installing is `InstallExtension`, which reports how it goes in `extensionInstall`), so it always shows what `BrowserState` says (`apps/ui/src/Settings.ts`).

Installing an extension asks first, as Chrome does, whether it comes from the Web Store's Add button or
from Settings: "Add “Dark Reader”?", with what it can do in Chrome's words (read and change your data on
all websites or on the sites it names, read your browsing history, manage your downloads, …) and Add
Extension or Cancel. The lines come from its manifest's permissions, host permissions and where its content
scripts run (`apps/shell/src/extension-manifest.ts`); a permission Chrome installs without a word says
nothing, and one Bark has no words for is named as it is. Settings downloads the extension before asking
and deletes it again on Cancel. The store's button asks through `electron-chrome-web-store`'s
`beforeInstall`. Extensions an agent installs (it asks in its own dialog), Arc's that an import brings
over and `BARK_EXTENSIONS` are not asked about again.
