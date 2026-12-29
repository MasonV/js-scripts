// Unit tests for YT Music Redirect pure functions.
// Slices the PURE LOGIC section directly from yt-music-redirect.user.js and evaluates it with new Function.
// Run with: node --test yt-music-redirect/logic.test.js

const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

function loadYtMusicRedirectLogic() {
	const src = fs.readFileSync(path.join(__dirname, 'yt-music-redirect.user.js'), 'utf8')
	const startMarker = '//  PURE LOGIC'
	const startIdx = src.indexOf(startMarker)
	assert.ok(startIdx !== -1, 'PURE LOGIC section header not found')
	const afterStart = src.indexOf('═\n', startIdx) + 2
	const nextSection = src.indexOf('// ═══════════════════════════════════════════════════════════════════', afterStart)
	assert.ok(nextSection !== -1, 'Next section header after PURE LOGIC not found')
	const slice = src.slice(afterStart, nextSection)

	const factory = new Function(`
		"use strict";
		${slice}
		return {
			isYouTubeMusicHost,
			getVideoId,
			getChannelIdFromPath,
			mergeChannelMaps,
			isSkipOnceValid,
			decideSkipOnce,
			retainSkippedVideoId,
			sortChannelEntries,
			getChannelRedirectStatus,
			extractVideoDetailsFromPlayerResponse,
			mergeVideoDetails,
			hasUsableVideoDetails,
			isMusicFromPlayerResponse,
			extractPlayerResponseFromPageData,
			decideRedirectAction,
		};
	`)
	return factory()
}

const {
	isYouTubeMusicHost,
	getVideoId,
	getChannelIdFromPath,
	mergeChannelMaps,
	isSkipOnceValid,
	decideSkipOnce,
	retainSkippedVideoId,
	sortChannelEntries,
	getChannelRedirectStatus,
	extractVideoDetailsFromPlayerResponse,
	mergeVideoDetails,
	hasUsableVideoDetails,
	isMusicFromPlayerResponse,
	extractPlayerResponseFromPageData,
	decideRedirectAction,
} = loadYtMusicRedirectLogic()

