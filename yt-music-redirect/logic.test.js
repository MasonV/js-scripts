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
			parsePlayerResponseFromHtml,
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
	parsePlayerResponseFromHtml,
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

describe('parsePlayerResponseFromHtml', () => {	test('parses category, channelId, and author from watch page HTML', () => {
		const html = '<script>var ytInitialPlayerResponse = {"videoDetails":{"channelId":"UC123","author":"Synth Artist"},"microformat":{"playerMicroformatRenderer":{"category":"Music"}}};</script>'
		assert.deepEqual(parsePlayerResponseFromHtml(html), {
			category: 'Music',
			channelId: 'UC123',
			channelName: 'Synth Artist',
		})
	})

	test('returns nulls when fields are absent', () => {
		assert.deepEqual(parsePlayerResponseFromHtml('<html></html>'), {
			category: null,
			channelId: null,
			channelName: null,
		})
		assert.deepEqual(parsePlayerResponseFromHtml(null), {
			category: null,
			channelId: null,
			channelName: null,
		})
	})

	test('decodes JSON string escapes in category and author', () => {
		const html =
			'<script>{"videoDetails":{"channelId":"UC1","author":"Florence \\u0026 The Machine"},"microformat":{"playerMicroformatRenderer":{"category":"Music \\u0026 Lyrics"}}}</script>'
		assert.deepEqual(parsePlayerResponseFromHtml(html), {
			category: 'Music & Lyrics',
			channelId: 'UC1',
			channelName: 'Florence & The Machine',
		})
	})

	test('does not truncate at escaped quotes', () => {
		const html = '<script>{"videoDetails":{"channelId":"UC2","author":"Say \\"Hi\\"","category":"Gaming"}}</script>'
		assert.deepEqual(parsePlayerResponseFromHtml(html), {
			category: 'Gaming',
			channelId: 'UC2',
			channelName: 'Say "Hi"',
		})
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
