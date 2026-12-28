// ==UserScript==
// @name         Itch Bundle Autoclaim
// @namespace    itch-bundle-autoclaim
// @version      1.3.4
// @description  Claims all unclaimed games on an itch.io bundle download page, with automatic pagination
// @match        https://itch.io/bundle/download/*
// @homepageURL  https://github.com/MasonV/js-scripts
// @supportURL   https://github.com/MasonV/js-scripts/issues
// @updateURL    https://raw.githubusercontent.com/MasonV/js-scripts/main/itch-bundle-autoclaim/itch-bundle-autoclaim.meta.js
// @downloadURL  https://raw.githubusercontent.com/MasonV/js-scripts/main/itch-bundle-autoclaim/itch-bundle-autoclaim.user.js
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

    const SCRIPT_VERSION =
        typeof GM_info !== 'undefined' && GM_info.script?.version
            ? GM_info.script.version
            : '__DEV__'
    const LOG_PREFIX = '[Itch Autoclaim]'
    const SHORT_PREFIX = '[ICA]'
    const UI_PREFIX = 'ica'

    const STORAGE_KEY = 'itch_autoclaim_v1'
    const CLAIM_DELAY_MS = 400    // base delay between individual fetch() claims
    const NAV_DELAY_MS = 1500     // pause before navigating to the next page
    const MAX_BACKOFF_MS = 10000  // cap exponential backoff at 10s
    const MAX_CONSECUTIVE_FAILURES = 3
    const MAX_CLAIMS_PER_MINUTE = 60
    const RATE_WINDOW_MS = 60 * 1000
    const MAX_PAGES = 200          // safety cap so a repeated last page cannot loop forever
    const GAME_ROW_CONTAINER_SELECTOR = '.game_row'
    const GAME_ROW_SELECTOR = '.game_row form.form:not([data-ica-claimed="1"])'

    // ═══════════════════════════════════════════════════════════════════
    //  PURE LOGIC
    // ═══════════════════════════════════════════════════════════════════

    function parseRetryAfterMs(headerValue, now = Date.now()) {
        if (headerValue == null) return 0
        const trimmed = String(headerValue).trim()
        if (!trimmed) return 0
        if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
            const seconds = Number(trimmed)
            return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : 0
        }
        const dateMs = Date.parse(trimmed)
        if (!Number.isNaN(dateMs)) {
            return Math.max(0, dateMs - now)
        }
        return 0
    }

    function isLoginRedirectUrl(url) {
        if (!url || typeof url !== 'string') return false
        try {
            const parsed = new URL(url, 'https://itch.io')
            const p = parsed.pathname.toLowerCase()
            return p === '/login' || p.startsWith('/login/') || p === '/user/login' || p.startsWith('/user/login/')
        } catch {
            return false
        }
    }

    function classifyClaimResponse(resp, now = Date.now()) {
        if (!resp || typeof resp !== 'object') {
            return { ok: false, status: 0, reason: 'No response', retryAfterMs: 0 }
        }
        const rawRetryAfter =
            resp.headers && typeof resp.headers.get === 'function'
                ? resp.headers.get('Retry-After')
                : null
        const retryAfterMs = parseRetryAfterMs(rawRetryAfter, now)

        if (resp.type === 'opaqueredirect') {
            return {
                ok: false,
                status: 0,
                reason: 'Opaque redirect (unverified status)',
                retryAfterMs,
            }
        }

        const status = typeof resp.status === 'number' ? resp.status : 0

        if (status === 429) {
            return {
                ok: false,
                status: 429,
                reason: 'Rate limited (HTTP 429)',
                retryAfterMs,
            }
        }

        if (isLoginRedirectUrl(resp.url)) {
            return {
                ok: false,
                status,
                reason: 'Redirected to login (session expired)',
                retryAfterMs,
            }
        }

        if (!resp.ok || status < 200 || status >= 300) {
            return {
                ok: false,
                status,
                reason: `HTTP ${status || 'error'}`,
                retryAfterMs,
            }
        }

        return { ok: true, status, reason: null, retryAfterMs: 0 }
    }

    function computeBackoffDelayMs(
        baseDelayMs,
        consecutiveFailures,
        retryAfterMs = 0,
        maxBackoffMs = MAX_BACKOFF_MS,
    ) {
        const base = Math.max(0, Number(baseDelayMs) || 0)
        const failures = Math.max(0, Math.floor(Number(consecutiveFailures) || 0))
        const retry = Math.max(0, Number(retryAfterMs) || 0)
        const cap = Math.max(base, Number(maxBackoffMs) || MAX_BACKOFF_MS)
        const delay = failures === 0 ? base : Math.min(cap, base * (2 ** failures))
        return Math.max(delay, retry)
    }

    function pruneClaimTimestamps(timestamps, now = Date.now(), windowMs = RATE_WINDOW_MS) {
        if (!Array.isArray(timestamps)) return []
        const cutoff = now - windowMs
        return timestamps
            .filter(t => typeof t === 'number' && Number.isFinite(t) && t > cutoff && t <= now)
            .sort((a, b) => a - b)
    }

    function computeRateCapWaitMs(
        timestamps,
        now = Date.now(),
        maxPerMinute = MAX_CLAIMS_PER_MINUTE,
        windowMs = RATE_WINDOW_MS,
    ) {
        const active = pruneClaimTimestamps(timestamps, now, windowMs)
        if (active.length < maxPerMinute) return 0
        const oldestInWindow = active[active.length - maxPerMinute]
        return Math.max(0, oldestInWindow + windowMs - now)
    }

    function recordClaimOutcome(consecutiveFailures, ok, maxFailures = MAX_CONSECUTIVE_FAILURES) {
        const prev = Math.max(0, Math.floor(Number(consecutiveFailures) || 0))
        const nextFailures = ok ? 0 : prev + 1
        return {
            consecutiveFailures: nextFailures,
            halted: nextFailures >= maxFailures,
        }
    }

    function shouldWaitAfterAttempt(index, totalForms, consecutiveFailures) {
        return index < totalForms - 1 || consecutiveFailures > 0
    }

    function buildClearedState(existingState, now = Date.now(), windowMs = RATE_WINDOW_MS) {
        return {
            active: false,
            totalClaimed: 0,
            pagesVisited: 0,
            consecutiveFailures: 0,
            claimTimestamps: pruneClaimTimestamps(existingState?.claimTimestamps, now, windowMs),
        }
    }

    function decidePageAction({
        gameRowCount,
        claimableCount,
        page,
        maxPages = MAX_PAGES,
    } = {}) {
        const rows = Math.max(0, Math.floor(Number(gameRowCount) || 0))
        const claimable = Math.max(0, Math.floor(Number(claimableCount) || 0))
        const currentPage = Math.max(1, Math.floor(Number(page) || 1))
        const limit = Math.max(1, Math.floor(Number(maxPages) || MAX_PAGES))

        if (rows === 0) return { action: 'stop', reason: 'end-of-bundle' }
        if (currentPage > limit) return { action: 'stop', reason: 'max-pages' }
        if (claimable === 0) {
            return currentPage >= limit
                ? { action: 'stop', reason: 'max-pages' }
                : { action: 'advance', reason: 'no-claimable-games' }
        }
        return {
            action: 'claim',
            reason: 'claimable-games',
            advanceAfter: currentPage < limit,
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    //  LOGGING
    // ═══════════════════════════════════════════════════════════════════

    function log(...args)     { console.log(LOG_PREFIX,   ...args) }
    function warn(...args)    { console.warn(LOG_PREFIX,  ...args) }
    function error(...args)   { console.error(LOG_PREFIX, ...args) }
    function logItem(...args) { console.log(SHORT_PREFIX, ...args) }

    // <update-check>
    // ═══════════════════════════════════════════════════════════════════
    //  UPDATE CHECK
    //  Generated from tools/update-check.template.js — do not edit here.
    //  Change the template, then run: node tools/sync-blocks.mjs
    // ═══════════════════════════════════════════════════════════════════

    const UPDATE_BANNER_ID = 'itch-bundle-autoclaim-update-banner'
    const UPDATE_DISMISS_KEY = 'itch_bundle_autoclaim_update_dismissed_v'
    const UPDATE_CHECKED_AT_KEY = 'itch_bundle_autoclaim_update_checked_at'
    const UPDATE_REMOTE_VERSION_KEY = 'itch_bundle_autoclaim_update_remote_version'
    const UPDATE_FAILED_KEY = 'itch_bundle_autoclaim_update_last_check_failed'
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
        'https://raw.githubusercontent.com/MasonV/js-scripts/main/itch-bundle-autoclaim/itch-bundle-autoclaim.meta.js'
    const DOWNLOAD_URL =
        (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.downloadURL) ||
        'https://raw.githubusercontent.com/MasonV/js-scripts/main/itch-bundle-autoclaim/itch-bundle-autoclaim.user.js'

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

    // <autoclaim-kit>
    // ═══════════════════════════════════════════════════════════════════
    //  AUTOCLAIM KIT — shared helpers and panel UI
    //  Generated from tools/blocks/autoclaim-kit.template.js — do not edit here.
    //  Change the template, then run: node tools/sync-blocks.mjs
    // ═══════════════════════════════════════════════════════════════════
    //
    // Expects UI_PREFIX (e.g. 'lac') in the enclosing scope: every id and class
    // the panel uses is `${UI_PREFIX}-…`, so two autoclaim scripts on one page
    // never collide. Needs @grant GM_addStyle.

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms))
    }

    /**
     * Poll `probe` until it returns something truthy or `timeoutMs` elapses.
     * Resolves with the probe's value, or null on timeout.
     */
    async function waitFor(probe, timeoutMs, intervalMs = 250) {
        const deadline = Date.now() + timeoutMs
        for (;;) {
            const value = probe()
            if (value) return value
            if (Date.now() >= deadline) return null
            await sleep(intervalMs)
        }
    }

    function isVisible(el) {
        return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
    }

    function isEnabled(el) {
        return !el.disabled && el.getAttribute('aria-disabled') !== 'true'
    }

    // Visible buttons/links whose text is exactly `text` (case-insensitive),
    // ignoring our own panel.
    function findVisibleButtonsByText(text) {
        const want = text.toLowerCase()
        return Array.from(
            document.querySelectorAll('button, a, [role="button"], input[type="submit"]'),
        ).filter(
            el =>
                !el.closest(`#${UI_PREFIX}-panel`) &&
                (el.value || el.textContent).trim().toLowerCase() === want &&
                isVisible(el),
        )
    }

    // The single visible, enabled button with this text — or null, so an
    // ambiguous page is never guessed at.
    function findOnlyButton(text) {
        const matches = findVisibleButtonsByText(text).filter(isEnabled)
        return matches.length === 1 ? matches[0] : null
    }

    function normalizeKey(key) {
        return key.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
    }

    // Keys end up in the console and the status line — show only enough to
    // tell two apart.
    function maskKey(key) {
        return key.length > 5 ? `${key.slice(0, 5)}…` : key
    }

    // ── Panel ───────────────────────────────────────────────────────────

    let statusEl = null
    let panelStylesInjected = false

    // Floating panel with a title and a close button. The caller appends its
    // own controls, then the panel to document.body.
    function buildPanelShell(titleText) {
        const panel = document.createElement('div')
        panel.id = `${UI_PREFIX}-panel`

        const header = document.createElement('div')
        header.id = `${UI_PREFIX}-header`

        const title = document.createElement('div')
        title.id = `${UI_PREFIX}-title`
        title.textContent = titleText
        header.appendChild(title)

        const closeBtn = document.createElement('button')
        closeBtn.id = `${UI_PREFIX}-close-btn`
        closeBtn.textContent = '×'
        closeBtn.title = 'Close panel'
        closeBtn.addEventListener('click', () => panel.remove())
        header.appendChild(closeBtn)

        panel.appendChild(header)
        return panel
    }

    // The one status line updateStatus() writes to.
    function createStatusLine(panel, text = '') {
        statusEl = document.createElement('div')
        statusEl.id = `${UI_PREFIX}-status`
        statusEl.textContent = text
        panel.appendChild(statusEl)
        return statusEl
    }

    // tone: undefined (neutral) | 'ok' | 'warn' | 'error'
    function updateStatus(text, tone) {
        if (!statusEl) return
        statusEl.textContent = text
        statusEl.classList.toggle(`${UI_PREFIX}-status--ok`, tone === 'ok')
        statusEl.classList.toggle(`${UI_PREFIX}-status--warn`, tone === 'warn')
        statusEl.classList.toggle(`${UI_PREFIX}-status--error`, tone === 'error')
    }

    function setControlsEnabled(controls, enabled) {
        controls.forEach(btn => {
            if (!btn) return
            btn.disabled = !enabled
            btn.style.opacity = enabled ? '1' : '0.5'
            btn.style.pointerEvents = enabled ? 'auto' : 'none'
        })
    }

    function createDelayInput(labelText, defaultValue, onChange) {
        const row = document.createElement('div')
        row.className = `${UI_PREFIX}-delay-row`

        const label = document.createElement('label')
        label.className = `${UI_PREFIX}-delay-label`
        label.textContent = labelText

        const input = document.createElement('input')
        input.type = 'number'
        input.className = `${UI_PREFIX}-delay-input`
        input.min = '100'
        input.max = '10000'
        input.step = '100'
        input.value = defaultValue
        input.addEventListener('change', () => {
            const val = parseInt(input.value, 10)
            if (!isNaN(val) && val >= 100) onChange(val)
        })

        const unit = document.createElement('span')
        unit.className = `${UI_PREFIX}-delay-unit`
        unit.textContent = 'ms'

        row.appendChild(label)
        row.appendChild(input)
        row.appendChild(unit)
        return row
    }

    function removePanel() {
        document.getElementById(`${UI_PREFIX}-panel`)?.remove()
        statusEl = null
    }

    // Base panel styles. Safe to call on every route — only the first call
    // injects. Script-specific rules go in the script's own GM_addStyle.
    function injectPanelStyles() {
        if (panelStylesInjected) return
        panelStylesInjected = true
        const p = UI_PREFIX
        GM_addStyle(`
            #${p}-panel {
                position: fixed;
                bottom: 20px;
                right: 20px;
                z-index: 10000;
                background: #2b2b2b;
                border: 1px solid #424242;
                border-radius: 8px;
                padding: 12px 16px;
                display: flex;
                flex-direction: column;
                gap: 8px;
                min-width: 200px;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
                font-family: Lato, 'Open Sans', sans-serif;
                font-size: 14px;
                color: #eee;
            }

            #${p}-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
            }

            #${p}-title {
                font-weight: 700;
                font-size: 13px;
                text-transform: uppercase;
                letter-spacing: 0.5px;
                color: #ff9800;
                flex: 1;
                text-align: center;
                padding-left: 20px;
            }

            #${p}-close-btn {
                background: none;
                border: none;
                color: #757575;
                font-size: 18px;
                cursor: pointer;
                padding: 0;
                line-height: 1;
                width: 20px;
                font-family: inherit;
            }

            #${p}-close-btn:hover { color: #eee; }

            /* One-line context under the title, e.g. "Store: GOG" */
            #${p}-store {
                font-size: 12px;
                color: #bdbdbd;
                text-align: center;
                padding: 2px 0;
            }

            .${p}-btn {
                background: #424242;
                color: #eee;
                border: 1px solid #616161;
                border-radius: 4px;
                padding: 8px 12px;
                font-size: 13px;
                font-weight: 400;
                cursor: pointer;
                transition: background 0.15s ease, opacity 0.15s ease;
                font-family: inherit;
            }

            .${p}-btn:hover { background: #616161; }

            .${p}-btn-primary {
                background: #ff9800;
                color: #212121;
                border-color: #ff9800;
                font-weight: 700;
            }

            .${p}-btn-primary:hover { background: #ffb74d; }

            .${p}-btn-danger {
                background: transparent;
                color: #ef5350;
                border-color: #ef5350;
                font-size: 11px;
                padding: 4px 8px;
            }

            .${p}-btn-danger:hover {
                background: #ef5350;
                color: #fff;
            }

            #${p}-delays {
                display: flex;
                flex-direction: column;
                gap: 4px;
                border-top: 1px solid #424242;
                padding-top: 8px;
                margin-top: 2px;
            }

            .${p}-delay-row {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .${p}-delay-label {
                font-size: 11px;
                color: #9e9e9e;
                flex: 1;
                margin: 0;
            }

            .${p}-delay-input {
                width: 60px;
                background: #333;
                color: #eee;
                border: 1px solid #616161;
                border-radius: 3px;
                padding: 2px 4px;
                font-size: 12px;
                font-family: inherit;
                text-align: right;
            }

            .${p}-delay-unit {
                font-size: 11px;
                color: #757575;
            }

            #${p}-status {
                font-size: 12px;
                color: #9e9e9e;
                text-align: center;
                min-height: 16px;
            }

            #${p}-status.${p}-status--ok { color: #81c784; }
            #${p}-status.${p}-status--warn { color: #ffb74d; }
            #${p}-status.${p}-status--error { color: #ef5350; font-weight: 700; }
        `)
    }
    // </autoclaim-kit>

    // ═══════════════════════════════════════════════════════════════════
    //  STATE
    // ═══════════════════════════════════════════════════════════════════

    // In-memory flag so within-page code knows if a multi-page run is active
    let isMultiPageRun = false
    let runAborted = false

    function loadState() {
        try {
            const raw = sessionStorage.getItem(STORAGE_KEY)
            return raw ? JSON.parse(raw) : null
        } catch (e) {
            warn('Failed to read sessionStorage:', e)
            return null
        }
    }

    function loadClaimTimestamps(now = Date.now()) {
        return pruneClaimTimestamps(loadState()?.claimTimestamps, now)
    }

    function saveState(state) {
        try {
            sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state))
        } catch (e) {
            warn('Failed to write sessionStorage:', e)
        }
    }

    function clearState() {
        try {
            const next = buildClearedState(loadState())
            if (next.claimTimestamps.length > 0) {
                sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next))
            } else {
                sessionStorage.removeItem(STORAGE_KEY)
            }
        } catch (e) {
            warn('Failed to clear sessionStorage:', e)
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    //  PAGE HELPERS
    // ═══════════════════════════════════════════════════════════════════

    function getCurrentPage() {
        const params = new URLSearchParams(window.location.search)
        const p = parseInt(params.get('page'), 10)
        return isNaN(p) || p < 1 ? 1 : p
    }

    function getPageUrl(page) {
        const url = new URL(window.location.href)
        if (page <= 1) {
            url.searchParams.delete('page')
        } else {
            url.searchParams.set('page', String(page))
        }
        return url.toString()
    }

    function getNextPageUrl() {
        return getPageUrl(getCurrentPage() + 1)
    }

    function getGameRows() {
        return Array.from(document.querySelectorAll(GAME_ROW_CONTAINER_SELECTOR))
    }

    function getClaimableForms() {
        return Array.from(document.querySelectorAll(GAME_ROW_SELECTOR))
    }

    function getGameName(form) {
        const row = form.closest('.game_row') || form.parentElement
        if (!row) return 'Unknown game'
        const heading = row.querySelector('h2, h3, [class*="game_title"], [class*="title"], strong')
        if (heading) return heading.textContent.trim()
        const img = row.querySelector('img[alt]')
        if (img) return img.alt.trim()
        return 'Unknown game'
    }

    // ═══════════════════════════════════════════════════════════════════
    //  CLAIMING
    // ═══════════════════════════════════════════════════════════════════

    async function claimForm(form) {
        const body = Array.from(form.querySelectorAll('[name]'))
            .map(el => encodeURIComponent(el.name) + '=' + encodeURIComponent(el.value))
            .join('&')

        const response = await fetch(window.location.href, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body,
            credentials: 'same-origin',
        })
        // Without redirect:'manual', fetch follows itch.io's POST-redirect-GET so
        // HTTP 429, Retry-After headers, 5xx errors, and /login redirects are visible.
        return classifyClaimResponse(response)
    }

    async function claimAllOnPage(state, onProgress) {
        const forms = getClaimableForms()
        let claimedThisPage = 0
        let lastErrorReason = null

        state.consecutiveFailures = Math.max(0, Math.floor(Number(state.consecutiveFailures) || 0))
        state.claimTimestamps = pruneClaimTimestamps(state.claimTimestamps, Date.now())

        for (let i = 0; i < forms.length; i++) {
            if (runAborted) {
                return { claimedThisPage, halted: false, aborted: true, errorReason: null }
            }

            const form = forms[i]
            const gameName = getGameName(form)

            const rateWaitMs = computeRateCapWaitMs(state.claimTimestamps, Date.now())
            if (rateWaitMs > 0) {
                const waitSec = Math.ceil(rateWaitMs / 1000)
                log(`Rate cap (${MAX_CLAIMS_PER_MINUTE}/min) reached — waiting ${waitSec}s`)
                updateStatus(`Rate cap (${MAX_CLAIMS_PER_MINUTE}/min) — waiting ${waitSec}s...`)
                await sleep(rateWaitMs)
                if (runAborted) {
                    return { claimedThisPage, halted: false, aborted: true, errorReason: null }
                }
                state.claimTimestamps = pruneClaimTimestamps(state.claimTimestamps, Date.now())
            }

            logItem(`Claiming ${i + 1}/${forms.length}: ${gameName}`)
            onProgress(i + 1, forms.length, gameName, state.totalClaimed + claimedThisPage)

            const now = Date.now()
            state.claimTimestamps = pruneClaimTimestamps(state.claimTimestamps, now)
            state.claimTimestamps.push(now)
            if (!runAborted) saveState(state)

            let retryAfterMs = 0
            let outcome = null
            try {
                const result = await claimForm(form)
                retryAfterMs = result.retryAfterMs || 0
                outcome = recordClaimOutcome(state.consecutiveFailures, result.ok)
                state.consecutiveFailures = outcome.consecutiveFailures
                if (result.ok) {
                    form.dataset.icaClaimed = '1'
                    claimedThisPage++
                    lastErrorReason = null
                } else {
                    lastErrorReason = result.reason || 'Claim failed'
                    warn(
                        `Claim failed for "${gameName}" (${state.consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}): ${lastErrorReason}`,
                    )
                }
            } catch (e) {
                outcome = recordClaimOutcome(state.consecutiveFailures, false)
                state.consecutiveFailures = outcome.consecutiveFailures
                lastErrorReason = (e && e.message) ? `Network error (${e.message})` : 'Network error'
                warn(
                    `Fetch error claiming "${gameName}" (${state.consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}):`,
                    e,
                )
            }
            if (runAborted) {
                return { claimedThisPage, halted: false, aborted: true, errorReason: null }
            }
            saveState(state)

            if (outcome.halted) {
                error(
                    `Halting after ${state.consecutiveFailures} consecutive failures. Last error: ${lastErrorReason}`,
                )
                return { claimedThisPage, halted: true, aborted: false, errorReason: lastErrorReason }
            }

            if (shouldWaitAfterAttempt(i, forms.length, state.consecutiveFailures)) {
                const delayMs = computeBackoffDelayMs(
                    CLAIM_DELAY_MS,
                    state.consecutiveFailures,
                    retryAfterMs,
                    MAX_BACKOFF_MS,
                )
                if (state.consecutiveFailures > 0) {
                    const waitSec = (delayMs / 1000).toFixed(1).replace(/\.0$/, '')
                    updateStatus(
                        `Retry backoff (${state.consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}): waiting ${waitSec}s (${lastErrorReason})`,
                    )
                }
                if (delayMs > 0 && shouldWaitAfterAttempt(i, forms.length, state.consecutiveFailures)) {
                    await sleep(delayMs)
                    if (runAborted) {
                        return { claimedThisPage, halted: false, aborted: true, errorReason: null }
                    }
                }
            }
        }

        return { claimedThisPage, halted: false, aborted: false, errorReason: null }
    }

    // ═══════════════════════════════════════════════════════════════════
    //  UI
    // ═══════════════════════════════════════════════════════════════════

    let panelEl            = null
    let counterEl          = null
    let claimAllBtn        = null
    let claimPageBtn       = null
    let itchStylesInjected = false

    function updateCounter(n) {
        if (counterEl) counterEl.textContent = `${n} claimed total`
    }

    function setButtonsEnabled(enabled) {
        setControlsEnabled([claimAllBtn, claimPageBtn], enabled)
    }

    function makeProgressCallback() {
        return function onProgress(current, total, gameName, totalSoFar) {
            updateStatus(`Claiming ${current}/${total}: ${gameName}`)
            updateCounter(totalSoFar)
        }
    }

    function finishRun(state, statusText, tone) {
        clearState()
        isMultiPageRun = false
        updateStatus(statusText, tone)
        updateCounter(state.totalClaimed)
        setButtonsEnabled(true)
    }

    async function runCurrentPage(state) {
        state.pagesVisited++
        const page = getCurrentPage()
        const rows = getGameRows()
        const forms = getClaimableForms()
        const decision = decidePageAction({
            gameRowCount: rows.length,
            claimableCount: forms.length,
            page,
        })

        if (decision.action === 'stop') {
            if (decision.reason === 'max-pages') {
                warn(`Stopping at page ${page}: reached max-page guard (${MAX_PAGES}).`)
                log(`Stopped. Total: ${state.totalClaimed} claimed across ${state.pagesVisited} page(s)`)
                finishRun(state, `Stopped at page ${page} (max-page guard)`, 'error')
            } else {
                const pages = Math.max(0, state.pagesVisited - 1)
                log(`Finished. Total: ${state.totalClaimed} claimed across ${pages} page(s)`)
                finishRun(state, 'All done!')
            }
            return
        }

        if (decision.action === 'advance') {
            log(`Page ${page}: ${rows.length} game row(s), none claimable — moving to next page`)
            saveState(state)
            updateStatus(`Page ${page} has no unclaimed games — moving to next page...`)
            await sleep(NAV_DELAY_MS)
            if (runAborted) {
                clearState()
                isMultiPageRun = false
                return
            }
            window.location.replace(getNextPageUrl())
            return
        }

        log(`Page ${page}: ${forms.length} claimable game(s)`)
        saveState(state)

        const { claimedThisPage, halted, aborted, errorReason } = await claimAllOnPage(
            state,
            makeProgressCallback(),
        )
        state.totalClaimed += claimedThisPage

        if (aborted || runAborted) {
            clearState()
            isMultiPageRun = false
            return
        }

        if (halted) {
            clearState()
            isMultiPageRun = false
            updateStatus(
                `Halted after ${MAX_CONSECUTIVE_FAILURES} failures: ${errorReason}`,
                'error',
            )
            updateCounter(state.totalClaimed)
            setButtonsEnabled(true)
            return
        }

        saveState(state)
        log(`Page ${page}: claimed ${claimedThisPage}, total so far ${state.totalClaimed}`)

        if (!decision.advanceAfter) {
            warn(`Stopping at page ${page}: reached max-page guard (${MAX_PAGES}).`)
            log(`Stopped. Total: ${state.totalClaimed} claimed across ${state.pagesVisited} page(s)`)
            finishRun(state, `Stopped at page ${page} (max-page guard)`, 'error')
            return
        }

        updateStatus(`Page ${page} done — moving to next page...`)
        await sleep(NAV_DELAY_MS)
        if (runAborted) {
            clearState()
            isMultiPageRun = false
            return
        }
        window.location.replace(getNextPageUrl())
    }

    async function runClaimAllPages() {
        runAborted = false
        isMultiPageRun = true
        const state = {
            active: true,
            totalClaimed: 0,
            pagesVisited: 0,
            consecutiveFailures: 0,
            claimTimestamps: loadClaimTimestamps(),
        }
        saveState(state)
        setButtonsEnabled(false)
        const page = getCurrentPage()
        if (page > 1) {
            log(`Starting Claim All Pages from page 1 (currently on page ${page})`)
            updateStatus('Starting from page 1...')
            window.location.replace(getPageUrl(1))
            return
        }
        await runCurrentPage(state)
    }

    async function runClaimThisPage() {
        runAborted = false
        setButtonsEnabled(false)
        updateStatus('Claiming...')
        const state = {
            active: false,
            totalClaimed: 0,
            pagesVisited: 0,
            consecutiveFailures: 0,
            claimTimestamps: loadClaimTimestamps(),
        }
        const { claimedThisPage, halted, aborted, errorReason } = await claimAllOnPage(
            state,
            makeProgressCallback(),
        )
        if (aborted || runAborted) return
        setButtonsEnabled(true)
        updateCounter(claimedThisPage)
        if (halted) {
            updateStatus(
                `Halted after ${MAX_CONSECUTIVE_FAILURES} failures: ${errorReason}`,
                'error',
            )
        } else if (claimedThisPage > 0) {
            updateStatus(`Done — claimed ${claimedThisPage} game(s) on this page`)
        } else {
            updateStatus('Nothing to claim on this page')
        }
    }

    function createPanel() {
        panelEl = buildPanelShell('Itch Autoclaim')
        const closeBtn = panelEl.querySelector('#ica-close-btn')
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                runAborted = true
                isMultiPageRun = false
                clearState()
            })
        }

        claimAllBtn = document.createElement('button')
        claimAllBtn.id = 'ica-claim-all-btn'
        claimAllBtn.className = 'ica-btn ica-btn-primary'
        claimAllBtn.textContent = 'Claim All Pages'
        claimAllBtn.addEventListener('click', runClaimAllPages)
        panelEl.appendChild(claimAllBtn)

        claimPageBtn = document.createElement('button')
        claimPageBtn.id = 'ica-claim-page-btn'
        claimPageBtn.className = 'ica-btn'
        claimPageBtn.textContent = 'Claim This Page'
        claimPageBtn.addEventListener('click', runClaimThisPage)
        panelEl.appendChild(claimPageBtn)

        createStatusLine(panelEl, 'Ready')

        counterEl = document.createElement('div')
        counterEl.id = 'ica-counter'
        counterEl.textContent = '0 claimed total'
        panelEl.appendChild(counterEl)

        document.body.appendChild(panelEl)
    }

    function injectStyles() {
        injectPanelStyles()
        if (itchStylesInjected) return
        itchStylesInjected = true
        GM_addStyle(`
            #ica-panel {
                min-width: 210px;
                font-family: 'Itch Sans', 'Helvetica Neue', Helvetica, sans-serif;
            }

            #ica-title {
                color: #FA5C5C;
            }

            .ica-btn-primary {
                background: #FA5C5C;
                color: #fff;
                border-color: #FA5C5C;
            }

            .ica-btn-primary:hover {
                background: #e04848;
                border-color: #e04848;
            }

            #ica-status.ica-status--error {
                color: #FA5C5C;
                font-weight: 600;
            }

            #ica-counter {
                font-size: 11px;
                color: #757575;
                text-align: center;
                min-height: 14px;
            }
        `)
    }

    // ═══════════════════════════════════════════════════════════════════
    //  INIT
    // ═══════════════════════════════════════════════════════════════════

    function init() {
        log(`v${SCRIPT_VERSION} loaded`)
        checkForUpdate()
        injectStyles()
        createPanel()

        const state = loadState()
        if (state && state.active) {
            // Resumed after window.location.replace() navigation — auto-continue
            isMultiPageRun = true
            log(`Resuming multi-page run on page ${getCurrentPage()} (${state.totalClaimed} claimed so far)`)
            updateCounter(state.totalClaimed)
            updateStatus(`Resumed on page ${getCurrentPage()}...`)
            setButtonsEnabled(false)
            runCurrentPage(state)
        } else {
            const count = getClaimableForms().length
            log(`Ready — found ${count} claimable game(s) on page ${getCurrentPage()}`)
            updateStatus(count > 0 ? `Found ${count} game(s) — ready to claim` : 'No unclaimed games on this page')
        }
    }

    init()
})()
