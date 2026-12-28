// ==UserScript==
// @name         Odoo HEIC to JPEG
// @namespace    odoo-heic-to-jpeg
// @version      1.4.5
// @description  Converts HEIC/HEIF images to JPEG client-side before Odoo uploads them
// @match        *://*.odoo.com/*
// @homepageURL  https://github.com/MasonV/js-scripts
// @supportURL   https://github.com/MasonV/js-scripts/issues
// @updateURL    https://raw.githubusercontent.com/MasonV/js-scripts/main/odoo-heic-to-jpeg/odoo-heic-to-jpeg.meta.js
// @downloadURL  https://raw.githubusercontent.com/MasonV/js-scripts/main/odoo-heic-to-jpeg/odoo-heic-to-jpeg.user.js
// @grant        GM_xmlhttpRequest
// @connect      raw.githubusercontent.com
// @run-at       document-start
// ==/UserScript==

;(function () {
	'use strict'

	// ═══════════════════════════════════════════════════════════════════
	//  CONSTANTS (userscript scope)
	// ═══════════════════════════════════════════════════════════════════

	const LOG_PREFIX = '[Odoo HEIC→JPEG]'
	const SCRIPT_VERSION =
		typeof GM_info !== 'undefined' && GM_info.script?.version
			? GM_info.script.version
			: '__DEV__'

	// ═══════════════════════════════════════════════════════════════════
	//  LOGGING (userscript scope)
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

	const UPDATE_BANNER_ID = 'odoo-heic-to-jpeg-update-banner'
	const UPDATE_DISMISS_KEY = 'odoo_heic_to_jpeg_update_dismissed_v'
	const UPDATE_CHECKED_AT_KEY = 'odoo_heic_to_jpeg_update_checked_at'
	const UPDATE_REMOTE_VERSION_KEY = 'odoo_heic_to_jpeg_update_remote_version'
	const UPDATE_FAILED_KEY = 'odoo_heic_to_jpeg_update_last_check_failed'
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
		'https://raw.githubusercontent.com/MasonV/js-scripts/main/odoo-heic-to-jpeg/odoo-heic-to-jpeg.meta.js'
	const DOWNLOAD_URL =
		(typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.downloadURL) ||
		'https://raw.githubusercontent.com/MasonV/js-scripts/main/odoo-heic-to-jpeg/odoo-heic-to-jpeg.user.js'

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
	//  PAGE-CONTEXT INJECTION
	// ═══════════════════════════════════════════════════════════════════
	//
	//  All FileReader / fetch / XHR patches must run in the page's native
	//  JS context to avoid Tampermonkey sandbox cross-context issues
	//  (instanceof checks, FormData iteration, prototype access).
	//
	//  We inject an inline <script> that:
	//    1. Loads heic2any via a dynamic <script src> tag
	//    2. Patches FileReader, fetch, and XHR synchronously
	//    3. Defers actual conversion until heic2any finishes loading
	//

	const pageScript = document.createElement('script')
	pageScript.textContent = '(' + function () {
		var LOG = '[Odoo HEIC→JPEG]'
		var JPEG_QUALITY = 0.92
		var HEIC_MIME_TYPES = ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']
		var HEIC_EXTENSIONS = ['.heic', '.heif']

		// ── Load heic2any into page context ────────────────────────────
		var heic2anyReady = new Promise(function (resolve, reject) {
			var s = document.createElement('script')
			s.src = 'https://cdnjs.cloudflare.com/ajax/libs/heic2any/0.0.4/heic2any.min.js'
			s.onload = function () {
				console.log(LOG, 'heic2any library loaded')
				resolve(window.heic2any)
			}
			s.onerror = function () {
				console.error(LOG, 'Failed to load heic2any library')
				reject(new Error('heic2any load failed'))
			}
			document.documentElement.appendChild(s)
		})

		// ── Detection ──────────────────────────────────────────────────
		function isHeic(blob) {
			if (!blob) return false
			var type = (blob.type || '').toLowerCase()
			if (HEIC_MIME_TYPES.indexOf(type) !== -1) return true
			if (blob.name) {
				var name = blob.name.toLowerCase()
				for (var i = 0; i < HEIC_EXTENSIONS.length; i++) {
					if (name.lastIndexOf(HEIC_EXTENSIONS[i]) === name.length - HEIC_EXTENSIONS[i].length) return true
				}
			}
			return false
		}

		// ── Conversion ─────────────────────────────────────────────────
		//  Per-blob re-entrancy guard: heic2any uses FileReader internally
		//  on the input blob, which would trigger our FileReader patch
		//  recursively. Tracking active conversions per blob reference
		//  (ref-counted) lets heic2any's internal read pass through
		//  without blocking concurrent conversions of other HEIC blobs.
		var convertingBlobs = typeof WeakMap === 'function' ? new WeakMap() : null
		var convertingBlobFallback = []

		function isConvertingBlob(blob) {
			if (!blob || typeof blob !== 'object') return false
			if (convertingBlobs) return (convertingBlobs.get(blob) || 0) > 0
			for (var i = 0; i < convertingBlobFallback.length; i++) {
				if (convertingBlobFallback[i].blob === blob) return convertingBlobFallback[i].count > 0
			}
			return false
		}

		function markConvertingBlob(blob) {
			if (!blob || typeof blob !== 'object') return
			if (convertingBlobs) {
				convertingBlobs.set(blob, (convertingBlobs.get(blob) || 0) + 1)
				return
			}
			for (var i = 0; i < convertingBlobFallback.length; i++) {
				if (convertingBlobFallback[i].blob === blob) {
					convertingBlobFallback[i].count++
					return
				}
			}
			convertingBlobFallback.push({ blob: blob, count: 1 })
		}

		function unmarkConvertingBlob(blob) {
			if (!blob || typeof blob !== 'object') return
			if (convertingBlobs) {
				var count = (convertingBlobs.get(blob) || 0) - 1
				if (count > 0) convertingBlobs.set(blob, count)
				else convertingBlobs.delete(blob)
				return
			}
			for (var i = 0; i < convertingBlobFallback.length; i++) {
				if (convertingBlobFallback[i].blob === blob) {
					convertingBlobFallback[i].count--
					if (convertingBlobFallback[i].count <= 0) {
						convertingBlobFallback.splice(i, 1)
					}
					return
				}
			}
		}

		function convertBlob(blob) {
			markConvertingBlob(blob)
			var unmarked = false
			function release() {
				if (unmarked) return
				unmarked = true
				unmarkConvertingBlob(blob)
			}

			try {
				return heic2anyReady.then(function (heic2any) {
					var name = blob.name || 'image.heic'
					console.log(LOG, 'Converting ' + name + ' (' + (blob.size / 1024).toFixed(1) + ' KB)')

					return heic2any({
						blob: blob,
						toType: 'image/jpeg',
						quality: JPEG_QUALITY,
					})
				}).then(function (result) {
					release()
					var name = blob.name || 'image.heic'
					var outputBlob = Array.isArray(result) ? result[0] : result
					var newName = name.replace(/\.hei[cf]$/i, '.jpg')
					var converted = new File([outputBlob], newName, {
						type: 'image/jpeg',
						lastModified: blob.lastModified || Date.now(),
					})
					console.log(LOG, 'Done → ' + converted.name + ' (' + (converted.size / 1024).toFixed(1) + ' KB)')
					return converted
				}).catch(function (err) {
					release()
					// heic2any code 1 = "already browser readable" — pass through
					if (err && err.code === 1) {
						console.log(LOG, 'File already browser-readable, skipping conversion')
						return blob
					}
					throw err
				})
			} catch (err) {
				release()
				return Promise.reject(err)
			}
		}

		// ── Toast ──────────────────────────────────────────────────────
		function showToast(message) {
			if (!document.body) return
			var el = document.createElement('div')
			el.style.cssText = 'position:fixed;bottom:24px;right:24px;background:#714B67;color:#fff;' +
				'padding:12px 20px;border-radius:8px;font-size:14px;font-family:sans-serif;' +
				'z-index:999999;box-shadow:0 4px 12px rgba(0,0,0,0.25);transition:opacity 0.4s;opacity:1;'
			el.textContent = message
			document.body.appendChild(el)
			setTimeout(function () {
				el.style.opacity = '0'
				setTimeout(function () { el.remove() }, 500)
			}, 3000)
		}

		// ── Patch FileReader ───────────────────────────────────────────
		function patchReader(methodName) {
			var original = FileReader.prototype[methodName]
			if (!original) return
			FileReader.prototype[methodName] = function (blob) {
				if (!isConvertingBlob(blob) && isHeic(blob)) {
					var self = this
					convertBlob(blob).then(function (jpeg) {
						if (jpeg !== blob) showToast('Converted HEIC image to JPEG')
						original.call(self, jpeg)
					}).catch(function (err) {
						console.error(LOG, 'Conversion failed, passing through original:', err)
						showToast('Failed to convert HEIC image — uploading original')
						original.call(self, blob)
					})
					return
				}
				return original.call(this, blob)
			}
		}

		patchReader('readAsDataURL')
		patchReader('readAsArrayBuffer')
		patchReader('readAsBinaryString')

		// ── Patch fetch ────────────────────────────────────────────────
		var originalFetch = window.fetch
		window.fetch = function () {
			var args = arguments
			var config = args[1]
			if (config && config.body instanceof FormData) {
				return convertFormData(config.body).then(function () {
					return originalFetch.apply(this, args)
				}.bind(this))
			}
			return originalFetch.apply(this, args)
		}

		// ── Patch XMLHttpRequest.send ──────────────────────────────────
		var originalXHRSend = XMLHttpRequest.prototype.send
		XMLHttpRequest.prototype.send = function (data) {
			if (data instanceof FormData) {
				var self = this
				convertFormData(data).then(function () {
					originalXHRSend.call(self, data)
				})
				return
			}
			return originalXHRSend.call(this, data)
		}

		// ── FormData HEIC scan ─────────────────────────────────────────
		function convertFormData(formData) {
			var entries = []
			var iter = formData.entries()
			var next = iter.next()
			while (!next.done) {
				entries.push(next.value)
				next = iter.next()
			}

			var conversions = []
			for (var i = 0; i < entries.length; i++) {
				var key = entries[i][0]
				var value = entries[i][1]
				if (value instanceof Blob && isHeic(value)) {
					conversions.push({ index: i, key: key, blob: value })
				}
			}

			if (conversions.length === 0) return Promise.resolve()

			var replacements = {}
			var affectedKeys = {}
			var actualConverted = 0
			var failedCount = 0
			var promises = conversions.map(function (item) {
				affectedKeys[item.key] = true
				return convertBlob(item.blob).then(function (jpeg) {
					replacements[item.index] = jpeg
					if (jpeg !== item.blob) actualConverted++
				}).catch(function (err) {
					console.error(LOG, 'FormData conversion failed for', item.blob.name, err)
					failedCount++
					replacements[item.index] = item.blob
				})
			})

			return Promise.all(promises).then(function () {
				var keys = Object.keys(affectedKeys)
				for (var k = 0; k < keys.length; k++) {
					formData.delete(keys[k])
				}
				for (var j = 0; j < entries.length; j++) {
					var entryKey = entries[j][0]
					if (!affectedKeys[entryKey]) continue
					var val = Object.prototype.hasOwnProperty.call(replacements, j)
						? replacements[j]
						: entries[j][1]
					if (val instanceof Blob) {
						formData.append(entryKey, val, val.name || 'blob')
					} else {
						formData.append(entryKey, val)
					}
				}
				if (actualConverted > 0) {
					showToast('Converted ' + actualConverted + ' HEIC image' + (actualConverted > 1 ? 's' : '') + ' to JPEG')
				} else if (failedCount > 0) {
					showToast('Failed to convert ' + failedCount + ' HEIC image' + (failedCount > 1 ? 's' : '') + ' — uploading original')
				}
			})
		}

		console.log(LOG, 'Initialized — patched FileReader, fetch, and XMLHttpRequest')
	} + ')()'

	;(document.head || document.documentElement).appendChild(pageScript)
	pageScript.remove()

	// ═══════════════════════════════════════════════════════════════════
	//  INIT (userscript scope)
	// ═══════════════════════════════════════════════════════════════════

	checkForUpdate()
	log('Userscript loaded')
})()
