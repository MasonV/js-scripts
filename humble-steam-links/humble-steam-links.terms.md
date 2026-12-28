# Store terms notes for humble-steam-links

This is documentation, not legal advice. Humble Bundle's terms have not been
re-read for this script yet; the Steam clause below is the one quoted in
`fanatical-autoclaim/fanatical-autoclaim.terms.md` (read 2026-10-23).

## Steam Subscriber Agreement — Section 4.C

Steam forbids automation software that automates Steam processes or controls
Steam's user interface, except where expressly permitted.

## What this means for `humble-steam-links`

| Constraint | Script behaviour |
| --- | --- |
| SSA 4.C (no automating Steam) | `@match` covers only `www.humblebundle.com`; no code runs on `store.steampowered.com`. The script builds a link with the key in the URL. You still tick Steam's agreement box and press Continue yourself. |
| Steam's activation rate limit | No bulk actions. Each human click opens at most one Steam tab. |
| Humble key reveal | Revealing happens only when you click **Reveal + open Steam** for that one key, and only for rows the script can tell are Steam keys. If Humble replaces the card and several cards share a game name, the script waits rather than reusing a key from another card. Revealing can't be undone and may stop the key being giftable. |
