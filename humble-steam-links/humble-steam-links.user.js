// ==UserScript==
// @name         Humble Steam Links
// @namespace    humble-steam-links
// @version      0.1.0
// @description  Adds a "Redeem on Steam" link beside each Humble Bundle Steam key that opens Steam's redeem page with the key already filled in
// @match        https://www.humblebundle.com/downloads*
// @match        https://www.humblebundle.com/home/keys*
// @homepageURL  https://github.com/MasonV/js-scripts
// @supportURL   https://github.com/MasonV/js-scripts/issues
// @updateURL    https://raw.githubusercontent.com/MasonV/js-scripts/main/humble-steam-links/humble-steam-links.meta.js
// @downloadURL  https://raw.githubusercontent.com/MasonV/js-scripts/main/humble-steam-links/humble-steam-links.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM_openInTab
// @connect      raw.githubusercontent.com
// @run-at       document-idle
// ==/UserScript==

;(function () {
    'use strict'

    const SCRIPT_VERSION =
        typeof GM_info !== 'undefined' && GM_info.script?.version
            ? GM_info.script.version
            : '__DEV__'
    const LOG_PREFIX = '[Humble Steam Links]'
    const SHORT_PREFIX = '[HSL]'
    const UI_PREFIX = 'hsl'

    // How long "Reveal + open Steam" waits for Humble to show the key.
    // Humble may ask for confirmation first, so leave time to click it.
    const REVEAL_TIMEOUT_MS = 30000

    // ═══════════════════════════════════════════════════════════════════
    //  LOGGING
    // ═══════════════════════════════════════════════════════════════════

    function log(...args) { console.log(LOG_PREFIX, ...args) }
    function warn(...args) { console.warn(LOG_PREFIX, ...args) }
    function logItem(...args) { console.log(SHORT_PREFIX, ...args) }

    // <update-check>
    // ═══════════════════════════════════════════════════════════════════
    //  UPDATE CHECK
    //  Generated from tools/update-check.template.js — do not edit here.
    //  Change the template, then run: node tools/sync-blocks.mjs
    // ═══════════════════════════════════════════════════════════════════

    const UPDATE_BANNER_ID = 'humble-steam-links-update-banner'
    const UPDATE_DISMISS_KEY = 'humble_steam_links_update_dismissed_v'
    const UPDATE_CHECKED_AT_KEY = 'humble_steam_links_update_checked_at'
    const UPDATE_REMOTE_VERSION_KEY = 'humble_steam_links_update_remote_version'
    const UPDATE_COOLDOWN_MS = 6 * 60 * 60 * 1000

    // Tampermonkey exposes the script's own metadata block, so these URLs
    // don't have to be hand-maintained in two places. Greasemonkey 4 does
    // not expose them, hence the literal fallbacks.
    const META_URL =
        (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.updateURL) ||
        'https://raw.githubusercontent.com/MasonV/js-scripts/main/humble-steam-links/humble-steam-links.meta.js'
    const DOWNLOAD_URL =
        (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.downloadURL) ||
        'https://raw.githubusercontent.com/MasonV/js-scripts/main/humble-steam-links/humble-steam-links.user.js'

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
            return { checkedAt, remote }
        } catch {
            return { checkedAt: 0, remote: '' }
        }
    }

    function setCachedUpdateState(checkedAt, remote) {
        try {
            localStorage.setItem(UPDATE_CHECKED_AT_KEY, String(checkedAt))
            if (remote) localStorage.setItem(UPDATE_REMOTE_VERSION_KEY, String(remote))
            else localStorage.removeItem(UPDATE_REMOTE_VERSION_KEY)
        } catch {
            /* storage unavailable — fall back to uncached checks */
        }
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
        if (cached.checkedAt > 0 && now - cached.checkedAt < UPDATE_COOLDOWN_MS) {
            if (cached.remote && isNewerVersion(cached.remote, SCRIPT_VERSION)) {
                showUpdateBanner(cached.remote)
            }
            return
        }
        try {
            GM_xmlhttpRequest({
                method: 'GET',
                url: META_URL + '?_=' + now,
                onload(resp) {
                    if (resp.status !== 200) return
                    const match = resp.responseText.match(/@version\s+(\S+)/)
                    if (!match) return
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
                    console.warn(`${LOG_PREFIX} Update check failed (network error)`)
                },
            })
        } catch (e) {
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

    // <steam-redeem>
    // ═══════════════════════════════════════════════════════════════════
    //  STEAM REDEEM
    //  Generated from tools/blocks/steam-redeem.template.js — do not edit here.
    //  Change the template, then run: node tools/sync-blocks.mjs
    // ═══════════════════════════════════════════════════════════════════
    //
    // Steam has no web redeem page a script can drive, so a key is handed to
    // the Steam client through a steam://registerkey/ URL.

    // Groups of five letters/digits separated by dashes: XXXXX-XXXXX-XXXXX,
    // optionally followed by two more groups for 5-group retail keys. The
    // boundary checks must exclude dashes: \b matches at a hyphen, which used
    // to truncate AAAAA-BBBBB-CCCCC-DDDDD-EEEEE to its first three groups. They
    // cover the same characters \b treats as word characters (letters, digits,
    // underscore) so a key glued to surrounding text is still rejected.
    const STEAM_KEY_RE = /(?<![A-Za-z0-9_-])[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}(?:-[A-Z0-9]{5}-[A-Z0-9]{5})?(?![A-Za-z0-9_-])/

    function steamRedeemUrl(key) {
        return `steam://registerkey/${key}`
    }

    /**
     * Steam keys shown on the page, each with the element it was found in.
     * Keys are often in readonly inputs, else in short text elements.
     */
    function findSteamKeys() {
        const keys = []

        document.querySelectorAll('input[type="text"], input:not([type])').forEach(input => {
            const match = input.value.match(STEAM_KEY_RE)
            if (match) keys.push({ key: match[0], element: input })
        })

        document.querySelectorAll('div, span, p').forEach(el => {
            // Only leaf-ish elements, so a key isn't reported once per ancestor.
            if (el.children.length > 3) return
            const text = el.textContent.trim()
            const match = text.match(STEAM_KEY_RE)
            // A 5-group key is 29 chars; allow a short label or whitespace around it.
            if (match && text.length <= 40 && !keys.some(k => k.key === match[0])) {
                keys.push({ key: match[0], element: el })
            }
        })

        return keys
    }
    // </steam-redeem>

    // ═══════════════════════════════════════════════════════════════════
    //  PURE LOGIC
    // ═══════════════════════════════════════════════════════════════════
    //
    // No DOM access here: logic.test.js slices this section out and runs it.
    // Expects STEAM_KEY_RE from the steam-redeem block.

    const STEAM_WEB_REDEEM_BASE = 'https://store.steampowered.com/account/registerkey'

    /** The first Steam key in `text`, upper-cased, or null. */
    function extractSteamKey(text) {
        if (typeof text !== 'string') return null
        const match = text.toUpperCase().match(STEAM_KEY_RE)
        return match ? match[0] : null
    }

    /**
     * Steam's web redeem page with the key filled in. The steam-redeem block's
     * steamRedeemUrl() hands keys to the desktop client instead (steam://),
     * which does nothing when the client isn't installed or running.
     * Returns null for anything that isn't a Steam key, so a stray string
     * never becomes a link.
     */
    function steamWebRedeemUrl(key) {
        if (typeof key !== 'string') return null
        const trimmed = key.trim()
        const clean = extractSteamKey(trimmed)
        // The whole string must be the key: no label or junk around it.
        if (!clean || clean.length !== trimmed.length) return null
        return `${STEAM_WEB_REDEEM_BASE}?key=${encodeURIComponent(clean)}`
    }

    /**
     * What a Humble key field is showing:
     *   'revealed' — a Steam key is visible
     *   'hidden'   — not revealed yet (Humble shows a reveal prompt)
     *   'other'    — anything else (a non-Steam key, "Redeemed", gift links…)
     */
    function classifyKeyfield({ text = '', classes = '' } = {}) {
        if (extractSteamKey(text)) return 'revealed'
        const cls = ` ${classes.toLowerCase()} `
        // GUESS: Humble marks revealed fields `redeemed` and unrevealed ones
        // `enabled`, and labels the button "Reveal your … key".
        if (cls.includes(' redeemed ')) return 'other'
        if (/\breveal\b/i.test(text) || cls.includes(' enabled ')) return 'hidden'
        return 'other'
    }

    /**
     * Whether a key row is for Steam, from its visible text and the class
     * names inside it (Humble uses platform icons like `hb-steam`).
     */
    function isSteamRow({ text = '', classes = '' } = {}) {
        return /\bsteam\b/i.test(text) || /(?:^|[\s_-])steam(?:$|[\s_-])/i.test(classes)
    }

    // ═══════════════════════════════════════════════════════════════════
    //  DOM HELPERS
    // ═══════════════════════════════════════════════════════════════════
    //
    // GUESS: these selectors come from Humble's markup as other public
    // scripts describe it; they have not been checked against a live page.
    // Order pages (/downloads?key=…) list `.key-redeemer` blocks; the Keys
    // tab (/home/keys) is a table with one `tr` per key. Both use the same
    // `.keyfield` widget, which shows "Reveal" and then the key.

    const KEYFIELD_SELECTOR = '.keyfield'
    const ROW_SELECTOR = '.key-redeemer, tr, [class*="key-container"]'
    const NAME_SELECTOR = 'h4, .game-name, .heading-text, [class*="title"]'
    const DONE_ATTR = `data-${UI_PREFIX}-state`

    function keyfieldText(field) {
        // The key may sit in text, a title tooltip, or a readonly input.
        const input = field.querySelector('input')
        return [field.textContent, field.getAttribute('title'), input?.value]
            .filter(Boolean)
            .join(' ')
    }

    function rowFor(field) {
        return field.closest(ROW_SELECTOR) || field.parentElement
    }

    function rowInfo(row) {
        const classes = [row, ...row.querySelectorAll('[class]')]
            .map(el => (typeof el.className === 'string' ? el.className : ''))
            .join(' ')
        return { text: row.textContent || '', classes }
    }

    function gameName(row) {
        const el = row.querySelector(NAME_SELECTOR)
        return el?.textContent.trim().split('\n')[0].trim() || 'this game'
    }

    function findOurControl(field) {
        const next = field.nextElementSibling
        return next?.classList.contains(`${UI_PREFIX}-control`) ? next : null
    }

    // ═══════════════════════════════════════════════════════════════════
    //  CONTROLS
    // ═══════════════════════════════════════════════════════════════════

    function makeRedeemLink(key, name) {
        const link = document.createElement('a')
        link.className = `${UI_PREFIX}-control ${UI_PREFIX}-redeem`
        link.href = steamWebRedeemUrl(key)
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.textContent = '🎮 Redeem on Steam'
        link.title = `Open Steam's redeem page with ${name}'s key filled in`
        link.addEventListener('click', () => logItem(`Opening Steam redeem for ${name} (${maskKey(key)})`))
        return link
    }

    function makeRevealButton(field, name) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `${UI_PREFIX}-control ${UI_PREFIX}-reveal`
        btn.textContent = '🔓 Reveal + open Steam'
        btn.title = `Reveal ${name}'s key on Humble, then open Steam's redeem page with it filled in`
        btn.addEventListener('click', () => revealAndOpen(field, btn, name))
        return btn
    }

    async function revealAndOpen(field, btn, name) {
        btn.disabled = true
        btn.textContent = '⏳ Revealing…'
        log(`Revealing key for ${name}`)

        // Humble's own reveal control — the field itself, or a button in it.
        const target = field.querySelector('button, a, [role="button"]') || field
        target.click()

        const key = await waitFor(() => extractSteamKey(keyfieldText(field)), REVEAL_TIMEOUT_MS)
        if (!key) {
            warn(`No Steam key appeared for ${name} within ${REVEAL_TIMEOUT_MS / 1000}s`)
            btn.disabled = false
            btn.textContent = '⚠ Not revealed — try again'
            return
        }

        // One tab for this one click. GM_openInTab, because the browser's
        // popup blocker would stop window.open after the async wait.
        logItem(`Revealed ${name} (${maskKey(key)}) — opening Steam`)
        GM_openInTab(steamWebRedeemUrl(key), { active: true, insert: true, setParent: true })
        btn.replaceWith(makeRedeemLink(key, name))
    }

    function decorateKeyfield(field) {
        const text = keyfieldText(field)
        const state = classifyKeyfield({ text, classes: field.className || '' })
        const row = rowFor(field)
        const existing = findOurControl(field)

        // Re-render only when the field's state changed (e.g. it was revealed
        // by Humble's own button, or React re-used the element).
        const stamp = state === 'revealed' ? `revealed:${extractSteamKey(text)}` : state
        const wantsControl =
            state === 'revealed' || (state === 'hidden' && isSteamRow(rowInfo(row)))
        if (field.getAttribute(DONE_ATTR) === stamp && (existing || !wantsControl)) return
        field.setAttribute(DONE_ATTR, stamp)
        existing?.remove()
        if (!wantsControl) return

        const name = gameName(row)
        if (state === 'revealed') {
            field.after(makeRedeemLink(extractSteamKey(text), name))
        } else {
            // Only offer to reveal keys we can tell are Steam keys: revealing
            // can't be undone, and Humble may stop the key being giftable.
            field.after(makeRevealButton(field, name))
        }
    }

    function scan() {
        const fields = document.querySelectorAll(KEYFIELD_SELECTOR)
        fields.forEach(field => {
            if (field.closest(`.${UI_PREFIX}-control`)) return
            decorateKeyfield(field)
        })
    }

    function injectStyles() {
        GM_addStyle(`
            .${UI_PREFIX}-control {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                margin: 6px 0 0 0;
                padding: 6px 12px;
                border-radius: 4px;
                font: 600 13px/1.2 system-ui, sans-serif;
                text-decoration: none !important;
                cursor: pointer;
                border: none;
                transition: filter 0.15s, transform 0.1s;
            }
            .${UI_PREFIX}-control:hover { filter: brightness(1.15); }
            .${UI_PREFIX}-control:active { transform: translateY(1px); }
            .${UI_PREFIX}-redeem {
                background: linear-gradient(90deg, #1a9fff, #2a6ad8);
                color: #fff !important;
                box-shadow: 0 0 8px rgba(26, 159, 255, 0.45);
            }
            .${UI_PREFIX}-reveal {
                background: #3c4450;
                color: #e6e6e6;
            }
            .${UI_PREFIX}-reveal:disabled { opacity: 0.7; cursor: progress; }
        `)
    }

    // ═══════════════════════════════════════════════════════════════════
    //  INITIALIZATION
    // ═══════════════════════════════════════════════════════════════════

    let scanQueued = false

    function queueScan() {
        if (scanQueued) return
        scanQueued = true
        setTimeout(() => {
            scanQueued = false
            scan()
        }, 200)
    }

    function init() {
        log(`v${SCRIPT_VERSION} loaded`)
        checkForUpdate()
        injectStyles()
        scan()
        // Humble renders keys with React, and revealing swaps the field's
        // content, so watch the page instead of scanning once.
        new MutationObserver(queueScan).observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['class', 'title', 'value'],
        })
    }

    init()
})()
