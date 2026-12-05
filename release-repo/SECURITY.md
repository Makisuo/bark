# Security

## Reporting a vulnerability

Please report security problems in Bark privately, not in a public issue, so they can be fixed before
anyone else knows of them.

Use GitHub's private vulnerability reporting: open this repository's
[Security tab](https://github.com/Makisuo/bark-releases/security) and choose **Report a vulnerability**
([direct link](https://github.com/Makisuo/bark-releases/security/advisories/new)). Only Bark's maintainers
see the report.

Please include:

- the version of Bark (Settings ▸ About) and the system it runs on;
- what an attacker can do, and what they need to start with (a page the user visits, an installed
  extension, a local account, an agent connected to Bark…);
- steps to reproduce it, or a proof of concept.

We aim to reply within a week. Once it is fixed, the release notes credit you, unless you would
rather they didn't, and the advisory is published with the fix.

## Supported versions

Only the latest release gets security fixes. Bark updates itself, so that is the version almost everyone
runs; if yours is older, update first (Settings ▸ About ▸ Check for Updates) and check the problem is
still there.

## Scope

Bark's own code is in scope: its sidebar and settings, how it handles tabs, sessions, downloads,
permissions and extensions, its updates, and the `bark` command line tool and MCP server and the control
socket they use. A bug in Chromium itself belongs with the
[Chromium project](https://www.chromium.org/Home/chromium-security/reporting-security-bugs/) — but tell
us too if Bark ships a version with a known Chromium vulnerability.
