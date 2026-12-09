<!--
	The README of the public releases repo, Makisuo/bark-releases. Kept in Bark's own repo, under
	release-repo/, with the rest of that repo's files; copy them over when they change.
-->

# Bark

Bark is a web browser in the spirit of Arc, built on Chromium: your tabs in a sidebar, sorted into
Favorites, Pinned and Today, with folders, Split View, Peek, profiles, boosts, themes and Chrome extensions
from the Chrome Web Store. It can import your spaces, tabs and sign-ins from Arc, and it has a command line
tool and MCP server, `bark`, that lets AI agents browse in tabs of their own while you watch.

This repository holds Bark's releases: the installers, the files Bark updates itself from, and the place to
report bugs and ask for features. Bark's source code is at
[github.com/Makisuo/bark](https://github.com/Makisuo/bark), under the MIT License.

Website: [barkbrowser.com](https://barkbrowser.com)

## Download

These links always reach the latest release. Every release, with its notes and older versions, is under
[Releases](https://github.com/Makisuo/bark-releases/releases).

| Platform                     | Download                                                                                                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS, Apple Silicon (M1 on) | [Bark-mac-arm64.dmg](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-mac-arm64.dmg)                                                                                                                                 |
| macOS, Intel                 | [Bark-mac-x64.dmg](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-mac-x64.dmg)                                                                                                                                     |
| Windows, x64                 | [Bark-windows-x64.exe](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-windows-x64.exe) (installer)                                                                                                                 |
| Linux, x64                   | [Bark-linux-x64.AppImage](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-linux-x64.AppImage) or [Bark-linux-x64.deb](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-linux-x64.deb)         |
| Linux, ARM64                 | [Bark-linux-arm64.AppImage](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-linux-arm64.AppImage) or [Bark-linux-arm64.deb](https://github.com/Makisuo/bark-releases/releases/latest/download/Bark-linux-arm64.deb) |

Each release also has a portable Windows zip and a Linux tarball, which don't update themselves.

- **macOS:** open the disk image and drag Bark to Applications. Bark is signed and notarized by Apple.
- **Windows:** run the installer.
- **Linux:** install the .deb (`sudo apt install ./Bark-linux-x64.deb`), or make the AppImage executable
  (`chmod +x Bark-linux-x64.AppImage`) and run it. See [Linux](#linux) below.

Once installed, Bark updates itself: it checks for a new version in the background, downloads it, and
installs it the next time you restart Bark (or at once, from **Restart to Update** at the foot of the
sidebar).

### Checking a download

Every release lists the SHA-256 of each of its files in `SHA256SUMS`. To check a download, put it in the
same folder as `SHA256SUMS` and run:

```sh
shasum -a 256 --check --ignore-missing SHA256SUMS     # macOS
sha256sum --check --ignore-missing SHA256SUMS         # Linux
```

On Windows, compare the output of `Get-FileHash Bark-windows-x64.exe` in PowerShell with the line for that
file.

## System requirements

- **macOS** 13 (Ventura) or later, on Apple Silicon or Intel.
- **Windows** 10 or 11, 64-bit (x64).
- **Linux:** a 64-bit (x64 or ARM64) distribution from the last few years, such as Ubuntu 22.04, Debian 12
  or Fedora 39, or newer, with a graphical desktop (X11 or Wayland).

## Linux

**The .deb** is the simplest way to run Bark on Ubuntu and Debian. It installs Bark to `/opt/Bark`, adds it
to your applications, and installs updates itself (asking for your password).

On **Ubuntu 24.04 and later**, AppArmor stops apps from creating the user namespaces Chromium's sandbox
needs, unless a profile allows it. The .deb installs one, `/etc/apparmor.d/bark`, as Chrome's and VS
Code's packages do. The AppImage and the tarball can't, so on those systems they stop at launch with an
error about the sandbox. Install the .deb instead, or allow Bark's sandbox yourself with the same profile,
pointed at where Bark runs from. For the AppImage, which runs from a temporary folder:

```sh
sudo tee /etc/apparmor.d/bark-appimage >/dev/null <<'EOF'
abi <abi/4.0>,
include <tunables/global>

profile bark-appimage /tmp/.mount_Bark*/bark flags=(unconfined) {
  userns,
}
EOF
sudo apparmor_parser --replace /etc/apparmor.d/bark-appimage
```

For the tarball, use the path of the `bark` file in the folder you unpacked it to instead of
`/tmp/.mount_Bark*/bark`. Please don't run Bark with `--no-sandbox`: it turns off the protection that keeps
a malicious page away from the rest of your computer.

**The AppImage** needs FUSE 2, which recent Ubuntu releases no longer install by default. If it doesn't
start, install it: `sudo apt install libfuse2t64` on Ubuntu 24.04 and later, `sudo apt install libfuse2` on
22.04.

## Reporting a bug or asking for a feature

[Open an issue](https://github.com/Makisuo/bark-releases/issues/new/choose) and pick a template. For a bug,
say which version of Bark you run (Settings ▸ About), on which system, and what you did before it went
wrong. Search the open issues first: someone may have reported it already, and a 👍 on theirs helps too.

**Found a security problem?** Please don't open an issue. Report it privately, as
[SECURITY.md](SECURITY.md) explains.

## Usage data

Bark can send anonymous usage data: which features are used, how the browser is set up at launch (counts of
tabs, profiles and extensions, never which), and its own errors, with every path, address and name scrubbed
from them before they leave. It never sends the pages you visit, what you type or anything that identifies
you; each install is known only by a random id. Bark asks before it shares any, on its first launch, and
Settings ▸ Privacy ▸ Share anonymous usage turns it off. With sharing off, Bark still sends one anonymous
daily count under a fresh random id made for that event alone, so nothing ties one day to the next (setting
`BARK_TELEMETRY=0` turns even that off).
[barkbrowser.com/privacy](https://barkbrowser.com/privacy) says exactly what is sent, where to, and why.

## Licenses

Bark is open source under the [MIT License](LICENSE.md). It includes Chromium, Electron and other
open-source software, whose licenses come with the app.
