# Amazon terms review for prime-video-filter

This is documentation, not legal advice. Text was copied by the repo owner from
Amazon and reviewed first-hand on 2026-10-23 (see
`luna-autoclaim/luna-autoclaim.terms.md`, task `T581014ef`), and the owner
decision for `prime-video-filter` was recorded on 2026-12-28 (`Tcd06f1db`).

## Source

- Amazon Conditions of Use: `https://www.amazon.com/gp/help/customer/display.html?nodeId=GLSBYFE9MGKKQXXM`
  ("Agents" section and License and Access, read 2026-10-23)

## Relevant clauses

Amazon's Conditions of Use ("Agents" clause) prohibit automated data extraction
or scraping unless the automated client complies with Amazon's Agent Policy,
including identifying itself with `Agent/<name>` in the HTTP `User-Agent`
header, not mimicking human pacing or disguising automated traffic, and not
acting without direct human initiation. A browser userscript calling `fetch()`
cannot set a custom `User-Agent` header (forbidden header in the Fetch
standard) and cannot satisfy Amazon's automated-agent requirements for
background storefront scraping.

## Owner decision & script behaviour (`Tcd06f1db`, 2026-12-28)

Owner decision: **Option A — remove background detail-page fetching; keep local
DOM filtering and passive rating capture only.**

| Behaviour in `prime-video-filter.user.js` | Terms assessment & status |
| --- | --- |
| Background detail-page fetching (`lookupRating` / `pumpRatingQueue`, `fetch(href, { credentials: 'include' })`) | **Removed in v0.3.0 (`Tcd06f1db`).** The script makes zero HTTP requests to Amazon or Prime Video (the only network request in the script is the standard `raw.githubusercontent.com` update check). |
| Local storefront card filtering (entitlement attribute/labels, watch progress bars, on-card IMDb ratings, empty row collapsing) | Reads only DOM already rendered in the user's browser tab during normal browsing. |
| Passive detail-page rating cache (`captureCurrentDetailRating`) | When the user navigates to a Prime Video detail page themselves, the script reads the IMDb rating from the already-rendered page DOM and caches it in `localStorage` so storefront filtering can reuse it later with zero background fetches. Cards without a visible or cached rating stay visible (never hidden as unrated). |
