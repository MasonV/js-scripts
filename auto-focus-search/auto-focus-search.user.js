// ==UserScript==
// @name         Auto Focus Search
// @namespace    auto-focus-search
// @version      1.1.8
// @description  Automatically detects and focuses search input fields on any webpage
// @match        *://*/*
// @noframes
// @homepageURL  https://github.com/MasonV/js-scripts
// @supportURL   https://github.com/MasonV/js-scripts/issues
// @updateURL    https://raw.githubusercontent.com/MasonV/js-scripts/main/auto-focus-search/auto-focus-search.meta.js
// @downloadURL  https://raw.githubusercontent.com/MasonV/js-scripts/main/auto-focus-search/auto-focus-search.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        unsafeWindow
// @connect      raw.githubusercontent.com
// @run-at       document-idle
// ==/UserScript==

;(function () {
    'use strict'

    // ═══════════════════════════════════════════════════════════════════
    //  CONSTANTS
    // ═══════════════════════════════════════════════════════════════════

    const LOG_PREFIX = '[Auto Focus Search]'
    const SHORT_PREFIX = '[AFS]'
    const SCRIPT_VERSION =
        typeof GM_info !== 'undefined' && GM_info.script?.version
            ? GM_info.script.version
            : '__DEV__'
    const INDICATOR_ID = 'afs-indicator'
    const POPOVER_ID = 'afs-popover'
    const STORAGE_KEY = 'auto_focus_search_disabled_v1'

    const FOCUS_DELAY_MS = 150
    const OBSERVER_DEBOUNCE_MS = 200
    const OBSERVER_TIMEOUT_MS = 30000
    const INDICATOR_FADE_MS = 3000

    // Priority-ordered CSS selectors for search field detection
    const SEARCH_SELECTORS = [
        // Tier 1: Semantic role-based (highest confidence)
        '[role="search"] input:not([type="hidden"])',
        '[role="search"] textarea',

        // Tier 2: Explicit type
        'input[type="search"]',

        // Tier 3: Common name attributes
        'input[name="q"]',
        'input[name="query"]',
        'input[name="search"]',
        'input[name="search_query"]',
        'input[name="s"]',

        // Tier 4: Accessible labels (case-insensitive)
        'input[placeholder*="search" i]',
        'input[aria-label*="search" i]',
        'textarea[placeholder*="search" i]',
        'textarea[aria-label*="search" i]',

        // Tier 5: Common IDs and classes (constrained to input/textarea)
        'input#search-input, textarea#search-input',
        'input#searchbox, textarea#searchbox',
        'input#search, textarea#search',
        'input#q, textarea#q',
        'input.search-input, textarea.search-input',
        'input.search-box, textarea.search-box',
        'input.search-field, textarea.search-field',
        'input.search',
    ]

    // ═══════════════════════════════════════════════════════════════════
    //  LOGGING
    // ═══════════════════════════════════════════════════════════════════

    function log(msg, ...args) {
        console.log(`${LOG_PREFIX} ${msg}`, ...args)
    }

    function warn(msg, ...args) {
        console.warn(`${LOG_PREFIX} ${msg}`, ...args)
    }

    function logVerbose(msg, ...args) {
        console.log(`${SHORT_PREFIX} ${msg}`, ...args)
    }

    // ═══════════════════════════════════════════════════════════════════
    //  EXCLUSION LIST
    // ═══════════════════════════════════════════════════════════════════

    function isExcluded() {
        try {
            return localStorage.getItem(STORAGE_KEY) === '1'
        } catch {
            return false
        }
    }

    function toggleExclusion() {
        const excluded = isExcluded()
        try {
            if (excluded) localStorage.removeItem(STORAGE_KEY)
            else localStorage.setItem(STORAGE_KEY, '1')
        } catch {
            /* ignore */
        }
        return !excluded
    }

    // ═══════════════════════════════════════════════════════════════════
    //  SEARCH FIELD DETECTION
    // ═══════════════════════════════════════════════════════════════════

    function isVisible(el) {
        if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false
        if (getComputedStyle(el).visibility === 'hidden') return false
        const rect = el.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
    }

    function findSearchInput() {
        return findAllSearchInputs()[0] || null
    }

    function findAllSearchInputs() {
        const seen = new Set()
        const results = []
        for (const selector of SEARCH_SELECTORS) {
            try {
                const els = document.querySelectorAll(selector)
                for (const el of els) {
                    if (!seen.has(el) && isVisible(el) && isFocusable(el)) {
                        seen.add(el)
                        results.push(el)
                    }
                }
            } catch {
                // skip
            }
        }
        return results.sort((a, b) => scoreCandidate(b) - scoreCandidate(a))
    }

    function isSearchInput(el) {
        for (const selector of SEARCH_SELECTORS) {
            try {
                if (el.matches(selector)) return true
            } catch {
                // skip
            }
        }
        return false
    }

    // ═══════════════════════════════════════════════════════════════════
    //  SAFETY CHECKS
    // ═══════════════════════════════════════════════════════════════════

    let _userInteracted = false

    function setupInteractionTracking() {
        const onUserInteract = (e) => {
            if (e.type === 'keydown' && e.altKey && e.shiftKey) return
            const target = e.target
            if (target instanceof Element && target.closest(`#${INDICATOR_ID}, #${POPOVER_ID}`)) return
            if (!_userInteracted) {
                _userInteracted = true
                stopObserver()
            }
        }
        window.addEventListener('pointerdown', onUserInteract, true)
        window.addEventListener('keydown', onUserInteract, true)
    }

    function shouldFocus() {
        if (isExcluded() || _userInteracted) return false

        const active = document.activeElement
        if (!active || active === document.body || active === document.documentElement) return true

        const tag = active.tagName
        const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || active.isContentEditable

        if (!isInput) return true

        // A search input is already focused — no action needed
        if (isSearchInput(active)) return false

        // Some other input is focused — don't steal
        return false
    }

    // ═══════════════════════════════════════════════════════════════════
    //  FOCUS LOGIC
    // ═══════════════════════════════════════════════════════════════════

    let cycleIndex = -1
    let _highlightedEl = null
    let _onBlur = null

    function highlightElement(el) {
        if (_highlightedEl) {
            _highlightedEl.classList.remove('afs-focused')
            _highlightedEl.removeEventListener('blur', _onBlur)
        }

        el.classList.add('afs-focused')
        _highlightedEl = el

        _onBlur = () => {
            el.classList.remove('afs-focused')
            _highlightedEl = null
        }
        el.addEventListener('blur', _onBlur, { once: true })
    }

    function attemptFocus({ force = false } = {}) {
        if (!force && !shouldFocus()) {
            logVerbose('Skipped focus (safety check)')
            return false
        }

        const el = findSearchInput()
        if (!el) {
            logVerbose('No search input found')
            return false
        }

        el.focus({ preventScroll: true })
        stopObserver()
        highlightElement(el)
        cycleIndex = 0
        const label = describeElement(el)
        logVerbose(`Focused: ${label}`)
        showIndicator(label)
        return true
    }

    function cycleFocus() {
        const all = findAllSearchInputs()
        if (all.length === 0) {
            logVerbose('No search inputs to cycle')
            return
        }

        cycleIndex = (cycleIndex + 1) % all.length
        const el = all[cycleIndex]
        el.focus({ preventScroll: true })
        highlightElement(el)
        const label = describeElement(el)
        logVerbose(`Cycled to (${cycleIndex + 1}/${all.length}): ${label}`)
        showIndicator(label)
    }

    // ═══════════════════════════════════════════════════════════════════
    //  PURE LOGIC
    // ═══════════════════════════════════════════════════════════════════

    const NON_TEXT_INPUT_TYPES = new Set([
        'hidden',
        'submit',
        'button',
        'checkbox',
        'radio',
        'image',
        'reset',
        'file',
        'range',
        'color',
    ])

    function readElementAttr(el, attr, prop) {
        if (typeof el.getAttribute === 'function') {
            const v = el.getAttribute(attr)
            if (v != null) return String(v)
        }
        return el[prop] != null ? String(el[prop]) : ''
    }

    function isTextInputElement(el) {
        if (!el) return false
        const tag = String(el.tagName || '').toLowerCase()
        if (tag === 'textarea') return true
        if (tag !== 'input') return false
        const type = readElementAttr(el, 'type', 'type').toLowerCase()
        return !NON_TEXT_INPUT_TYPES.has(type || 'text')
    }

    function isFocusable(el) {
        if (!isTextInputElement(el)) return false
        return !el.disabled && !el.readOnly && el.tabIndex !== -1
    }

    function describeElement(el) {
        const tag = (el.tagName || 'input').toLowerCase()
        const id = el.id ? `#${el.id}` : ''
        const name = el.name ? `[name="${el.name}"]` : ''
        const placeholder = el.placeholder ? `"${el.placeholder}"` : ''
        return `${tag}${id}${name} ${placeholder}`.trim()
    }

    function scoreCandidate(el) {
        if (!isTextInputElement(el)) return 0

        const type = readElementAttr(el, 'type', 'type').toLowerCase()
        const inSearchRole = Boolean(
            el.inSearchRole ||
                (typeof el.closest === 'function' && el.closest('[role="search"]')),
        )
        const name = readElementAttr(el, 'name', 'name').toLowerCase()
        const id = readElementAttr(el, 'id', 'id').toLowerCase()
        const className = readElementAttr(el, 'class', 'className').toLowerCase()
        const placeholder = readElementAttr(el, 'placeholder', 'placeholder').toLowerCase()
        const ariaLabel = readElementAttr(el, 'aria-label', 'ariaLabel').toLowerCase()

        let score = 0
        if (inSearchRole) score += 100
        if (type === 'search') score += 80
        if (['q', 'query', 'search', 'search_query', 's'].includes(name)) score += 60
        if (placeholder.includes('search') || ariaLabel.includes('search')) score += 40
        if (
            ['search-input', 'searchbox', 'search', 'q'].includes(id) ||
            /\bsearch(?:-input|-box|-field)?\b/.test(className)
        ) {
            score += 20
        }
        return score
    }

    // ═══════════════════════════════════════════════════════════════════
    //  MUTATION OBSERVER
    // ═══════════════════════════════════════════════════════════════════

    let _observer = null
    let _observerTimer = null
    let _debounce = null

    function startObserver() {
        if (_observer) _observer.disconnect()
        clearTimeout(_observerTimer)

        _observer = new MutationObserver((mutations) => {
            let hasNewInput = false
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (node.nodeType !== 1) continue
                    if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
                        hasNewInput = true
                        break
                    }
                    if (node.querySelector && node.querySelector('input, textarea')) {
                        hasNewInput = true
                        break
                    }
                }
                if (hasNewInput) break
            }

            if (!hasNewInput) return

            clearTimeout(_debounce)
            _debounce = setTimeout(() => attemptFocus(), OBSERVER_DEBOUNCE_MS)
        })

        _observer.observe(document.body, { childList: true, subtree: true })

        _observerTimer = setTimeout(() => {
            if (_observer) {
                _observer.disconnect()
                _observer = null
            }
            logVerbose('Observer disconnected (timeout)')
        }, OBSERVER_TIMEOUT_MS)
    }

    function stopObserver() {
        if (_observer) {
            _observer.disconnect()
            _observer = null
        }
        clearTimeout(_observerTimer)
        clearTimeout(_debounce)
    }

    // ═══════════════════════════════════════════════════════════════════
    //  SPA NAVIGATION
    // ═══════════════════════════════════════════════════════════════════

    // The script runs in Tampermonkey's sandbox (due to @grant), so
    // history.pushState here is the sandbox's copy — NOT the page's.
    // SPA frameworks call the real pushState on the page context.
    // We must use unsafeWindow to patch the page's actual history,
    // or use the Navigation API which fires for all navigations.

    function setupSPADetection() {
        let lastUrl = location.href

        function onNavigation() {
            if (location.href === lastUrl) return
            lastUrl = location.href
            logVerbose('SPA navigation detected')
            cycleIndex = -1
            _userInteracted = false
            stopObserver()
            hideIndicator()
            setTimeout(() => {
                if (!isExcluded()) {
                    if (!attemptFocus()) startObserver()
                }
            }, FOCUS_DELAY_MS)
        }

        // Modern Navigation API — catches all navigation types
        if (unsafeWindow.navigation) {
            unsafeWindow.navigation.addEventListener('navigatesuccess', onNavigation)
            logVerbose('Using Navigation API for SPA detection')
        } else {
            // Fallback: patch the PAGE's history (via unsafeWindow, not sandbox)
            const pageHistory = unsafeWindow.history
            const origPush = pageHistory.pushState
            pageHistory.pushState = function () {
                origPush.apply(this, arguments)
                onNavigation()
            }

            const origReplace = pageHistory.replaceState
            pageHistory.replaceState = function () {
                origReplace.apply(this, arguments)
                onNavigation()
            }
            logVerbose('Using pushState/replaceState patch for SPA detection')
        }

        // These events fire correctly even in sandbox
        window.addEventListener('popstate', onNavigation)
        window.addEventListener('hashchange', onNavigation)
    }

    // ═══════════════════════════════════════════════════════════════════
    //  FLOATING INDICATOR
    // ═══════════════════════════════════════════════════════════════════

    let _fadeTimer = null
    let _popoverOpen = false

    function showIndicator(label) {
        clearTimeout(_fadeTimer)

        let indicator = document.getElementById(INDICATOR_ID)
        if (!indicator) {
            indicator = document.createElement('div')
            indicator.id = INDICATOR_ID
            const icon = document.createElement('span')
            icon.className = 'afs-icon'
            icon.textContent = '🔍'
            indicator.append(icon)
            indicator.addEventListener('click', (e) => {
                e.stopPropagation()
                togglePopover(indicator.dataset.label)
            })
            document.body.appendChild(indicator)
        }

        // Store latest label for popover
        indicator.dataset.label = label

        // Show
        indicator.style.opacity = '1'
        indicator.style.pointerEvents = 'auto'
        // Re-enabling from inside the popover should not tear it down.
        const popover = document.getElementById(POPOVER_ID)
        if (_popoverOpen && popover) {
            const codeEl = popover.querySelector('.afs-popover-code')
            if (codeEl) codeEl.textContent = label
        } else {
            _popoverOpen = false
            hidePopover()
        }

        // Schedule fade
        _fadeTimer = setTimeout(() => {
            if (!_popoverOpen) {
                indicator.style.opacity = '0'
                indicator.style.pointerEvents = 'none'
            }
        }, INDICATOR_FADE_MS)
    }

    function hideIndicator() {
        clearTimeout(_fadeTimer)
        const indicator = document.getElementById(INDICATOR_ID)
        if (indicator) {
            indicator.style.opacity = '0'
            indicator.style.pointerEvents = 'none'
        }
        hidePopover()
    }

    function togglePopover(label) {
        const existing = document.getElementById(POPOVER_ID)
        if (existing) {
            hidePopover()
            // Closing the popover must not leave the indicator stuck visible.
            const indicator = document.getElementById(INDICATOR_ID)
            if (indicator) {
                clearTimeout(_fadeTimer)
                _fadeTimer = setTimeout(() => {
                    if (!_popoverOpen) {
                        indicator.style.opacity = '0'
                        indicator.style.pointerEvents = 'none'
                    }
                }, INDICATOR_FADE_MS)
            }
            return
        }
        showPopover(label)
    }

    function showPopover(label) {
        _popoverOpen = true
        clearTimeout(_fadeTimer)

        const indicator = document.getElementById(INDICATOR_ID)
        if (!indicator) return

        // Use stored label if not provided
        const displayLabel = label || indicator.dataset.label || 'unknown'

        const popover = document.createElement('div')
        popover.id = POPOVER_ID

        const excluded = isExcluded()
        const hostname = window.location.hostname

        const header = document.createElement('div')
        header.className = 'afs-popover-header'

        const titleEl = document.createElement('span')
        titleEl.className = 'afs-popover-title'
        titleEl.textContent = 'Auto Focus Search'

        const closeBtn = document.createElement('button')
        closeBtn.type = 'button'
        closeBtn.className = 'afs-popover-close'
        closeBtn.textContent = '\u00d7'
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            hidePopover()
            hideIndicator()
        })

        header.append(titleEl, closeBtn)

        const body = document.createElement('div')
        body.className = 'afs-popover-body'

        const siteRow = document.createElement('div')
        siteRow.className = 'afs-popover-row'

        const hostLabel = document.createElement('span')
        hostLabel.className = 'afs-popover-label'
        hostLabel.textContent = hostname

        const toggleBtn = document.createElement('button')
        toggleBtn.type = 'button'
        toggleBtn.className = `afs-popover-toggle ${excluded ? 'afs-off' : 'afs-on'}`
        toggleBtn.textContent = excluded ? 'Disabled' : 'Enabled'
        toggleBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            const nowExcluded = toggleExclusion()
            if (nowExcluded) {
                toggleBtn.textContent = 'Disabled'
                toggleBtn.classList.remove('afs-on')
                toggleBtn.classList.add('afs-off')
                stopObserver()
                log(`Disabled on ${hostname}`)
            } else {
                toggleBtn.textContent = 'Enabled'
                toggleBtn.classList.remove('afs-off')
                toggleBtn.classList.add('afs-on')
                _userInteracted = false
                if (!attemptFocus({ force: true })) startObserver()
                log(`Enabled on ${hostname}`)
            }
        })

        siteRow.append(hostLabel, toggleBtn)

        const elemRow = document.createElement('div')
        elemRow.className = 'afs-popover-row afs-popover-element'

        const focusedLabel = document.createElement('span')
        focusedLabel.className = 'afs-popover-label'
        focusedLabel.textContent = 'Focused:'

        const codeEl = document.createElement('code')
        codeEl.className = 'afs-popover-code'
        codeEl.textContent = displayLabel

        elemRow.append(focusedLabel, codeEl)
        body.append(siteRow, elemRow)
        popover.append(header, body)

        // Close on outside click
        popover._outsideClick = (e) => {
            if (!popover.contains(e.target) && e.target.id !== INDICATOR_ID) {
                hidePopover()
                hideIndicator()
            }
        }
        popover._outsideClickTimer = setTimeout(() => {
            if (!popover.isConnected) return
            document.addEventListener('click', popover._outsideClick)
        }, 0)

        document.body.appendChild(popover)
    }

    function hidePopover() {
        const popover = document.getElementById(POPOVER_ID)
        if (popover) {
            clearTimeout(popover._outsideClickTimer)
            document.removeEventListener('click', popover._outsideClick)
            popover.remove()
        }
        _popoverOpen = false
    }

    // ═══════════════════════════════════════════════════════════════════
    //  KEYBOARD SHORTCUTS
    // ═══════════════════════════════════════════════════════════════════

    function setupKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return

            // Alt+Shift+S — toggle on current site
            if (e.code === 'KeyS') {
                e.preventDefault()
                const nowExcluded = toggleExclusion()
                const hostname = window.location.hostname
                if (nowExcluded) {
                    log(`Disabled on ${hostname}`)
                    stopObserver()
                    hideIndicator()
                } else {
                    log(`Enabled on ${hostname}`)
                    _userInteracted = false
                    if (!attemptFocus({ force: true })) startObserver()
                }
                return
            }

            // Alt+Shift+N — cycle through search inputs
            if (e.code === 'KeyN') {
                e.preventDefault()
                if (isExcluded()) return
                cycleFocus()
            }
        })
    }

    // <update-check>
    // ═══════════════════════════════════════════════════════════════════
    //  UPDATE CHECK
    //  Generated from tools/update-check.template.js — do not edit here.
    //  Change the template, then run: node tools/sync-blocks.mjs
    // ═══════════════════════════════════════════════════════════════════

    const UPDATE_BANNER_ID = 'auto-focus-search-update-banner'
    const UPDATE_DISMISS_KEY = 'auto_focus_search_update_dismissed_v'
    const UPDATE_CHECKED_AT_KEY = 'auto_focus_search_update_checked_at'
    const UPDATE_REMOTE_VERSION_KEY = 'auto_focus_search_update_remote_version'
    const UPDATE_FAILED_KEY = 'auto_focus_search_update_last_check_failed'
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
        'https://raw.githubusercontent.com/MasonV/js-scripts/main/auto-focus-search/auto-focus-search.meta.js'
    const DOWNLOAD_URL =
        (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.downloadURL) ||
        'https://raw.githubusercontent.com/MasonV/js-scripts/main/auto-focus-search/auto-focus-search.user.js'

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
    //  CSS
    // ═══════════════════════════════════════════════════════════════════

    GM_addStyle(`
        /* Highlighted search input */
        .afs-focused {
            outline: 2px solid #4f9cf9 !important;
            outline-offset: 2px !important;
            box-shadow: 0 0 0 4px rgba(79, 156, 249, 0.25) !important;
            animation: afs-pulse 0.4s ease-out !important;
        }
        @keyframes afs-pulse {
            0%   { outline-width: 4px; box-shadow: 0 0 0 8px rgba(79, 156, 249, 0.4); }
            100% { outline-width: 2px; box-shadow: 0 0 0 4px rgba(79, 156, 249, 0.25); }
        }

        /* Floating indicator */
        #${INDICATOR_ID} {
            position: fixed;
            bottom: 20px;
            right: 20px;
            width: 40px;
            height: 40px;
            background: #1a1a2e;
            border: 2px solid #16213e;
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            z-index: 2147483646;
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.3s ease, transform 0.2s ease;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
            font-size: 18px;
            line-height: 1;
        }
        #${INDICATOR_ID}:hover {
            transform: scale(1.1);
            background: #16213e;
        }
        #${INDICATOR_ID} .afs-icon {
            pointer-events: none;
        }

        /* Settings popover */
        #${POPOVER_ID} {
            position: fixed;
            bottom: 70px;
            right: 20px;
            width: 280px;
            background: #1a1a2e;
            border: 1px solid #16213e;
            border-radius: 8px;
            z-index: 2147483647;
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            font-size: 13px;
            color: #e0e0e0;
            overflow: hidden;
        }
        .afs-popover-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 10px 12px;
            border-bottom: 1px solid #16213e;
            background: #0f3460;
        }
        .afs-popover-title {
            font-weight: 600;
            font-size: 13px;
        }
        .afs-popover-close {
            background: none;
            border: none;
            color: #e0e0e0;
            font-size: 18px;
            cursor: pointer;
            padding: 0 4px;
            line-height: 1;
            opacity: 0.7;
        }
        .afs-popover-close:hover { opacity: 1; }
        .afs-popover-body {
            padding: 10px 12px;
        }
        .afs-popover-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-bottom: 8px;
        }
        .afs-popover-row:last-child { margin-bottom: 0; }
        .afs-popover-label {
            font-size: 12px;
            color: #a0a0a0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            max-width: 160px;
        }
        .afs-popover-toggle {
            padding: 4px 10px;
            border-radius: 4px;
            border: none;
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
            transition: background 0.15s;
        }
        .afs-popover-toggle.afs-on {
            background: #2ecc71;
            color: #fff;
        }
        .afs-popover-toggle.afs-on:hover { background: #27ae60; }
        .afs-popover-toggle.afs-off {
            background: #e74c3c;
            color: #fff;
        }
        .afs-popover-toggle.afs-off:hover { background: #c0392b; }
        .afs-popover-element {
            flex-direction: column;
            align-items: flex-start;
            gap: 4px;
        }
        .afs-popover-code {
            background: #16213e;
            padding: 3px 6px;
            border-radius: 3px;
            font-family: 'SF Mono', 'Fira Code', monospace;
            font-size: 11px;
            color: #7ec8e3;
            word-break: break-all;
            max-width: 100%;
        }
    `)

    // ═══════════════════════════════════════════════════════════════════
    //  INITIALIZATION
    // ═══════════════════════════════════════════════════════════════════

    function init() {
        if (window.top !== window.self) return

        log(`v${SCRIPT_VERSION} loaded on ${window.location.hostname}`)
        checkForUpdate()
        setupInteractionTracking()
        setupKeyboardShortcuts()
        setupSPADetection()

        if (isExcluded()) {
            log('Site excluded, skipping')
            return
        }

        setTimeout(() => {
            if (!attemptFocus()) startObserver()
        }, FOCUS_DELAY_MS)
    }

    init()
})()
