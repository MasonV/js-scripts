// ==UserScript==
// @name         YTM Desktop Handoff
// @namespace    ytm-desktop-handoff
// @version      4.2.4
// @description  Adds a handoff button to YouTube Music /watch pages that sends the current track to the YouTube Music Desktop App via the ytmd:// protocol (pauses this tab so the desktop app plays alone)
// @match        *://music.youtube.com/*
// @homepageURL  https://github.com/MasonV/js-scripts
// @supportURL   https://github.com/MasonV/js-scripts/issues
// @updateURL    https://raw.githubusercontent.com/MasonV/js-scripts/main/ytm-desktop-handoff/ytm-desktop-handoff.meta.js
// @downloadURL  https://raw.githubusercontent.com/MasonV/js-scripts/main/ytm-desktop-handoff/ytm-desktop-handoff.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @connect      raw.githubusercontent.com
// @run-at       document-idle
// ==/UserScript==

;(function () {
	'use strict'

	// ═══════════════════════════════════════════════════════════════════
	//  CONSTANTS
	// ═══════════════════════════════════════════════════════════════════

	const LOG_PREFIX = '[YTM Handoff]'
	const SCRIPT_VERSION =
		typeof GM_info !== 'undefined' && GM_info.script?.version
			? GM_info.script.version
			: '__DEV__'
	const PILL_ID = 'ytmdh-pill'
	let avToggleObserver = null
	let pillResetTimer = null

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

	const UPDATE_BANNER_ID = 'ytm-desktop-handoff-update-banner'
	const UPDATE_DISMISS_KEY = 'ytm_desktop_handoff_update_dismissed_v'
	const UPDATE_CHECKED_AT_KEY = 'ytm_desktop_handoff_update_checked_at'
	const UPDATE_REMOTE_VERSION_KEY = 'ytm_desktop_handoff_update_remote_version'
	const UPDATE_FAILED_KEY = 'ytm_desktop_handoff_update_last_check_failed'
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
		'https://raw.githubusercontent.com/MasonV/js-scripts/main/ytm-desktop-handoff/ytm-desktop-handoff.meta.js'
	const DOWNLOAD_URL =
		(typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.downloadURL) ||
		'https://raw.githubusercontent.com/MasonV/js-scripts/main/ytm-desktop-handoff/ytm-desktop-handoff.user.js'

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
	//  TRACK DETECTION
	// ═══════════════════════════════════════════════════════════════════

	/** @returns {string|null} */
	function getVideoId() {
		return new URLSearchParams(window.location.search).get('v')
	}

	/** @returns {string|null} */
	function getPlaylistId() {
		return new URLSearchParams(window.location.search).get('list')
	}

	// ═══════════════════════════════════════════════════════════════════
	//  HANDOFF
	// ═══════════════════════════════════════════════════════════════════

	/**
	 * Pauses the YT Music browser player. Pausing the underlying <video>
	 * element is sufficient — YTM's player bar listens to the element's
	 * events and updates its own UI state automatically.
	 */
	function pauseYtmPlayback() {
		const video = document.querySelector('video')
		if (video && !video.paused) {
			video.pause()
			log('Paused YT Music browser playback')
		}
	}

	/**
	 * Builds the ytmd:// URI for the current track.
	 * Format per YTMDesktop wiki: ytmd://play/<VideoId>[/<PlaylistId>]
	 * Any other shape (e.g. a watch?v= URL) still launches the app, because the
	 * OS only matches the scheme — but the app ignores it and the track never
	 * changes. That was the 4.1.0–4.2.0 bug.
	 * @param {string} videoId
	 * @param {string|null} playlistId
	 * @returns {string}
	 */
	function buildHandoffUrl(videoId, playlistId) {
		const base = `ytmd://play/${encodeURIComponent(videoId)}`
		return playlistId ? `${base}/${encodeURIComponent(playlistId)}` : base
	}

	function handoff() {
		const videoId = getVideoId()
		if (!videoId) {
			warn('No video ID in URL — nothing to hand off')
			return
		}

		const url = buildHandoffUrl(videoId, getPlaylistId())

		// Trigger the ytmd:// protocol handler without navigating away from the page.
		const iframe = document.createElement('iframe')
		iframe.style.cssText = 'display:none'
		iframe.src = url
		document.body.appendChild(iframe)
		setTimeout(() => iframe.remove(), 1000)

		log(`Handed off to YTMDesktop: ${url}`)
		setPillState('success')
		setTimeout(pauseYtmPlayback, 120)
	}

	const PILL_STATES = {
		idle:    { icon: '\u2197', label: 'YTMDesktop' },
		success: { icon: '\u2713', label: 'Sent!' },
		error:   { icon: '\u2717', label: 'Failed' },
	}

	function setPillState(state) {
		const pill = document.getElementById(PILL_ID)
		if (!pill) return
		const { icon, label } = PILL_STATES[state] ?? PILL_STATES.idle
		pill.querySelector('.ytmdh-pill-icon').textContent = icon
		pill.querySelector('.ytmdh-pill-label').textContent = label
		clearTimeout(pillResetTimer)
		if (state === 'success') pillResetTimer = setTimeout(() => setPillState('idle'), 2000)
	}

	// ═══════════════════════════════════════════════════════════════════
	//  UI — STYLES
	// ═══════════════════════════════════════════════════════════════════

	let stylesInjected = false

	function injectStyles() {
		if (stylesInjected) return
		stylesInjected = true

		GM_addStyle(`
			/* ── Inline pill — sits inside .av-toggle alongside Song/Video ── */
			#${PILL_ID} {
				display: inline-flex;
				align-items: center;
				gap: 6px;
				padding: 0 14px;
				height: 32px;
				margin-left: 8px;
				border: 1px solid rgba(255, 255, 255, 0.15);
				background: transparent;
				color: rgba(255, 255, 255, 0.7);
				font-family: 'YouTube Sans', 'Roboto', sans-serif;
				font-size: 13px;
				font-weight: 500;
				line-height: 1;
				cursor: pointer;
				border-radius: 999px;
				user-select: none;
				vertical-align: middle;
				transition: background 0.15s, color 0.15s, border-color 0.15s;
				/* Reset any inherited button styles from YTM */
				outline: none;
				box-shadow: none;
				-webkit-appearance: none;
				appearance: none;
			}
			#${PILL_ID}:hover {
				background: rgba(255, 78, 122, 0.18);
				color: #ff4e7a;
				border-color: rgba(255, 78, 122, 0.5);
			}
			#${PILL_ID}:active {
				transform: scale(0.97);
			}
			#${PILL_ID} .ytmdh-pill-icon {
				font-size: 14px;
				line-height: 1;
			}
			#${PILL_ID} .ytmdh-pill-label {
				line-height: 1;
			}

			/* ── Fixed fallback — used when .av-toggle is not found ── */
			#${PILL_ID}.ytmdh-fixed {
				position: fixed;
				top: 72px;
				right: 16px;
				z-index: 2147483647;
				margin-left: 0;
				padding: 8px 18px;
				height: auto;
				background: rgba(15, 15, 15, 0.88);
				backdrop-filter: blur(8px);
				-webkit-backdrop-filter: blur(8px);
				color: #cfcfcf;
				border-radius: 999px;
				border-color: rgba(255, 255, 255, 0.12);
				box-shadow: 0 6px 20px rgba(0, 0, 0, 0.5);
				transition: background 0.15s, color 0.15s, transform 0.1s,
					box-shadow 0.15s, border-color 0.15s;
			}
			#${PILL_ID}.ytmdh-fixed:hover {
				background: #ff4e7a;
				color: #fff;
				border-color: rgba(255, 255, 255, 0.24);
				box-shadow: 0 6px 22px rgba(255, 78, 122, 0.45);
			}
			#${PILL_ID}.ytmdh-fixed .ytmdh-pill-icon {
				font-size: 15px;
			}
		`
		)
	}

	// ═══════════════════════════════════════════════════════════════════
	//  UI — HANDOFF PILL
	// ═══════════════════════════════════════════════════════════════════

	function buildPillButton() {
		const btn = document.createElement('button')
		btn.id = PILL_ID
		btn.type = 'button'
		btn.title = 'Hand off to YT Music Desktop (pauses this tab)'
		btn.setAttribute('aria-label', 'Hand off to YT Music Desktop')

		const iconEl = document.createElement('span')
		iconEl.className = 'ytmdh-pill-icon'
		iconEl.textContent = '\u2197' // ↗

		const labelEl = document.createElement('span')
		labelEl.className = 'ytmdh-pill-label'
		labelEl.textContent = 'YTMDesktop'

		btn.appendChild(iconEl)
		btn.appendChild(labelEl)

		btn.addEventListener('click', (e) => {
			e.preventDefault()
			e.stopPropagation()
			handoff()
		})

		return btn
	}

	function mountPill() {
		injectStyles()
		removePill()

		const btn = buildPillButton()

		// Prefer embedding inline inside the av-toggle group (Song / Video / ↗ YTMDesktop).
		// The av-toggle renders into the regular (light) DOM even under ShadyDOM so a
		// standard querySelector finds it. If Polymer hasn't stamped it yet (race at
		// first load), we fall back to a fixed-position overlay and a MutationObserver
		// will re-try once the element appears.
		const avToggle = document.querySelector('.av-toggle')
		if (avToggle) {
			avToggle.appendChild(btn)
			log('Handoff pill mounted in av-toggle')
		} else {
			btn.classList.add('ytmdh-fixed')
			document.body.appendChild(btn)
			log('Handoff pill mounted (fixed fallback — av-toggle not found)')
		}
	}

	function removePill() {
		if (avToggleObserver) {
			avToggleObserver.disconnect()
			avToggleObserver = null
		}
		document.getElementById(PILL_ID)?.remove()
	}

	// ═══════════════════════════════════════════════════════════════════
	//  ROUTE HANDLING
	// ═══════════════════════════════════════════════════════════════════

	/**
	 * The ytmd:// scheme requires a video ID, so the button only makes sense
	 * on /watch routes where the URL exposes `v` (and optionally `list`).
	 * On other YTM routes we remove the button entirely.
	 */
	function handleRoute() {
		if (window.location.pathname === '/watch' && getVideoId()) {
			mountPill()

			// av-toggle is stamped by Polymer after the page shell renders.
			// If mountPill() fell back to fixed, watch for av-toggle to appear
			// and re-mount inline once it does.
			const existing = document.getElementById(PILL_ID)
			if (existing && existing.classList.contains('ytmdh-fixed')) {
				waitForAvToggle()
			}
		} else {
			removePill()
		}
	}

	/**
	 * Observes the DOM for .av-toggle to appear, then re-mounts the pill
	 * inline. Disconnects after the first successful re-mount or after the
	 * user navigates away.
	 */
	function waitForAvToggle() {
		if (avToggleObserver) avToggleObserver.disconnect()
		const observer = new MutationObserver(() => {
			const avToggle = document.querySelector('.av-toggle')
			if (!avToggle) return
			observer.disconnect()
			if (avToggleObserver === observer) avToggleObserver = null

			// Only re-mount if the pill is still in fixed-fallback mode.
			const pill = document.getElementById(PILL_ID)
			if (pill && pill.classList.contains('ytmdh-fixed')) {
				log('av-toggle appeared — re-mounting pill inline')
				mountPill()
			}
		})

		avToggleObserver = observer
		observer.observe(document.body, { childList: true, subtree: true })

		// Bail if the user navigates away before av-toggle appears.
		document.addEventListener('yt-navigate-start', () => {
			observer.disconnect()
			if (avToggleObserver === observer) avToggleObserver = null
		}, { once: true })
	}

	// ═══════════════════════════════════════════════════════════════════
	//  INIT
	// ═══════════════════════════════════════════════════════════════════

	checkForUpdate()
	handleRoute()

	// YTM is a Polymer/Lit SPA — same navigation event as youtube.com.
	document.addEventListener('yt-navigate-finish', handleRoute)

	log(`Initialized v${SCRIPT_VERSION}`)
})()
