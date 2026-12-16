# The Archive

As in Arc, Today tabs are not kept forever. A Today tab left unseen for 12 hours goes to the profile's
Archive, asleep or not. Tabs a profile shows and pages [in use](address-bar.md) are exempt from automatic
archiving. Clear Today sends its tabs there too. How long a tab may go unseen is chosen per profile, in
the Archive itself: 12 hours (Arc's default), 24 hours, 7 days or 30 days. The time counts while the Mac
sleeps, and the tabs are checked once a minute. Favorites and Pinned tabs are never archived on their
own; the ✕ on a Pinned row archives that tab ([The sidebar](sidebar.md#pinned-tabs-and-their-pages)).

**Archive** (the Archive menu or the palette) opens it over the page, newest first: type to search titles and
addresses, click a tab or press Enter to open it again as a Today tab (which takes it out of the Archive),
and use the cross to forget one. The palette lists the archived tabs that match what is typed under
Archive, leaving out any whose address is open again. Each profile keeps its own in `archive.json`, with
the tab's URL, title, icon and when it was archived, up to 500 tabs (the oldest go first, and an address
archived again moves to the top rather than being kept twice). Blank pages are let go, not archived. Importing from Arc brings Arc's archived tabs in among a profile's own,
by when each was archived, into the room left and never in place of its own ([Importing](importing.md#importing-from-arc)). Today tabs are kept across launches and updates in
`sidebar.json`, asleep like Favorites and Pinned tabs, with when each was last seen, so the time a tab
has left before the Archive carries over a relaunch.