describe('getVideoId', () => {
	test('extracts the v query parameter from search strings', () => {
		assert.equal(getVideoId('?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
		assert.equal(getVideoId('?list=PL123&v=abc_123&t=42'), 'abc_123')
		assert.equal(getVideoId('?list=PL123'), null)
		assert.equal(getVideoId(''), null)
	})
})

describe('isMusicFromPlayerResponse & extractVideoDetailsFromPlayerResponse', () => {
	test('detects Music category from microformat or videoDetails when videoId matches', () => {
		const microformatMusic = {
			videoDetails: { videoId: 'vid1', channelId: 'ch1', author: 'Artist' },
			microformat: { playerMicroformatRenderer: { category: 'Music' } },
		}
		assert.equal(isMusicFromPlayerResponse(microformatMusic, 'vid1'), true)
		assert.deepEqual(extractVideoDetailsFromPlayerResponse(microformatMusic, 'vid1'), {
			category: 'Music',
			channelId: 'ch1',
			channelName: 'Artist',
		})

		const directCategoryMusic = {
			videoDetails: { videoId: 'vid2', category: 'Music', channelId: 'ch2', author: 'Band' },
		}
		assert.equal(isMusicFromPlayerResponse(directCategoryMusic, 'vid2'), true)
	})

	test('returns false/null for non-music videos, stale videoIds, or missing responses', () => {
		const gaming = {
			videoDetails: { videoId: 'vid1', channelId: 'ch1', author: 'Gamer' },
			microformat: { playerMicroformatRenderer: { category: 'Gaming' } },
		}
		assert.equal(isMusicFromPlayerResponse(gaming, 'vid1'), false)
		assert.equal(isMusicFromPlayerResponse({ videoDetails: { videoId: 'other', category: 'Music' } }, 'vid1'), false)
		assert.equal(extractVideoDetailsFromPlayerResponse({ videoDetails: { videoId: 'other', category: 'Music' } }, 'vid1'), null)
		assert.equal(isMusicFromPlayerResponse(null, 'vid1'), false)
	})

	test('returns null for shells without a videoId or usable fields', () => {
		// No expectedVideoId: a response without an ID must not pass as a match.
		assert.equal(
			extractVideoDetailsFromPlayerResponse({ videoDetails: { category: 'Music', channelId: 'ch1' } }),
			null
		)
		// Early SPA shell: has an ID but nothing else yet.
		assert.equal(extractVideoDetailsFromPlayerResponse({ videoDetails: { videoId: 'vid1' } }, 'vid1'), null)
		// A channel ID alone is still useful (list membership can decide it).
		assert.deepEqual(
			extractVideoDetailsFromPlayerResponse({ videoDetails: { videoId: 'vid1', channelId: 'ch1' } }, 'vid1'),
			{ category: null, channelId: 'ch1', channelName: null }
		)
	})
})

describe('mergeVideoDetails & hasUsableVideoDetails', () => {
	test('fills a missing category from the initial response', () => {
		const live = { category: null, channelId: 'UC123', channelName: 'Rick Astley' }
		const initial = { category: 'Music', channelId: 'UC123', channelName: 'Rick Astley' }
		assert.deepEqual(mergeVideoDetails(live, initial), {
			category: 'Music',
			channelId: 'UC123',
			channelName: 'Rick Astley',
		})
		assert.equal(mergeVideoDetails(null, initial), initial)
		assert.equal(mergeVideoDetails(live, null), live)
		assert.equal(mergeVideoDetails(null, null), null)
	})

	test('only treats category-less details as usable when a list decides them', () => {
		const partial = { category: null, channelId: 'ch1', channelName: 'Artist' }
		assert.equal(hasUsableVideoDetails(partial), false)
		assert.equal(hasUsableVideoDetails(partial, { channelInList: true }), true)
		assert.equal(hasUsableVideoDetails(partial, { channelBlocked: true }), true)
		assert.equal(hasUsableVideoDetails({ category: 'Music', channelId: null }), true)
		assert.equal(hasUsableVideoDetails(null), false)
	})
})

describe('decideRedirectAction', () => {
	test('returns none for blocked channels so stale UI is cleared', () => {
		assert.equal(
			decideRedirectAction({ category: 'Gaming', channelId: 'chB', channelBlocked: true, channelInList: false }),
			'none'
		)
		// Blocklist wins even when the channel is also in the auto-redirect list.
		assert.equal(
			decideRedirectAction({ category: null, channelId: 'chB', channelBlocked: true, channelInList: true }),
			'none'
		)
	})

	test('returns redirect for allowlisted channels and Music category', () => {
		assert.equal(
			decideRedirectAction({ category: 'Gaming', channelId: 'ch1', channelBlocked: false, channelInList: true }),
			'redirect'
		)
		assert.equal(
			decideRedirectAction({ category: 'Music', channelId: 'ch2', channelBlocked: false, channelInList: false }),
			'redirect'
		)
	})

	test('returns button for unknown details or ordinary non-music videos', () => {
		assert.equal(
			decideRedirectAction({ category: null, channelId: null, channelBlocked: false, channelInList: false }),
			'button'
		)
		assert.equal(
			decideRedirectAction({ category: 'Gaming', channelId: 'ch3', channelBlocked: false, channelInList: false }),
			'button'
		)
	})
})

describe('extractPlayerResponseFromPageData', () => {
	test('extracts playerResponse from yt-page-data-updated detail', () => {
		const pr = { videoDetails: { videoId: 'vid1', channelId: 'UC1' } }
		assert.equal(extractPlayerResponseFromPageData({ pageData: { playerResponse: pr } }), pr)
		assert.equal(extractPlayerResponseFromPageData({ playerResponse: pr }), pr)
		assert.equal(extractPlayerResponseFromPageData({ pageData: {} }), null)
		assert.equal(extractPlayerResponseFromPageData(null), null)
	})

	test('script makes no background fetch calls to YouTube (Td875d3ab)', () => {
		const src = fs.readFileSync(path.join(__dirname, 'yt-music-redirect.user.js'), 'utf8')
		assert.equal(/\bfetch\s*\(/.test(src), false)
	})
})

describe('YouTube Music host and path helpers', () => {
	test('isYouTubeMusicHost matches only music.youtube.com', () => {
		assert.equal(isYouTubeMusicHost('music.youtube.com'), true)
		assert.equal(isYouTubeMusicHost('www.youtube.com'), false)
		assert.equal(isYouTubeMusicHost('youtube.com'), false)
	})

	test('getChannelIdFromPath extracts channel IDs from /channel/ paths', () => {
		assert.equal(getChannelIdFromPath('/channel/UC123abc'), 'UC123abc')
		assert.equal(getChannelIdFromPath('/channel/UC123abc/releases'), 'UC123abc')
		assert.equal(getChannelIdFromPath('/watch'), null)
		assert.equal(getChannelIdFromPath('/'), null)
	})
})

describe('shared storage and skip-once helpers', () => {
	test('mergeChannelMaps preserves existing GM entries while importing local-only entries', () => {
		const local = {
			UC1: { name: 'Old Local Name', addedAt: 100 },
			UC2: { name: 'Local Only', addedAt: 200 },
		}
		const gm = {
			UC1: { name: 'Updated GM Name', addedAt: 300 },
			UC3: { name: 'GM Only', addedAt: 400 },
		}
		assert.deepEqual(mergeChannelMaps(local, gm), {
			UC1: { name: 'Updated GM Name', addedAt: 300 },
			UC2: { name: 'Local Only', addedAt: 200 },
			UC3: { name: 'GM Only', addedAt: 400 },
		})
		assert.deepEqual(mergeChannelMaps(null, gm), gm)
		assert.deepEqual(mergeChannelMaps(local, null), local)
	})

	test('isSkipOnceValid validates matching videoId and unexpired timestamp', () => {
		const entry = { videoId: 'vid1', expiresAt: 5000 }
		assert.equal(isSkipOnceValid(entry, 'vid1', 4999), true)
		assert.equal(isSkipOnceValid(entry, 'vid1', 5000), false)
		assert.equal(isSkipOnceValid(entry, 'vid2', 1000), false)
		assert.equal(isSkipOnceValid(null, 'vid1', 1000), false)
	})

	test('decideSkipOnce consumes a matching token and remembers the video', () => {
		const entry = { videoId: 'vid1', expiresAt: 5000 }
		assert.deepEqual(decideSkipOnce({ videoId: 'vid1', skipEntry: entry, skippedVideoId: null, now: 1000 }), {
			skip: true,
			consumeToken: true,
			skippedVideoId: 'vid1',
		})
		// A token for another video must not be consumed by the current one.
		const otherEntry = { videoId: 'vid2', expiresAt: 5000 }
		assert.deepEqual(
			decideSkipOnce({ videoId: 'vid1', skipEntry: otherEntry, skippedVideoId: null, now: 1000 }),
			{ skip: false, consumeToken: false, skippedVideoId: null }
		)
	})

	test('decideSkipOnce keeps skipping the same video after the token is consumed', () => {
		// The second evaluation (yt-navigate-finish after document-idle) has no
		// token left, but the remembered videoId keeps the skip in force.
		assert.deepEqual(
			decideSkipOnce({ videoId: 'vid1', skipEntry: null, skippedVideoId: 'vid1', now: 1000 }),
			{ skip: true, consumeToken: false, skippedVideoId: 'vid1' }
		)
		// An expired token still falls back to the remembered video.
		const expired = { videoId: 'vid1', expiresAt: 500 }
		assert.deepEqual(decideSkipOnce({ videoId: 'vid1', skipEntry: expired, skippedVideoId: 'vid1', now: 1000 }), {
			skip: true,
			consumeToken: false,
			skippedVideoId: 'vid1',
		})
	})

	test('decideSkipOnce drops the memory when the video differs or is missing', () => {
		assert.deepEqual(
			decideSkipOnce({ videoId: 'vid2', skipEntry: null, skippedVideoId: 'vid1', now: 1000 }),
			{ skip: false, consumeToken: false, skippedVideoId: null }
		)
		assert.deepEqual(decideSkipOnce({ videoId: null, skipEntry: null, skippedVideoId: 'vid1', now: 1000 }), {
			skip: false,
			consumeToken: false,
			skippedVideoId: null,
		})
		// An expired token for the current video does not skip.
		const expired = { videoId: 'vid2', expiresAt: 500 }
		assert.deepEqual(decideSkipOnce({ videoId: 'vid2', skipEntry: expired, skippedVideoId: 'vid1', now: 1000 }), {
			skip: false,
			consumeToken: false,
			skippedVideoId: null,
		})
	})

	test('retainSkippedVideoId keeps the memory only while the URL stays on the video', () => {
		assert.equal(retainSkippedVideoId('vid1', 'vid1'), 'vid1')
		assert.equal(retainSkippedVideoId('vid1', 'vid2'), null)
		assert.equal(retainSkippedVideoId('vid1', null), null)
		assert.equal(retainSkippedVideoId(null, 'vid1'), null)
	})

	test('sortChannelEntries orders newest-first then alphabetically by name', () => {
		const map = {
			UC1: { name: 'Zebra', addedAt: 100 },
			UC2: { name: 'Alpha', addedAt: 200 },
			UC3: { name: 'Beta', addedAt: 100 },
			UC4: { addedAt: 50 },
			UC5: null,
		}
		assert.deepEqual(sortChannelEntries(map), [
			{ channelId: 'UC2', name: 'Alpha', addedAt: 200 },
			{ channelId: 'UC3', name: 'Beta', addedAt: 100 },
			{ channelId: 'UC1', name: 'Zebra', addedAt: 100 },
			{ channelId: 'UC4', name: 'UC4', addedAt: 50 },
		])
		assert.deepEqual(sortChannelEntries(null), [])
	})

	test('getChannelRedirectStatus prioritizes blocked, then auto, then music, then manual', () => {
		assert.equal(
			getChannelRedirectStatus({ category: 'Music', channelBlocked: true, channelInList: true }),
			'blocked'
		)
		assert.equal(
			getChannelRedirectStatus({ category: 'Gaming', channelBlocked: false, channelInList: true }),
			'auto'
		)
		assert.equal(
			getChannelRedirectStatus({ category: 'Music', channelBlocked: false, channelInList: false }),
			'music'
		)
		assert.equal(
			getChannelRedirectStatus({ category: 'Gaming', channelBlocked: false, channelInList: false }),
			'manual'
		)
	})
})


// ── T5cdace2e: shipped DOM-clearing wiring ─────────────────────────────

function scriptSource() {
	return fs.readFileSync(path.join(__dirname, 'yt-music-redirect.user.js'), 'utf8')
}

function findClosingBrace(src, openIndex) {
	let depth = 0
	let quote = null
	for (let i = openIndex; i < src.length; i++) {
		const ch = src[i]
		if (quote) {
			if (ch === '\\') i++
			else if (ch === quote) quote = null
			continue
		}
		if (ch === '/' && src[i + 1] === '/') {
			const end = src.indexOf('\n', i)
			if (end === -1) break
			i = end
			continue
		}
		if (ch === '/' && src[i + 1] === '*') {
			const end = src.indexOf('*/', i + 2)
			assert.ok(end !== -1, 'unterminated block comment')
			i = end + 1
			continue
		}
		if (ch === "'" || ch === '"' || ch === '`') {
			quote = ch
			continue
		}
		if (ch === '{') depth++
		else if (ch === '}' && --depth === 0) return i
	}
	throw new Error('unbalanced braces')
}

// Slice one named function out of the userscript by matching braces, so these
// tests exercise the shipped code rather than a hand-copied duplicate.
function extractFunction(src, name) {
	const start = src.indexOf(`function ${name}(`)
	assert.ok(start > 0, `${name} not found in userscript`)
	let parens = 0
	let bodyOpen = -1
	for (let i = src.indexOf('(', start); i < src.length; i++) {
		if (src[i] === '(') parens++
		else if (src[i] === ')' && --parens === 0) {
			bodyOpen = src.indexOf('{', i)
			break
		}
	}
	assert.ok(bodyOpen > 0, `${name} body not found in userscript`)
	return src.slice(start, findClosingBrace(src, bodyOpen) + 1)
}

// Extract the arrow-function body registered for a document event.
function extractEventListenerBody(src, eventName) {
	const marker = `document.addEventListener('${eventName}', () => {`
	const start = src.indexOf(marker)
	assert.ok(start !== -1, `${eventName} arrow listener not found`)
	const bodyOpen = src.indexOf('{', start)
	return src.slice(bodyOpen + 1, findClosingBrace(src, bodyOpen))
}

function makeFakeClassList(initial = []) {
	const classes = new Set(initial)
	return {
		contains: (name) => classes.has(name),
		add: (name) => classes.add(name),
		remove: (name) => classes.delete(name),
	}
}

describe('stale redirect UI clearing (T5cdace2e)', () => {
	test('yt-navigate-finish clears the previous button and dropdown on /watch navigation', () => {
		const src = scriptSource()
		const removeDropdown = extractFunction(src, 'removeDropdown')
		const removeRedirectButton = extractFunction(src, 'removeRedirectButton')
		const handlerBody = extractEventListenerBody(src, 'yt-navigate-finish')

		function runSpaNavigation(pathname, currentVideoId) {
			const elements = new Map()
			const events = []
			const menuBtn = {
				classList: makeFakeClassList(['ytmr-open', 'ytmr-btn-auto']),
				remove() {
					events.push('remove:menu-btn')
					elements.delete('ytmr-menu-btn')
				},
			}
			const dropdown = {
				classList: makeFakeClassList(['ytmr-visible']),
				remove() {
					events.push('remove:dropdown')
					elements.delete('ytmr-dropdown')
				},
			}
			elements.set('ytmr-menu-btn', menuBtn)
			elements.set('ytmr-dropdown', dropdown)

			const state = new Function(
				'document',
				'window',
				'getVideoId',
				'retainSkippedVideoId',
				'cancelPoll',
				'handleWatch',
				`
				const DROPDOWN_ID = 'ytmr-dropdown'
				const MENU_BTN_ID = 'ytmr-menu-btn'
				let uiContext = { isYtm: false, videoId: 'stale-video' }
				let fallbackVideoId = 'stale-video'
				let skippedVideoId = 'stale-video'
				let pageDataPlayerResponse = { videoDetails: { videoId: 'stale-video' } }
				const checked = new Set(['stale-video'])
				${removeDropdown}
				${removeRedirectButton}
				${handlerBody}
				return { uiContext, fallbackVideoId, skippedVideoId, pageDataPlayerResponse, checked }
				`
			)(
				{ getElementById: (id) => elements.get(id) || null },
				{ location: { pathname } },
				() => currentVideoId,
				retainSkippedVideoId,
				() => events.push('cancelPoll'),
				() => events.push(`handleWatch:${currentVideoId}`)
			)

			return { state, events, elements, menuBtn, dropdown }
		}

		// /watch -> /watch: the previous video's controls must not linger.
		const next = runSpaNavigation('/watch', 'vid2')
		assert.deepEqual(next.events, [
			'remove:dropdown',
			'remove:menu-btn',
			'cancelPoll',
			'handleWatch:vid2',
		])
		assert.equal(next.elements.size, 0, 'button and dropdown removed from DOM')
		assert.equal(next.menuBtn.classList.contains('ytmr-open'), false, 'open state cleared')
		assert.equal(next.menuBtn.classList.contains('ytmr-btn-auto'), true, 'button styling untouched')
		assert.equal(next.state.uiContext, null)
		assert.equal(next.state.fallbackVideoId, null)
		assert.equal(next.state.checked.size, 0)
		assert.equal(next.state.skippedVideoId, null, 'skip-once memory dropped for a different video')
		assert.equal(next.state.pageDataPlayerResponse, null, 'stale player response dropped')

		// Navigating to the same video still clears the UI but keeps the skip-once memory.
		const same = runSpaNavigation('/watch', 'stale-video')
		assert.deepEqual(same.events, [
			'remove:dropdown',
			'remove:menu-btn',
			'cancelPoll',
			'handleWatch:stale-video',
		])
		assert.equal(same.state.skippedVideoId, 'stale-video')
		assert.deepEqual(same.state.pageDataPlayerResponse, { videoDetails: { videoId: 'stale-video' } })

		// Leaving /watch clears the UI without starting a new watch check.
		const left = runSpaNavigation('/feed/subscriptions', null)
		assert.deepEqual(left.events, ['remove:dropdown', 'remove:menu-btn', 'cancelPoll'])
		assert.equal(left.elements.size, 0)
	})

	test('removeDropdown clears ytmr-open while leaving the button mounted', () => {
		const removeDropdown = extractFunction(scriptSource(), 'removeDropdown')
		const elements = new Map()
		const menuBtn = { classList: makeFakeClassList(['ytmr-open']) }
		const dropdown = {
			removed: false,
			remove() {
				this.removed = true
				elements.delete('ytmr-dropdown')
			},
		}
		elements.set('ytmr-menu-btn', menuBtn)
		elements.set('ytmr-dropdown', dropdown)

		new Function(
			'document',
			`
			const DROPDOWN_ID = 'ytmr-dropdown'
			const MENU_BTN_ID = 'ytmr-menu-btn'
			${removeDropdown}
			removeDropdown()
			`
		)({ getElementById: (id) => elements.get(id) || null })

		assert.equal(dropdown.removed, true)
		assert.equal(elements.has('ytmr-menu-btn'), true, 'button survives for the next video')
		assert.equal(menuBtn.classList.contains('ytmr-open'), false, 'open class cleared')
	})

	test('blocked channels remove the stale redirect UI from processVideoDetails', () => {
		const src = scriptSource()
		const processVideoDetails = extractFunction(src, 'processVideoDetails')

		function runProcess(details, { blocked = ['chB'], list = [] } = {}) {
			const events = []
			new Function(
				'decideRedirectAction',
				'getVideoId',
				'isChannelBlocked',
				'isChannelInList',
				'consumeSkipOnce',
				'removeRedirectButton',
				'injectRedirectButton',
				'redirectToMusic',
				'log',
				'warn',
				`
				${processVideoDetails}
				const details = ${JSON.stringify(details)}
				processVideoDetails('vid2', details)
				`
			)(
				decideRedirectAction,
				() => 'vid2',
				(id) => blocked.includes(id),
				(id) => list.includes(id),
				() => false,
				() => events.push('removeRedirectButton'),
				(context) => events.push(`inject:${context.category}:${context.channelId}`),
				(videoId) => events.push(`redirect:${videoId}`),
				() => {},
				() => events.push('warn')
			)
			return events
		}

		assert.deepEqual(
			runProcess({ category: 'Gaming', channelId: 'chB', channelName: 'Blocked Channel' }),
			['removeRedirectButton']
		)
		// Partial response: the channel is known and blocked even before category arrives.
		assert.deepEqual(
			runProcess({ category: null, channelId: 'chB', channelName: 'Blocked Channel' }),
			['removeRedirectButton']
		)
		// Blocklist wins over the auto-redirect list.
		assert.deepEqual(
			runProcess(
				{ category: 'Music', channelId: 'chB', channelName: 'Blocked Channel' },
				{ list: ['chB'] }
			),
			['removeRedirectButton']
		)
		// Ordinary channel still gets the manual button.
		assert.deepEqual(
			runProcess({ category: 'Gaming', channelId: 'ch9', channelName: 'Other Channel' }),
			['inject:Gaming:ch9']
		)
	})
})
