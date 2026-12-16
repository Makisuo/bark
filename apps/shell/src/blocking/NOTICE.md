# Third-party notices for Bark's ad and tracker blocking

## The bundled domain list

`bundled-list.ts` is what Bark blocks with no list downloaded. `scripts/blocklist.ts` made it on 2026-12-16
from the two lists below, at the commits named. It read each as a hosts file and turned it into bare
domains, dropping comments, localhost entries and invalid names. It then merged the two and left out every
domain whose parent domain is listed, because a listed domain also blocks its subdomains. The same
attribution is at the top of `bundled-list.ts`, which the compiled shell keeps.

1. **AdAway default blocklist**
    - Source: <https://github.com/AdAway/adaway.github.io/blob/7b5368f03b35ec74e3984a8958494c6b88aa256b/hosts.txt>
    - Authors: Kicelo, Dominik Schuermann and the AdAway contributors
    - License: [Creative Commons Attribution 3.0 Unported (CC BY 3.0)](https://creativecommons.org/licenses/by/3.0/)
    - Changes: converted to a plain domain list and merged with list 2, as described above.

2. **Anudeep's Blacklist** (`adservers.txt`)
    - Source: <https://github.com/anudeepND/blacklist/blob/5179d7e164f3ec5b7ebb368071303fadc53e59e8/adservers.txt>
    - License: MIT License

    ```text
    Copyright (c) 2018 Anudeep ND <anudeep@protonmail.com>

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
    ```

## The scriptlets and procedural hiding

`page-script.ts` is Bark's own code, under Bark's MIT license. It follows the design of Cra's
`resources/blocklist/scriptlets.js` and `procedural.js` (<https://github.com/VictorKildahl/cra>, MIT
License, Copyright (c) 2026 Victor Kildahl). It shares only the scriptlet names, the procedural operator
names and their argument conventions with uBlock Origin, AdGuard and Adblock Plus. Their filter lists use
these names, and Bark copies none of their code.

## The optional lists

Bark does not bundle the optional lists in Settings ▸ Privacy (`subscriptions.ts`). It downloads each one
from its publisher only after someone turns it on, and keeps the copy in that person's profile folder.
Their terms:

| List                                         | Publisher and terms                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| EasyList, EasyPrivacy                        | The EasyList authors, under GPL 3 or later, or CC BY-SA 3.0 or later ([licence](https://easylist.to/pages/licence.html)) |
| uBlock filters, uBlock filters – Quick fixes | uBlock Origin's volunteers, under GPL 3 ([uAssets](https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE))         |
