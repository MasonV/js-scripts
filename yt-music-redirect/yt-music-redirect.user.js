// ==UserScript==
// @name         YT Music Redirect
// @namespace    yt-music-redirect
// @version      1.6.0
// @description  Automatically redirects YouTube music videos to YouTube Music, with channel redirect management on both YouTube and YouTube Music
// @match        *://www.youtube.com/*
// @match        *://music.youtube.com/*
// @homepageURL  https://github.com/MasonV/js-scripts
// @supportURL   https://github.com/MasonV/js-scripts/issues
// @updateURL    https://raw.githubusercontent.com/MasonV/js-scripts/main/yt-music-redirect/yt-music-redirect.meta.js
// @downloadURL  https://raw.githubusercontent.com/MasonV/js-scripts/main/yt-music-redirect/yt-music-redirect.user.js
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      raw.githubusercontent.com
// @run-at       document-idle
// ==/UserScript==

;(function () {
	'use strict'

	// ═══════════════════════════════════════════════════════════════════
	//  CONSTANTS
	// ═══════════════════════════════════════════════════════════════════

	const LOG_PREFIX = '[YT Music Redirect]'
	const SCRIPT_VERSION =
		typeof GM_info !== 'undefined' && GM_info.script?.version
			? GM_info.script.version
			: '__DEV__'
	const YOUTUBE_URL_BASE = 'https://www.youtube.com/watch?v='
	const MUSIC_URL_BASE = 'https://music.youtube.com/watch?v='
	const MAX_POLL_ATTEMPTS = 30
	const YTM_POLL_ATTEMPTS = 15
	const POLL_INTERVAL_MS = 200
	const SKIP_ONCE_TTL_MS = 30 * 1000
	const CHANNEL_LIST_KEY = 'yt_music_redirect_channels_v1'
	const CHANNEL_BLOCKLIST_KEY = 'yt_music_redirect_blocklist_v1'
	const SKIP_ONCE_KEY = 'yt_music_redirect_skip_once_v1'
	const MIGRATION_FLAG_KEY = 'yt_music_redirect_gm_migrated_v1'

	// ═══════════════════════════════════════════════════════════════════
	//  LOGGING
	// ═══════════════════════════════════════════════════════════════════

	function log(msg, ...args) {
		console.log(`${LOG_PREFIX} ${msg}`, ...args)
	}

	function warn(msg, ...args) {
		console.warn(`${LOG_PREFIX} ${msg}`, ...args)
	}

	// <update-check>
	// ═══════════════════════════════════════════════════════════════════
	//  UPDATE CHECK
	//  Generated from tools/update-check.template.js — do not edit here.
	//  Change the template, then run: node tools/sync-blocks.mjs
	// ═══════════════════════════════════════════════════════════════════

	const UPDATE_BANNER_ID = 'yt-music-redirect-update-banner'
	const UPDATE_DISMISS_KEY = 'yt_music_redirect_update_dismissed_v'
	const UPDATE_CHECKED_AT_KEY = 'yt_music_redirect_update_checked_at'
	const UPDATE_REMOTE_VERSION_KEY = 'yt_music_redirect_update_remote_version'
	const UPDATE_FAILED_KEY = 'yt_music_redirect_update_last_check_failed'
	const UPDATE_COOLDOWN_MS = 6 * 60 * 60 * 1000
	// A failed lookup backs off too, but for less time than a clean check so a
	// transient blip recovers quickly while a 429 storm stays throttled.
	const UPDATE_FAILURE_COOLDOWN_MS = 30 * 60 * 1000
	const UPDATE_TIMEOUT_MS = 15 * 1000

	// Tampermonkey exposes the script's own metadata block, so these URLs
	// don't have to be hand-maintained in two places. Greasemonkey 4 does
	// not expose them, hence the literal fallbacks.
	const META_URL =
		(typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.updateURL) ||
		'https://raw.githubusercontent.com/MasonV/js-scripts/main/yt-music-redirect/yt-music-redirect.meta.js'
	const DOWNLOAD_URL =
		(typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.downloadURL) ||
		'https://raw.githubusercontent.com/MasonV/js-scripts/main/yt-music-redirect/yt-music-redirect.user.js'

	// Numeric per-segment compare. True only when `remote` is strictly newer,
	// so a local build that's ahead of main never nags. Non-numeric versions
	// (e.g. a tagged pre-release) fall back to plain inequality.
	function isNewerVersion(remote, local) {
		const r = String(remote).split('.').map(Number)
		const l = String(local).split('.').map(Number)
		if (r.some(Number.isNaN) || l.some(Number.isNaN)) return remote !== local
		for (let i = 0; i < Math.max(r.length, l.length); i++) {
			const a = r[i] || 0
			const b = l[i] || 0
			if (a > b) return true
			if (a < b) return false
		}
		return false
	}

	// Dismissal is scoped to the session *and* to the version being offered,
	// so a newer release re-surfaces the banner instead of staying hidden.
	function isUpdateDismissed(remote) {
		try {
			return sessionStorage.getItem(UPDATE_DISMISS_KEY + remote) === '1'
		} catch {
			return false
		}
	}

	function dismissUpdate(remote) {
		try {
			sessionStorage.setItem(UPDATE_DISMISS_KEY + remote, '1')
		} catch {
			/* private mode — the dismissal just won't persist */
		}
	}

	function getCachedUpdateState() {
		try {
			const checkedAt = Number(localStorage.getItem(UPDATE_CHECKED_AT_KEY) || 0)
			const remote = localStorage.getItem(UPDATE_REMOTE_VERSION_KEY) || ''
			const failed = localStorage.getItem(UPDATE_FAILED_KEY) === '1'
			return { checkedAt, remote, failed }
		} catch {
			return { checkedAt: 0, remote: '', failed: false }
		}
	}

	// Only overwrite the cached remote version when a fresh one was parsed, so a
	// failed lookup keeps any update banner that was already known.
	function setCachedUpdateState(checkedAt, remote, failed = false) {
		try {
			localStorage.setItem(UPDATE_CHECKED_AT_KEY, String(checkedAt))
			if (remote) localStorage.setItem(UPDATE_REMOTE_VERSION_KEY, String(remote))
			if (failed) localStorage.setItem(UPDATE_FAILED_KEY, '1')
			else localStorage.removeItem(UPDATE_FAILED_KEY)
		} catch {
			/* storage unavailable — fall back to uncached checks */
		}
	}

	function recordUpdateFailure(reason) {
		setCachedUpdateState(Date.now(), undefined, true)
		const retryMinutes = Math.round(UPDATE_FAILURE_COOLDOWN_MS / 60000)
		console.warn(`${LOG_PREFIX} Update check failed (${reason}); retrying in ${retryMinutes} min.`)
	}

	function checkForUpdate() {
		// A dev install has no GM_info version to compare against, so every
		// remote version would look like an update.
		if (SCRIPT_VERSION === '__DEV__') {
			console.log(`${LOG_PREFIX} Dev build — skipping update check.`)
			return
		}
		const now = Date.now()
		const cached = getCachedUpdateState()
		// Show a known update even when the next lookup is throttled or fails.
		if (cached.remote && isNewerVersion(cached.remote, SCRIPT_VERSION)) {
			showUpdateBanner(cached.remote)
		}
		const cooldown = cached.failed ? UPDATE_FAILURE_COOLDOWN_MS : UPDATE_COOLDOWN_MS
		if (cached.checkedAt > 0 && now - cached.checkedAt < cooldown) return
		try {
			GM_xmlhttpRequest({
				method: 'GET',
				url: META_URL + '?_=' + now,
				timeout: UPDATE_TIMEOUT_MS,
				onload(resp) {
					if (resp.status !== 200) {
						recordUpdateFailure(`HTTP ${resp.status}`)
						return
					}
					const match = String(resp.responseText || '').match(/@version\s+(\S+)/)
					if (!match) {
						recordUpdateFailure('no @version in response')
						return
					}
					const remote = match[1]
					setCachedUpdateState(Date.now(), remote)
					if (isNewerVersion(remote, SCRIPT_VERSION)) {
						console.log(`${LOG_PREFIX} Update available: v${SCRIPT_VERSION} → v${remote}`)
						showUpdateBanner(remote)
					} else {
						console.log(`${LOG_PREFIX} Up to date (v${SCRIPT_VERSION}).`)
					}
				},
				onerror() {
					recordUpdateFailure('network error')
				},
				ontimeout() {
					recordUpdateFailure(`timeout after ${UPDATE_TIMEOUT_MS / 1000}s`)
				},
			})
		} catch (e) {
			setCachedUpdateState(Date.now(), undefined, true)
			console.warn(`${LOG_PREFIX} Update check unavailable:`, e)
		}
	}

	function showUpdateBanner(remote) {
		if (isUpdateDismissed(remote)) return

		function inject() {
			if (document.getElementById(UPDATE_BANNER_ID)) return

			// Styled inline rather than via a stylesheet so the banner works
			// the same in every script, including the ones with no GM_addStyle
			// grant and the ones running at document-start.
			const banner = document.createElement('div')
			banner.id = UPDATE_BANNER_ID
			Object.assign(banner.style, {
				position: 'fixed',
				top: '0',
				left: '0',
				right: '0',
				zIndex: '2147483647',
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'center',
				gap: '12px',
				padding: '8px 16px',
				background: '#3b82f6',
				color: '#fff',
				fontFamily: 'system-ui, sans-serif',
				fontSize: '13px',
				lineHeight: '1.4',
				boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
			})

			const name = LOG_PREFIX.replace(/^\[|\]$/g, '')

			const message = document.createElement('span')
			message.textContent = `⬆ ${name} v${remote} available (you have v${SCRIPT_VERSION}) — click to update`
			Object.assign(message.style, { cursor: 'pointer', textDecoration: 'underline' })
			message.addEventListener('click', () => {
				window.open(DOWNLOAD_URL, '_blank', 'noopener,noreferrer')
			})

			const dismiss = document.createElement('button')
			dismiss.type = 'button'
			dismiss.textContent = '✕ Dismiss'
			Object.assign(dismiss.style, {
				flex: '0 0 auto',
				padding: '2px 10px',
				border: '1px solid rgba(255, 255, 255, 0.6)',
				borderRadius: '4px',
				background: 'transparent',
				color: '#fff',
				font: 'inherit',
				cursor: 'pointer',
			})
			dismiss.addEventListener('click', () => {
				dismissUpdate(remote)
				banner.remove()
				console.log(`${LOG_PREFIX} Update notice dismissed for this session.`)
			})

			banner.append(message, dismiss)
			document.body.prepend(banner)
		}

		// document-start scripts run before <body> exists.
		if (document.body) inject()
		else document.addEventListener('DOMContentLoaded', inject)
	}
	// </update-check>

	// ═══════════════════════════════════════════════════════════════════
	//  SHARED STORAGE & CHANNEL PREFERENCES
	// ═══════════════════════════════════════════════════════════════════

	function readStoredValue(key, fallback) {
		try {
			if (typeof GM_getValue === 'function') {
				return GM_getValue(key, fallback)
			}
			const raw = localStorage.getItem(key)
			return raw == null ? fallback : JSON.parse(raw)
		} catch {
			return fallback
		}
	}

	function writeStoredValue(key, value) {
		try {
			if (typeof GM_setValue === 'function') {
				GM_setValue(key, value)
				return
			}
			if (value == null) localStorage.removeItem(key)
			else localStorage.setItem(key, JSON.stringify(value))
		} catch (e) {
			warn(`Failed to save ${key}:`, e)
		}
	}

	function readStoredMap(key) {
		const val = readStoredValue(key, null)
		if (val && typeof val === 'object' && !Array.isArray(val)) return val
		if (typeof val === 'string') {
			try {
				const parsed = JSON.parse(val)
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
			} catch {
				return {}
			}
		}
		return {}
	}

	function writeStoredMap(key, map) {
		writeStoredValue(key, map && typeof map === 'object' ? map : {})
	}

	/**
	 * One-time migration from per-origin localStorage (used up to v1.4.6 on
	 * www.youtube.com) into Tampermonkey's cross-origin GM storage so lists
	 * stay in sync with music.youtube.com.
	 */
	function migrateLocalStorageToGm() {
		if (typeof GM_getValue !== 'function' || typeof GM_setValue !== 'function') return
		try {
			if (localStorage.getItem(MIGRATION_FLAG_KEY) === '1') return

			let migratedAny = false
			for (const key of [CHANNEL_LIST_KEY, CHANNEL_BLOCKLIST_KEY]) {
				const raw = localStorage.getItem(key)
				if (!raw) continue
				let localMap = null
				try {
					localMap = JSON.parse(raw)
				} catch {
					localMap = null
				}
				if (localMap && typeof localMap === 'object' && Object.keys(localMap).length > 0) {
					const gmMap = readStoredMap(key)
					writeStoredMap(key, mergeChannelMaps(localMap, gmMap))
					migratedAny = true
				}
			}

			localStorage.setItem(MIGRATION_FLAG_KEY, '1')
			if (migratedAny) {
				log('Migrated channel preferences from localStorage to shared script storage')
			}
		} catch (e) {
			warn('Failed to migrate localStorage preferences:', e)
		}
	}

	/** @returns {Object<string, {name: string, addedAt: number}>} */
	function getChannelList() {
		return readStoredMap(CHANNEL_LIST_KEY)
	}

	function saveChannelList(list) {
		writeStoredMap(CHANNEL_LIST_KEY, list)
	}

	function isChannelInList(channelId) {
		return Boolean(channelId && channelId in getChannelList())
	}

	function addChannel(channelId, channelName) {
		if (!channelId) return
		const list = getChannelList()
		list[channelId] = { name: channelName || list[channelId]?.name || channelId, addedAt: Date.now() }
		saveChannelList(list)
		if (isChannelBlocked(channelId)) {
			unblockChannel(channelId)
		}
		log(`Added channel "${list[channelId].name}" (${channelId}) to auto-redirect list`)
	}

	function removeChannel(channelId) {
		if (!channelId) return
		const list = getChannelList()
		const name = list[channelId]?.name
		delete list[channelId]
		saveChannelList(list)
		log(`Removed channel "${name || channelId}" (${channelId}) from auto-redirect list`)
	}

	function getBlocklist() {
		return readStoredMap(CHANNEL_BLOCKLIST_KEY)
	}

	function saveBlocklist(list) {
		writeStoredMap(CHANNEL_BLOCKLIST_KEY, list)
	}

	function isChannelBlocked(channelId) {
		return Boolean(channelId && channelId in getBlocklist())
	}

	function blockChannel(channelId, channelName) {
		if (!channelId) return
		const list = getBlocklist()
		list[channelId] = { name: channelName || list[channelId]?.name || channelId, addedAt: Date.now() }
		saveBlocklist(list)
		if (isChannelInList(channelId)) {
			removeChannel(channelId)
		}
		log(`Excluded channel "${list[channelId].name}" (${channelId}) from redirects`)
	}

	function unblockChannel(channelId) {
		if (!channelId) return
		const list = getBlocklist()
		const name = list[channelId]?.name
		delete list[channelId]
		saveBlocklist(list)
		log(`Removed channel "${name || channelId}" (${channelId}) from excluded list`)
	}

	function getChannelDisplayName(channelId, fallbackName) {
		if (fallbackName) return fallbackName
		if (!channelId) return null
		return getChannelList()[channelId]?.name || getBlocklist()[channelId]?.name || null
	}

	function setSkipOnce(videoId) {
		if (!videoId) return
		writeStoredValue(SKIP_ONCE_KEY, {
			videoId,
			expiresAt: Date.now() + SKIP_ONCE_TTL_MS,
		})
	}

	function consumeSkipOnce(videoId) {
		if (!videoId) return false
		const decision = decideSkipOnce({
			videoId,
			skipEntry: readStoredValue(SKIP_ONCE_KEY, null),
			skippedVideoId,
		})
		skippedVideoId = decision.skippedVideoId
		if (decision.consumeToken) {
			writeStoredValue(SKIP_ONCE_KEY, null)
		}
		return decision.skip
	}

	// ═══════════════════════════════════════════════════════════════════
	//  PURE LOGIC
	// ═══════════════════════════════════════════════════════════════════

	function isYouTubeMusicHost(hostname = window.location.hostname) {
		return hostname === 'music.youtube.com'
	}

	/** @returns {string|null} Video ID from a query string */
	function getVideoId(search = window.location.search) {
		const params = new URLSearchParams(search)
		return params.get('v')
	}

	/** @returns {string|null} Channel ID from a /channel/<id> pathname */
	function getChannelIdFromPath(pathname = window.location.pathname) {
		const match = String(pathname || '').match(/^\/channel\/([^/?#]+)/)
		return match ? match[1] : null
	}

	/**
	 * Merges legacy localStorage entries into GM storage, letting existing GM
	 * entries win so removals or edits made on music.youtube.com are preserved.
	 */
	function mergeChannelMaps(localMap, gmMap) {
		const safeLocal = localMap && typeof localMap === 'object' && !Array.isArray(localMap) ? localMap : {}
		const safeGm = gmMap && typeof gmMap === 'object' && !Array.isArray(gmMap) ? gmMap : {}
		return { ...safeLocal, ...safeGm }
	}

	function isSkipOnceValid(skipEntry, videoId, now = Date.now()) {
		if (!skipEntry || typeof skipEntry !== 'object' || !videoId) return false
		return (
			skipEntry.videoId === videoId &&
			typeof skipEntry.expiresAt === 'number' &&
			skipEntry.expiresAt > now
		)
	}

	/**
	 * Decides whether a video skips auto-redirect once, and whether the stored
	 * token must be consumed. The token is single-use, but the same video can
	 * be evaluated twice on YouTube: document-idle handleWatch() consumes the
	 * token, then yt-navigate-finish re-runs the check for the same URL. Once a
	 * token is consumed, the remembered video stays skipped while the URL
	 * stays on it; any other video clears the memory.
	 * @returns {{skip: boolean, consumeToken: boolean, skippedVideoId: string|null}}
	 */
	function decideSkipOnce({ videoId, skipEntry, skippedVideoId, now = Date.now() }) {
		if (!videoId) return { skip: false, consumeToken: false, skippedVideoId: null }
		if (isSkipOnceValid(skipEntry, videoId, now)) {
			return { skip: true, consumeToken: true, skippedVideoId: videoId }
		}
		if (skippedVideoId === videoId) {
			return { skip: true, consumeToken: false, skippedVideoId: videoId }
		}
		return { skip: false, consumeToken: false, skippedVideoId: null }
	}

	/**
	 * Keeps the remembered skip-once video ID only while the URL stays on it.
	 * Called on navigation; moving to a different video or off /watch clears it.
	 */
	function retainSkippedVideoId(skippedVideoId, videoId) {
		return videoId && skippedVideoId === videoId ? skippedVideoId : null
	}

	/**
	 * Returns channel map entries sorted newest-first, then alphabetically by name.
	 * @returns {Array<{channelId: string, name: string, addedAt: number}>}
	 */
	function sortChannelEntries(map) {
		if (!map || typeof map !== 'object' || Array.isArray(map)) return []
		return Object.entries(map)
			.filter(([channelId, info]) => Boolean(channelId) && info && typeof info === 'object')
			.map(([channelId, info]) => ({
				channelId,
				name: info.name || channelId,
				addedAt: typeof info.addedAt === 'number' ? info.addedAt : 0,
			}))
			.sort((a, b) => {
				if (b.addedAt !== a.addedAt) return b.addedAt - a.addedAt
				return a.name.localeCompare(b.name)
			})
	}

	function getChannelRedirectStatus({ category, channelBlocked, channelInList }) {
		if (channelBlocked) return 'blocked'
		if (channelInList) return 'auto'
		if (category === 'Music') return 'music'
		return 'manual'
	}

	function extractVideoDetailsFromPlayerResponse(resp, expectedVideoId) {
		if (!resp || !resp.videoDetails) return null
		const vd = resp.videoDetails
		// A response with no videoId is either a shell or another video. Treating
		// it as a match would make getVideoDetails accept stale SPA navigation data.
		if (!vd.videoId) return null
		if (expectedVideoId && vd.videoId !== expectedVideoId) return null
		const mf = resp.microformat?.playerMicroformatRenderer
		// YouTube moved category out of videoDetails into microformat at some point;
		// fall back through both locations.
		const category = mf?.category || vd.category || null
		const channelId = vd.channelId || mf?.externalChannelId || null
		// Neither field means the response carries nothing usable yet; returning
		// an object here would short-circuit polling before microformat arrives.
		if (!category && !channelId) return null
		return {
			category,
			channelId,
			channelName: vd.author || mf?.ownerChannelName || null,
		}
	}

	/**
	 * Combines two details sources, preferring non-null fields from primary.
	 * The live player response often has channel data while yt-page-data-updated
	 * or the initial response carries microformat's category.
	 */
	function mergeVideoDetails(primary, fallback) {
		if (!primary) return fallback || null
		if (!fallback) return primary
		return {
			category: primary.category ?? fallback.category ?? null,
			channelId: primary.channelId ?? fallback.channelId ?? null,
			channelName: primary.channelName ?? fallback.channelName ?? null,
		}
	}

	/**
	 * True when details are enough to decide the redirect without waiting for
	 * a category: a list membership already decides it.
	 */
	function hasUsableVideoDetails(details, { channelInList = false, channelBlocked = false } = {}) {
		if (!details) return false
		return details.category != null || channelInList || channelBlocked
	}

	function isMusicFromPlayerResponse(resp, expectedVideoId) {
		const details = extractVideoDetailsFromPlayerResponse(resp, expectedVideoId)
		return Boolean(details && details.category === 'Music')
	}

	/**
	 * Extracts a playerResponse object from YouTube's yt-page-data-updated
	 * custom event detail, if present.
	 */
	function extractPlayerResponseFromPageData(detail) {
		if (!detail || typeof detail !== 'object') return null
		return detail.pageData?.playerResponse || detail.playerResponse || null
	}

	/**
	 * Decides which redirect UI action a video needs, without touching the DOM.
	 * Returns 'none' when a blocked channel must also clear any stale UI left
	 * over from the previous video in an SPA navigation.
	 */
	function decideRedirectAction({ category, channelId, channelBlocked, channelInList }) {
		if (!category && !channelId) return 'button'
		if (channelBlocked) return 'none'
		if (channelInList) return 'redirect'
		if (category === 'Music') return 'redirect'
		return 'button'
	}

	// ═══════════════════════════════════════════════════════════════════
	//  VIDEO DETECTION
	// ═══════════════════════════════════════════════════════════════════

	// Latest playerResponse delivered by YouTube's yt-page-data-updated event.
	// Guarded by expectedVideoId inside extractVideoDetailsFromPlayerResponse().
	let pageDataPlayerResponse = null

	/**
	 * Reads video details from YouTube's live player element, yt-page-data-updated
	 * event payload, or embedded initial player response. Returns details only
	 * when the response matches the requested video ID (guards against stale data
	 * during SPA navigation). Never issues background HTTP fetches.
	 */
	function getVideoDetails(videoId) {
		// unsafeWindow needed because GM_xmlhttpRequest grant puts us in sandbox
		const pageDoc = unsafeWindow.document || document
		const movieResp = pageDoc.getElementById('movie_player')?.getPlayerResponse?.()
		const ytmResp = pageDoc.querySelector('ytmusic-player')?.playerApi?.getPlayerResponse?.()
		// Merge instead of short-circuiting: live responses may lack microformat
		// (category) while yt-page-data-updated or ytInitialPlayerResponse has it.
		const liveDetails = mergeVideoDetails(
			extractVideoDetailsFromPlayerResponse(movieResp, videoId),
			extractVideoDetailsFromPlayerResponse(ytmResp, videoId)
		)
		const withEvent = mergeVideoDetails(
			liveDetails,
			extractVideoDetailsFromPlayerResponse(pageDataPlayerResponse, videoId)
		)
		return mergeVideoDetails(
			withEvent,
			extractVideoDetailsFromPlayerResponse(unsafeWindow.ytInitialPlayerResponse, videoId)
		)
	}

	// ═══════════════════════════════════════════════════════════════════
	//  REDIRECT LOGIC
	// ═══════════════════════════════════════════════════════════════════

	// Tracks video IDs already evaluated this session to avoid repeat work
	const checked = new Set()
	let pollTimer = null
	let activePollVideoId = null
	// Tracks a video that timed out to the manual button without full metadata,
	// so a late yt-page-data-updated event can still complete the evaluation.
	let fallbackVideoId = null
	// Remembers the video that consumed the one-use skip token so re-evaluating
	// the same video (e.g. yt-navigate-finish) skips instead of bouncing back.
	let skippedVideoId = null

	function cancelPoll() {
		if (pollTimer) {
			clearTimeout(pollTimer)
			pollTimer = null
		}
		activePollVideoId = null
	}

	function redirectToMusic(videoId) {
		log(`Redirecting ${videoId} to YouTube Music`)
		window.location.replace(`${MUSIC_URL_BASE}${encodeURIComponent(videoId)}`)
	}

	function openOnYouTube(videoId, shouldBypassOnce) {
		if (!videoId) return
		if (shouldBypassOnce) {
			setSkipOnce(videoId)
		}
		log(`Opening ${videoId} on YouTube`)
		window.location.assign(`${YOUTUBE_URL_BASE}${encodeURIComponent(videoId)}`)
	}

	/**
	 * Decides whether to auto-redirect or show the manual redirect button.
	 * Channel list takes priority, then category check, then manual UI.
	 */
	function processVideoDetails(videoId, { category, channelId, channelName }) {
		if (getVideoId() !== videoId) return

		const action = decideRedirectAction({
			category,
			channelId,
			channelBlocked: Boolean(channelId && isChannelBlocked(channelId)),
			channelInList: Boolean(channelId && isChannelInList(channelId)),
		})

		if (action === 'none') {
			log(`Channel "${channelName}" is excluded — skipping redirect UI`)
			// Defensive: the button from the previous SPA-navigated video may
			// still be mounted with a stale videoId closure.
			removeRedirectButton()
			return
		}

		if (!category && !channelId) {
			warn(`Could not determine details for ${videoId}`)
			injectRedirectButton({ isYtm: false, videoId, channelId: null, channelName: null, category: null })
			return
		}

		log(`${videoId} — category: "${category}", channel: "${channelName}"`)

		if (action === 'redirect') {
			if (consumeSkipOnce(videoId)) {
				log(`Skipping auto-redirect once for ${videoId} (opened from YT Music)`)
				injectRedirectButton({ isYtm: false, videoId, channelId, channelName, category })
				return
			}
			if (channelId && isChannelInList(channelId)) {
				log(`Channel "${channelName}" is in auto-redirect list`)
			}
			redirectToMusic(videoId)
			return
		}

		// Not auto-redirecting — show manual button
		injectRedirectButton({ isYtm: false, videoId, channelId, channelName, category })
	}

	function handleWatch() {
		cancelPoll()
		const videoId = getVideoId()
		if (!videoId || checked.has(videoId)) return

		activePollVideoId = videoId
		log(`Checking details for ${videoId}`)
		pollForDetails(videoId, MAX_POLL_ATTEMPTS)
	}

	/**
	 * Polls in-page player responses until they reflect the current video.
	 * If metadata never becomes complete before timeout, falls back to the
	 * manual redirect button with whatever partial details are available (no
	 * background page fetch).
	 */
	function pollForDetails(videoId, remaining) {
		if (activePollVideoId !== videoId || getVideoId() !== videoId) return

		const details = getVideoDetails(videoId)
		const channelInList = Boolean(details?.channelId && isChannelInList(details.channelId))
		const channelBlocked = Boolean(details?.channelId && isChannelBlocked(details.channelId))
		// A response without a category is not final: microformat may still be
		// attached on a later poll or via yt-page-data-updated.
		if (hasUsableVideoDetails(details, { channelInList, channelBlocked })) {
			activePollVideoId = null
			fallbackVideoId = null
			checked.add(videoId)
			processVideoDetails(videoId, details)
			return
		}

		if (remaining <= 0) {
			log(`Player response incomplete for ${videoId}, falling back to manual button`)
			activePollVideoId = null
			fallbackVideoId = videoId
			checked.add(videoId)
			processVideoDetails(videoId, details || { category: null, channelId: null, channelName: null })
			return
		}

		pollTimer = setTimeout(() => {
			pollTimer = null
			pollForDetails(videoId, remaining - 1)
		}, POLL_INTERVAL_MS)
	}

	// ═══════════════════════════════════════════════════════════════════
	//  YT MUSIC ROUTE HANDLING
	// ═══════════════════════════════════════════════════════════════════

	let ytmDismissedRouteKey = null

	function getYtmRouteKey(videoId) {
		return videoId ? `watch:${videoId}` : `path:${window.location.pathname}`
	}

	function handleYtmRoute() {
		cancelPoll()
		const isWatch = window.location.pathname === '/watch'
		const videoId = isWatch ? getVideoId() : null
		const routeKey = getYtmRouteKey(videoId)

		if (ytmDismissedRouteKey === routeKey) return
		if (ytmDismissedRouteKey && ytmDismissedRouteKey !== routeKey) {
			ytmDismissedRouteKey = null
		}

		if (videoId) {
			const details = getVideoDetails(videoId)
			updateOrMountYtmUi(videoId, details)
			if (!details?.channelId || !details?.category) {
				activePollVideoId = videoId
				pollYtmDetails(videoId, YTM_POLL_ATTEMPTS)
			}
			return
		}

		const pathChannelId = getChannelIdFromPath()
		const channelName = pathChannelId ? getChannelDisplayName(pathChannelId, null) : null
		updateOrMountYtmUi(null, pathChannelId ? { category: null, channelId: pathChannelId, channelName } : null)
	}

	function pollYtmDetails(videoId, remaining) {
		if (activePollVideoId !== videoId || getVideoId() !== videoId) return
		const details = getVideoDetails(videoId)
		if (details?.channelId && details?.category) {
			updateOrMountYtmUi(videoId, details)
			return
		}
		if (details?.channelId && remaining === YTM_POLL_ATTEMPTS) {
			updateOrMountYtmUi(videoId, details)
		}
		if (remaining <= 0) {
			if (details) updateOrMountYtmUi(videoId, details)
			return
		}
		pollTimer = setTimeout(() => {
			pollTimer = null
			pollYtmDetails(videoId, remaining - 1)
		}, POLL_INTERVAL_MS)
	}

	function updateOrMountYtmUi(videoId, details) {
		const channelId = details?.channelId || null
		const channelName = getChannelDisplayName(channelId, details?.channelName || null)
		const category = details?.category || null
		const dropdown = document.getElementById(DROPDOWN_ID)
		const isOpen = Boolean(dropdown && dropdown.classList.contains('ytmr-visible'))

		if (
			uiContext &&
			uiContext.isYtm &&
			uiContext.videoId === videoId &&
			uiContext.channelId === channelId &&
			uiContext.channelName === channelName &&
			uiContext.category === category &&
			document.getElementById(MENU_BTN_ID)
		) {
			return
		}

		const sameVideoOpenInManage =
			isOpen &&
			uiView === 'manage' &&
			uiContext &&
			uiContext.isYtm &&
			uiContext.videoId === videoId

		if (sameVideoOpenInManage) {
			uiContext = { isYtm: true, videoId, channelId, channelName, category }
			updateMenuButtonAppearance()
			return
		}

		injectRedirectButton(
			{ isYtm: true, videoId, channelId, channelName, category },
			{ preserveOpen: isOpen }
		)
	}

	// ═══════════════════════════════════════════════════════════════════
	//  UI
	// ═══════════════════════════════════════════════════════════════════

	const MENU_BTN_ID = 'ytmr-menu-btn'
	const DROPDOWN_ID = 'ytmr-dropdown'
	let stylesInjected = false
	let uiContext = null
	let uiView = 'main'

	function injectStyles() {
		if (stylesInjected) return
		stylesInjected = true

		GM_addStyle(`
			/* ── Floating pill button (fixed, below masthead) ── */
			#${MENU_BTN_ID} {
				position: fixed;
				top: 72px;
				right: 16px;
				z-index: 2147483647;
				display: inline-flex;
				align-items: center;
				gap: 6px;
				height: 34px;
				padding: 0 12px;
				border: 1px solid rgba(255, 255, 255, 0.16);
				border-radius: 999px;
				background: rgba(15, 15, 15, 0.88);
				backdrop-filter: blur(8px);
				-webkit-backdrop-filter: blur(8px);
				color: #e6e6e6;
				font-family: 'YouTube Sans', 'Roboto', sans-serif;
				font-size: 13px;
				font-weight: 500;
				line-height: 1;
				cursor: pointer;
				box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
				transition: background 0.15s, border-color 0.15s, color 0.15s;
				user-select: none;
			}
			#${MENU_BTN_ID}:hover {
				background: rgba(35, 35, 35, 0.95);
				border-color: rgba(255, 255, 255, 0.3);
			}
			#${MENU_BTN_ID}.ytmr-open {
				background: rgba(40, 40, 40, 0.98);
				border-color: rgba(255, 255, 255, 0.35);
			}
			#${MENU_BTN_ID}.ytmr-btn-auto {
				border-color: rgba(144, 238, 144, 0.45);
				color: #90ee90;
			}
			#${MENU_BTN_ID}.ytmr-btn-blocked {
				color: #b0b0b0;
			}
			#${MENU_BTN_ID} .ytmr-btn-icon {
				font-size: 15px;
				line-height: 1;
			}
			#${MENU_BTN_ID} .ytmr-btn-label {
				line-height: 1;
			}

			/* ── Dropdown menu (body-level, fixed positioned) ── */
			#${DROPDOWN_ID} {
				display: none;
				position: fixed;
				min-width: 270px;
				max-width: 340px;
				background: #282828;
				border: 1px solid #444;
				border-radius: 12px;
				padding: 8px 0;
				box-shadow: 0 4px 24px rgba(0, 0, 0, 0.5);
				font-family: 'YouTube Sans', 'Roboto', sans-serif;
				font-size: 14px;
				color: #e0e0e0;
				z-index: 2147483647;
			}
			#${DROPDOWN_ID}.ytmr-visible {
				display: block;
			}
			#${DROPDOWN_ID} .ytmr-context-header {
				padding: 6px 16px 8px;
				font-size: 12px;
				color: #aaa;
				display: flex;
				align-items: center;
				justify-content: space-between;
				gap: 8px;
			}
			#${DROPDOWN_ID} .ytmr-context-name {
				font-weight: 600;
				color: #fff;
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
			}
			#${DROPDOWN_ID} .ytmr-badge {
				flex: 0 0 auto;
				padding: 2px 8px;
				border-radius: 999px;
				font-size: 11px;
				font-weight: 500;
				background: rgba(255, 255, 255, 0.08);
				color: #ccc;
			}
			#${DROPDOWN_ID} .ytmr-badge-auto {
				background: rgba(144, 238, 144, 0.15);
				color: #90ee90;
			}
			#${DROPDOWN_ID} .ytmr-badge-blocked {
				background: rgba(255, 183, 77, 0.15);
				color: #ffb74d;
			}
			#${DROPDOWN_ID} .ytmr-badge-music {
				background: rgba(255, 78, 122, 0.16);
				color: #ff7a9c;
			}
			#${DROPDOWN_ID} .ytmr-helper-note {
				padding: 4px 16px 8px;
				font-size: 12px;
				line-height: 1.35;
				color: #9e9e9e;
			}
			#${DROPDOWN_ID} .ytmr-menu-item {
				display: flex;
				align-items: center;
				gap: 10px;
				width: 100%;
				padding: 10px 16px;
				border: none;
				background: transparent;
				color: #e0e0e0;
				font-size: 14px;
				font-family: inherit;
				cursor: pointer;
				text-align: left;
				transition: background 0.1s;
				box-sizing: border-box;
			}
			#${DROPDOWN_ID} .ytmr-menu-item:hover {
				background: rgba(255, 255, 255, 0.1);
			}
			#${DROPDOWN_ID} .ytmr-menu-item .ytmr-icon {
				flex-shrink: 0;
				width: 20px;
				text-align: center;
				font-size: 15px;
			}
			#${DROPDOWN_ID} .ytmr-menu-item .ytmr-item-text {
				flex: 1;
				min-width: 0;
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
			}
			#${DROPDOWN_ID} .ytmr-menu-item .ytmr-count-pill {
				flex: 0 0 auto;
				padding: 1px 7px;
				border-radius: 999px;
				font-size: 12px;
				background: rgba(255, 255, 255, 0.12);
				color: #d0d0d0;
			}
			#${DROPDOWN_ID} .ytmr-menu-item.ytmr-redirect-item {
				color: #ff4e7a;
			}
			#${DROPDOWN_ID} .ytmr-menu-item.ytmr-yt-item {
				color: #7cc4ff;
			}
			#${DROPDOWN_ID} .ytmr-menu-item.ytmr-active {
				color: #90ee90;
			}
			#${DROPDOWN_ID} .ytmr-menu-item.ytmr-revert-item {
				color: #ffb74d;
			}
			#${DROPDOWN_ID} .ytmr-divider {
				height: 1px;
				background: #444;
				margin: 4px 0;
			}
			#${DROPDOWN_ID} .ytmr-manage-header {
				display: flex;
				align-items: center;
				gap: 8px;
				padding: 4px 12px 8px;
			}
			#${DROPDOWN_ID} .ytmr-back-btn {
				display: inline-flex;
				align-items: center;
				gap: 4px;
				padding: 4px 8px;
				border: 1px solid #444;
				border-radius: 6px;
				background: transparent;
				color: #e0e0e0;
				font-family: inherit;
				font-size: 12px;
				cursor: pointer;
			}
			#${DROPDOWN_ID} .ytmr-back-btn:hover {
				background: rgba(255, 255, 255, 0.1);
			}
			#${DROPDOWN_ID} .ytmr-manage-title {
				font-size: 13px;
				font-weight: 600;
				color: #fff;
			}
			#${DROPDOWN_ID} .ytmr-manage-scroll {
				max-height: 300px;
				overflow-y: auto;
			}
			#${DROPDOWN_ID} .ytmr-section-label {
				padding: 6px 16px 4px;
				font-size: 11px;
				font-weight: 600;
				text-transform: uppercase;
				letter-spacing: 0.05em;
				color: #9a9a9a;
			}
			#${DROPDOWN_ID} .ytmr-empty-row {
				padding: 4px 16px 8px;
				font-size: 12px;
				color: #888;
				font-style: italic;
			}
			#${DROPDOWN_ID} .ytmr-manage-row {
				display: flex;
				align-items: center;
				gap: 8px;
				padding: 5px 12px 5px 16px;
			}
			#${DROPDOWN_ID} .ytmr-manage-row:hover {
				background: rgba(255, 255, 255, 0.05);
			}
			#${DROPDOWN_ID} .ytmr-manage-name {
				flex: 1;
				min-width: 0;
				font-size: 13px;
				color: #e0e0e0;
				overflow: hidden;
				text-overflow: ellipsis;
				white-space: nowrap;
			}
			#${DROPDOWN_ID} .ytmr-remove-btn {
				flex: 0 0 auto;
				padding: 3px 8px;
				border: 1px solid rgba(255, 120, 120, 0.35);
				border-radius: 6px;
				background: transparent;
				color: #ff8a8a;
				font-family: inherit;
				font-size: 12px;
				cursor: pointer;
				white-space: nowrap;
			}
			#${DROPDOWN_ID} .ytmr-remove-btn:hover {
				background: rgba(255, 120, 120, 0.16);
			}
		`)
	}

	function positionDropdown(btn, dropdown) {
		const rect = btn.getBoundingClientRect()
		const width = dropdown.offsetWidth || 270
		dropdown.style.top = `${rect.bottom + 8}px`
		dropdown.style.left = `${Math.max(8, rect.right - width)}px`
	}

	function updateMenuButtonAppearance() {
		const btn = document.getElementById(MENU_BTN_ID)
		if (!btn || !uiContext) return

		const labelEl = btn.querySelector('.ytmr-btn-label')
		const { isYtm, channelId } = uiContext
		const inList = Boolean(channelId && isChannelInList(channelId))
		const blocked = Boolean(channelId && isChannelBlocked(channelId))

		btn.classList.toggle('ytmr-btn-auto', inList)
		btn.classList.toggle('ytmr-btn-blocked', !inList && blocked)

		let label = isYtm ? 'YT Redirect' : 'YT Music'
		if (inList) label = 'Auto-redirecting'
		else if (blocked) label = 'Redirects off'

		if (labelEl) labelEl.textContent = label
	}

	let globalListenersAttached = false

	function ensureGlobalListeners() {
		if (globalListenersAttached) return
		globalListenersAttached = true

		document.addEventListener('keydown', (e) => {
			if (e.key !== 'Escape') return
			const dropdown = document.getElementById(DROPDOWN_ID)
			const btn = document.getElementById(MENU_BTN_ID)
			if (!dropdown || !dropdown.classList.contains('ytmr-visible')) return
			dropdown.classList.remove('ytmr-visible')
			if (btn) btn.classList.remove('ytmr-open')
		})

		const onOutside = (e) => {
			const dropdown = document.getElementById(DROPDOWN_ID)
			const btn = document.getElementById(MENU_BTN_ID)
			if (!dropdown) return
			if ((btn && (e.target === btn || btn.contains(e.target))) || dropdown.contains(e.target)) return
			dropdown.classList.remove('ytmr-visible')
			if (btn) btn.classList.remove('ytmr-open')
		}
		document.addEventListener('click', onOutside, true)

		const reposition = () => {
			const dropdown = document.getElementById(DROPDOWN_ID)
			const btn = document.getElementById(MENU_BTN_ID)
			if (dropdown && btn && dropdown.classList.contains('ytmr-visible')) {
				positionDropdown(btn, dropdown)
			}
		}
		window.addEventListener('scroll', reposition, true)
		window.addEventListener('resize', reposition)
	}

	function getOrCreateMenuBtn() {
		let btn = document.getElementById(MENU_BTN_ID)
		if (btn) return btn

		btn = document.createElement('button')
		btn.type = 'button'
		btn.id = MENU_BTN_ID
		btn.title = 'YT Music Redirect'
		btn.setAttribute('aria-label', 'YT Music Redirect menu')

		const icon = document.createElement('span')
		icon.className = 'ytmr-btn-icon'
		icon.textContent = '\u266B'

		const label = document.createElement('span')
		label.className = 'ytmr-btn-label'
		label.textContent = 'YT Music'

		btn.append(icon, label)
		document.body.appendChild(btn)

		const onTrigger = (e) => {
			e.preventDefault()
			e.stopPropagation()
			log('Menu button triggered')
			const dropdown = document.getElementById(DROPDOWN_ID)
			if (!dropdown) {
				warn('Menu clicked but dropdown is missing')
				return
			}
			const willOpen = !dropdown.classList.contains('ytmr-visible')
			if (willOpen) {
				uiView = uiContext && !uiContext.videoId && !uiContext.channelId ? 'manage' : 'main'
				renderDropdown()
			}
			dropdown.classList.toggle('ytmr-visible', willOpen)
			btn.classList.toggle('ytmr-open', willOpen)
			if (willOpen) positionDropdown(btn, dropdown)
		}
		btn.addEventListener('click', onTrigger)

		ensureGlobalListeners()

		return btn
	}

	function createMenuItem(iconChar, labelText, extraClass, countBadge) {
		const btn = document.createElement('button')
		btn.type = 'button'
		btn.className = `ytmr-menu-item${extraClass ? ` ${extraClass}` : ''}`
		const icon = document.createElement('span')
		icon.className = 'ytmr-icon'
		icon.textContent = iconChar
		const text = document.createElement('span')
		text.className = 'ytmr-item-text'
		text.textContent = labelText
		btn.append(icon, text)
		if (countBadge != null) {
			const badge = document.createElement('span')
			badge.className = 'ytmr-count-pill'
			badge.textContent = String(countBadge)
			btn.appendChild(badge)
		}
		return btn
	}

	function bindItem(el, handler) {
		el.addEventListener('click', (e) => {
			e.preventDefault()
			e.stopPropagation()
			handler()
		})
	}

	function clearElement(el) {
		while (el.firstChild) {
			el.removeChild(el.firstChild)
		}
	}

	function getManagedChannelCount() {
		return Object.keys(getChannelList()).length + Object.keys(getBlocklist()).length
	}

	function appendContextHeader(dropdown, { channelId, channelName, category }) {
		const inList = Boolean(channelId && isChannelInList(channelId))
		const blocked = Boolean(channelId && isChannelBlocked(channelId))
		const status = getChannelRedirectStatus({ category, channelBlocked: blocked, channelInList: inList })

		const header = document.createElement('div')
		header.className = 'ytmr-context-header'

		const nameEl = document.createElement('span')
		nameEl.className = 'ytmr-context-name'
		nameEl.textContent = channelName || channelId || 'Current track'
		nameEl.title = nameEl.textContent

		const badge = document.createElement('span')
		badge.className = 'ytmr-badge'
		if (status === 'auto') {
			badge.classList.add('ytmr-badge-auto')
			badge.textContent = 'Auto-redirecting'
		} else if (status === 'blocked') {
			badge.classList.add('ytmr-badge-blocked')
			badge.textContent = 'Excluded'
		} else if (status === 'music') {
			badge.classList.add('ytmr-badge-music')
			badge.textContent = 'Music category'
		} else {
			badge.textContent = 'Manual'
		}

		header.append(nameEl, badge)
		dropdown.appendChild(header)
	}

	function renderMainDropdownView(dropdown) {
		const { isYtm, videoId, channelId, channelName, category } = uiContext
		const displayName = channelName || channelId || 'this channel'
		const inList = Boolean(channelId && isChannelInList(channelId))
		const blocked = Boolean(channelId && isChannelBlocked(channelId))

		if (channelId) {
			appendContextHeader(dropdown, { channelId, channelName, category })
			dropdown.appendChild(createDivider())
		}

		if (videoId) {
			if (isYtm) {
				const ytItem = createMenuItem('\u2197', 'Watch on YouTube', 'ytmr-yt-item')
				const wouldBounce = !blocked && (inList || category === 'Music')
				ytItem.title = wouldBounce
					? 'Open this video on YouTube without auto-redirecting back'
					: 'Open this video on YouTube'
				bindItem(ytItem, () => openOnYouTube(videoId, wouldBounce))
				dropdown.appendChild(ytItem)
			} else {
				const redirectItem = createMenuItem('\u266B', 'Open in YT Music', 'ytmr-redirect-item')
				bindItem(redirectItem, () => redirectToMusic(videoId))
				dropdown.appendChild(redirectItem)
			}
		}

		if (channelId) {
			if (videoId) dropdown.appendChild(createDivider())

			if (inList) {
				const stopItem = createMenuItem(
					'\u2715',
					`Stop auto-redirecting ${displayName}`,
					isYtm ? 'ytmr-revert-item' : 'ytmr-active'
				)
				stopItem.title = `Remove ${displayName} from the auto-redirect list`
				bindItem(stopItem, () => {
					removeChannel(channelId)
					refreshUiState()
				})
				dropdown.appendChild(stopItem)

				if (category === 'Music') {
					const excludeItem = createMenuItem('\u2298', `Exclude ${displayName} from redirects`)
					excludeItem.title = `Never redirect ${displayName}, even for Music-category videos`
					bindItem(excludeItem, () => {
						blockChannel(channelId, channelName)
						if (!isYtm) removeRedirectButton()
						else refreshUiState()
					})
					dropdown.appendChild(excludeItem)
				}
			} else if (blocked) {
				const allowItem = createMenuItem('\u21BB', `Allow redirects for ${displayName}`)
				allowItem.title = `Remove ${displayName} from the excluded list`
				bindItem(allowItem, () => {
					unblockChannel(channelId)
					refreshUiState()
				})
				dropdown.appendChild(allowItem)
			} else {
				const autoLabel = isYtm
					? `Auto-redirect all ${displayName}`
					: `Auto-redirect ${displayName}`
				const autoItem = createMenuItem('\u21BB', autoLabel)
				autoItem.title = `Automatically redirect all videos from ${displayName} to YT Music`
				bindItem(autoItem, () => {
					addChannel(channelId, channelName)
					refreshUiState()
				})
				dropdown.appendChild(autoItem)

				const excludeLabel = isYtm
					? `Exclude ${displayName} from redirects`
					: 'Not a music channel'
				const excludeItem = createMenuItem('\u2715', excludeLabel)
				excludeItem.title = `Never redirect or show prompt for ${displayName}`
				bindItem(excludeItem, () => {
					blockChannel(channelId, channelName)
					if (!isYtm) {
						removeRedirectButton()
						log(`Excluded "${displayName}" — redirect UI removed`)
					} else {
						refreshUiState()
					}
				})
				dropdown.appendChild(excludeItem)

				if (isYtm && category === 'Music') {
					const note = document.createElement('div')
					note.className = 'ytmr-helper-note'
					note.textContent = 'Categorized as Music — auto-redirects from YouTube unless excluded.'
					dropdown.appendChild(note)
				}
			}
		}

		dropdown.appendChild(createDivider())

		const managedCount = getManagedChannelCount()
		const manageItem = createMenuItem(
			'\u2699',
			'Manage channels',
			'',
			managedCount > 0 ? managedCount : null
		)
		bindItem(manageItem, () => {
			uiView = 'manage'
			renderDropdown()
		})
		dropdown.appendChild(manageItem)

		dropdown.appendChild(createDivider())

		const dismissItem = createMenuItem('\u00D7', 'Dismiss')
		bindItem(dismissItem, () => dismissCurrentUi())
		dropdown.appendChild(dismissItem)
	}

	function appendManageSection(scrollBox, title, entries, onRemove) {
		const label = document.createElement('div')
		label.className = 'ytmr-section-label'
		label.textContent = `${title} (${entries.length})`
		scrollBox.appendChild(label)

		if (entries.length === 0) {
			const empty = document.createElement('div')
			empty.className = 'ytmr-empty-row'
			empty.textContent = `No ${title.toLowerCase()} channels.`
			scrollBox.appendChild(empty)
			return
		}

		for (const entry of entries) {
			const row = document.createElement('div')
			row.className = 'ytmr-manage-row'

			const nameEl = document.createElement('span')
			nameEl.className = 'ytmr-manage-name'
			nameEl.textContent = entry.name
			nameEl.title = entry.name !== entry.channelId ? `${entry.name} (${entry.channelId})` : entry.channelId

			const removeBtn = document.createElement('button')
			removeBtn.type = 'button'
			removeBtn.className = 'ytmr-remove-btn'
			removeBtn.textContent = '\u2715 Remove'
			removeBtn.title = `Remove ${entry.name}`
			bindItem(removeBtn, () => {
				onRemove(entry.channelId)
				refreshUiState()
			})

			row.append(nameEl, removeBtn)
			scrollBox.appendChild(row)
		}
	}

	function renderManageDropdownView(dropdown) {
		const hasMainView = Boolean(uiContext && (uiContext.videoId || uiContext.channelId))

		const header = document.createElement('div')
		header.className = 'ytmr-manage-header'

		if (hasMainView) {
			const backBtn = document.createElement('button')
			backBtn.type = 'button'
			backBtn.className = 'ytmr-back-btn'
			backBtn.textContent = '\u2190 Back'
			bindItem(backBtn, () => {
				uiView = 'main'
				renderDropdown()
			})
			header.appendChild(backBtn)
		}

		const title = document.createElement('span')
		title.className = 'ytmr-manage-title'
		title.textContent = 'Manage channels'
		header.appendChild(title)
		dropdown.appendChild(header)

		dropdown.appendChild(createDivider())

		const scrollBox = document.createElement('div')
		scrollBox.className = 'ytmr-manage-scroll'

		const autoEntries = sortChannelEntries(getChannelList())
		const blockedEntries = sortChannelEntries(getBlocklist())

		appendManageSection(scrollBox, 'Auto-redirected', autoEntries, removeChannel)
		scrollBox.appendChild(createDivider())
		appendManageSection(scrollBox, 'Excluded', blockedEntries, unblockChannel)

		dropdown.appendChild(scrollBox)

		if (!hasMainView) {
			dropdown.appendChild(createDivider())
			const dismissItem = createMenuItem('\u00D7', 'Dismiss')
			bindItem(dismissItem, () => dismissCurrentUi())
			dropdown.appendChild(dismissItem)
		}
	}

	function renderDropdown() {
		const dropdown = document.getElementById(DROPDOWN_ID)
		const btn = document.getElementById(MENU_BTN_ID)
		if (!dropdown || !uiContext) return

		clearElement(dropdown)
		if (uiView === 'manage') renderManageDropdownView(dropdown)
		else renderMainDropdownView(dropdown)

		if (btn && dropdown.classList.contains('ytmr-visible')) {
			positionDropdown(btn, dropdown)
		}
	}

	function refreshUiState() {
		updateMenuButtonAppearance()
		renderDropdown()
	}

	function dismissCurrentUi() {
		if (uiContext?.isYtm) {
			ytmDismissedRouteKey = getYtmRouteKey(uiContext.videoId)
		}
		removeRedirectButton()
	}

	function injectRedirectButton(context, { preserveOpen = false } = {}) {
		uiContext = context
		const hasMainView = Boolean(context.videoId || context.channelId)
		if (!preserveOpen || !hasMainView) {
			uiView = hasMainView ? 'main' : 'manage'
		}

		removeDropdown()
		injectStyles()

		const menuBtn = getOrCreateMenuBtn()
		updateMenuButtonAppearance()

		const dropdown = document.createElement('div')
		dropdown.id = DROPDOWN_ID
		dropdown.addEventListener('click', (e) => e.stopPropagation())
		document.body.appendChild(dropdown)

		renderDropdown()

		if (preserveOpen) {
			dropdown.classList.add('ytmr-visible')
			menuBtn.classList.add('ytmr-open')
			positionDropdown(menuBtn, dropdown)
		}

		log('Redirect menu injected')
	}

	function createDivider() {
		const d = document.createElement('div')
		d.className = 'ytmr-divider'
		return d
	}

	function removeDropdown() {
		document.getElementById(DROPDOWN_ID)?.remove()
		// Keep the menu button's open state in sync; otherwise the next
		// injectRedirectButton() would show it visually open with no dropdown.
		document.getElementById(MENU_BTN_ID)?.classList.remove('ytmr-open')
	}

	function removeRedirectButton() {
		removeDropdown()
		const btn = document.getElementById(MENU_BTN_ID)
		if (btn) btn.remove()
		uiContext = null
	}

	// ═══════════════════════════════════════════════════════════════════
	//  EVENT LISTENERS
	// ═══════════════════════════════════════════════════════════════════

	checkForUpdate()
	migrateLocalStorageToGm()

	if (isYouTubeMusicHost()) {
		handleYtmRoute()
		document.addEventListener('yt-navigate-finish', handleYtmRoute)
		document.addEventListener('yt-page-data-updated', handleYtmRoute)
		document.addEventListener(
			'loadeddata',
			(e) => {
				if (e.target && e.target.tagName === 'VIDEO') handleYtmRoute()
			},
			true
		)
	} else {
		// Initial page load
		if (window.location.pathname === '/watch') {
			handleWatch()
		}

		// Capture fresh playerResponse payloads delivered by YouTube's SPA
		// data-update event so we never need a background HTML fetch.
		document.addEventListener('yt-page-data-updated', (e) => {
			const resp = extractPlayerResponseFromPageData(e?.detail)
			if (resp) pageDataPlayerResponse = resp
			if (window.location.pathname !== '/watch') return
			const videoId = getVideoId()
			if (!videoId) return
			if (activePollVideoId === videoId) {
				if (pollTimer) {
					clearTimeout(pollTimer)
					pollTimer = null
				}
				pollForDetails(videoId, MAX_POLL_ATTEMPTS)
			} else if (fallbackVideoId === videoId) {
				const details = getVideoDetails(videoId)
				const channelInList = Boolean(details?.channelId && isChannelInList(details.channelId))
				const channelBlocked = Boolean(details?.channelId && isChannelBlocked(details.channelId))
				if (hasUsableVideoDetails(details, { channelInList, channelBlocked })) {
					fallbackVideoId = null
					processVideoDetails(videoId, details)
				}
			}
		})

		// YouTube SPA navigation — fired after client-side route changes
		document.addEventListener('yt-navigate-finish', () => {
			// Always clear stale UI first: /watch -> /watch transitions otherwise
			// leave the previous video's button and dropdown mounted.
			removeRedirectButton()
			cancelPoll()
			fallbackVideoId = null
			// Clear cache so returning to the same video recreates the dropdown
			checked.clear()
			// The skip-once exemption belongs only to the video the URL stays on.
			const videoId = window.location.pathname === '/watch' ? getVideoId() : null
			skippedVideoId = retainSkippedVideoId(skippedVideoId, videoId)
			if (!videoId || pageDataPlayerResponse?.videoDetails?.videoId !== videoId) {
				pageDataPlayerResponse = null
			}
			if (window.location.pathname === '/watch') {
				handleWatch()
			}
		})
	}

	log('Initialized')
})()
