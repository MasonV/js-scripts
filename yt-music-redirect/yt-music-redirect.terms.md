# YouTube Terms of Service review for yt-music-redirect

This is documentation, not legal advice. Text was copied from the YouTube Terms
of Service and reviewed on 2026-11-19 (`T1bc040fe`).

## Source

- YouTube Terms of Service: `https://www.youtube.com/t/terms`
  ("Permissions and Restrictions", read 2026-11-19)

## Relevant clauses

Under **Permissions and Restrictions**, the YouTube Terms of Service state:

> You may access and use the Service as made available to you, as long as you
> comply with this Agreement and applicable law. You may view or listen to
> Content for your personal, non-commercial use.
>
> The following restrictions apply to your use of the Service. You are not
> allowed to:
>
> 1. access, reproduce, download, distribute, transmit, broadcast, display,
>    sell, license, alter, modify or otherwise use any part of the Service or
>    any Content except: (a) as expressly authorized by the Service; or (b)
>    with prior written permission from YouTube and, if applicable, the
>    respective rights holders;
> 2. circumvent, disable, fraudulently engage with, or otherwise interfere with
>    any part of the Service (or attempt to do any of these things), including
>    security-related features or features that (a) prevent or restrict the
>    copying or other use of Content or (b) limit the use of the Service or
>    Content;
> 3. access the Service using any automated means (such as robots, botnets or
>    scrapers) except (a) in the case of public search engines, in accordance
>    with YouTube's robots.txt file; or (b) with YouTube's prior written
>    permission;

## Owner decision & script behaviour (`Td875d3ab`, 2026-12-28)

Owner decision: **Option A — remove the background `fetchVideoDetails()` HTML
fallback; keep automatic redirection to YouTube Music.**

`yt-music-redirect` runs on `https://www.youtube.com/*` and
`https://music.youtube.com/*`, redirecting detected music videos from
`www.youtube.com/watch?v=<id>` to `https://music.youtube.com/watch?v=<id>`.

| Behaviour in `yt-music-redirect.user.js` | Terms assessment & recorded decision |
| --- | --- |
| In-page metadata inspection (`#movie_player.getPlayerResponse()`, `yt-page-data-updated` event detail, `ytInitialPlayerResponse`) | Reads only data already delivered to the browser tab during the user's own navigation without extra network requests. |
| Background HTML fetch in `fetchVideoDetails(videoId)` (`fetch('/watch?v=' + videoId, { credentials: 'omit' })`) | **Removed in v1.6.0 (`Td875d3ab`).** Eliminated to remove Clause 3 scraping/automated-access risk; when in-page metadata does not resolve before poll timeout, the script falls back to the manual redirect button with zero background requests. |
| Automatic navigation via `window.location.replace('https://music.youtube.com/watch?v=' + videoId)` | **Kept by owner decision (`Td875d3ab`).** Triggered 1:1 only on a `/watch` page the user explicitly opened, navigates only to YouTube's own YouTube Music frontend, makes no background scraping requests, and respects per-channel blocklists and the one-shot skip control. |
