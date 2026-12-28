// Tests for the PURE LOGIC section of prime-video-filter.user.js.
// The section's source is sliced out of the userscript and evaluated as-is,
// so these tests can't drift from the shipped code.
//
//   node --test prime-video-filter/logic.test.js

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const DAY = 24 * 60 * 60 * 1000
const RATING_TTL_MS = 14 * DAY
const NO_RATING_TTL_MS = 2 * DAY

function loadPureLogic() {
	const src = fs.readFileSync(path.join(__dirname, 'prime-video-filter.user.js'), 'utf8')
	const start = src.indexOf('//  PURE LOGIC')
	assert.ok(start > 0, 'PURE LOGIC section not found')
	const bodyStart = src.indexOf('\n', src.indexOf('// ═', start)) + 1
	const end = src.indexOf('// ═', bodyStart)
	const body = src.slice(bodyStart, end)
	const names = [
		'extractImdbRating',
		'findImdbRatingInHtml',
		'classifyEntitlement',
		'entitlementFromAttr',
		'progressFromAria',
		'progressFromWidth',
		'hideReason',
		'isRatingFresh',
		'detailKey',
		'classifyRatingPage',
		'formatRating',
		'roundTo',
		'parseRetryAfterMs',
		'computeRatingBackoffMs',
		'pruneRatingTimestamps',
		'computeRatingRateWaitMs',
		'recordRatingFailure',
	]
	// eslint-disable-next-line no-new-func
	return new Function(
		'RATING_TTL_MS',
		'NO_RATING_TTL_MS',
		`${body}\nreturn { ${names.join(', ')} }`
	)(RATING_TTL_MS, NO_RATING_TTL_MS)
}

const L = loadPureLogic()

// Saved snippets standing in for the HTTP 200 pages Amazon serves instead of
// a title detail page. The exact markers still need a live capture (see the
// script's TODO); each one here pins a marker the classifier relies on.
const CAPTCHA_PAGE_HTML =
	'<!doctype html><html><head><title>Robot Check</title></head><body>' +
	'<form method="get" action="/errors/validateCaptcha" name="captcha-form">' +
	'<input id="captchacharacters" name="field-keywords" type="text">' +
	'</form>' +
	'<p>To discuss automated access to Amazon data please contact api-services-support@amazon.com.</p>' +
	'</body></html>'

const SIGNIN_PAGE_HTML =
	'<html><body><form name="signIn" action="/ap/signin">' +
	'<input type="email" name="email"></form></body></html>'

const DETAIL_PAGE_HTML =
	'<html><body><script>window.__DATA__={"imdbRating":8.1}</script>' +
	'<a href="/ap/signin">Sign in</a></body></html>'

const ALL_ON = {
	enabled: true,
	hideNotIncluded: true,
	hideWatched: true,
	watchedPct: 90,
	hideLowRated: true,
	minRating: 7,
	hideUnrated: false,
}
const UNKNOWN = { entitlement: null, progress: null, rating: null, ratingSettled: false }

test('extractImdbRating reads badge text', () => {
	assert.equal(L.extractImdbRating('IMDb 7.4'), 7.4)
	assert.equal(L.extractImdbRating('IMDb rating 8'), 8)
	assert.equal(L.extractImdbRating('IMDb: 10'), 10)
	assert.equal(L.extractImdbRating('2023 · IMDb 6.1 · 2 h 10 min'), 6.1)
})

test('extractImdbRating reads HTML and JSON', () => {
	assert.equal(L.extractImdbRating('<span>IMDb</span><span>&nbsp;5.9</span>'), 5.9)
	assert.equal(L.extractImdbRating('{"title":"X","imdbRating":7.2,"year":2020}'), 7.2)
	assert.equal(L.extractImdbRating('{"imdbRating":"6.8"}'), 6.8)
})

test('extractImdbRating refuses non-ratings', () => {
	assert.equal(L.extractImdbRating(''), null)
	assert.equal(L.extractImdbRating(null), null)
	assert.equal(L.extractImdbRating('Rated 7.4 by critics'), null)
	assert.equal(L.extractImdbRating('IMDb 0'), null)
	assert.equal(L.extractImdbRating('IMDb 2019'), null)
	assert.equal(L.extractImdbRating('IMDb 11'), null)
})

test('findImdbRatingInHtml finds the badge in a large page', () => {
	const pad = '<div>' + 'x'.repeat(200000) + '</div>'
	const badge = '<span data-automation-id="imdb-rating-badge">IMDb 8.1</span>'
	assert.equal(L.findImdbRatingInHtml(pad + badge + pad), 8.1)
	assert.equal(L.findImdbRatingInHtml(pad + '<span>IMDb</span> <span>6.4</span>' + pad), 6.4)
	assert.equal(L.findImdbRatingInHtml('<script>{"imdbRating":7.3}</script>' + pad), 7.3)
	// A mention without a score doesn't stop the search.
	assert.equal(L.findImdbRatingInHtml('<a>See on IMDb</a>' + pad + badge), 8.1)
	assert.equal(L.findImdbRatingInHtml(pad), null)
	assert.equal(L.findImdbRatingInHtml(null), null)
})

test('classifyEntitlement: included wins over paid upsells', () => {
	assert.equal(L.classifyEntitlement('Included with Prime'), 'included')
	assert.equal(L.classifyEntitlement('Included with your Amazon Prime membership'), 'included')
	assert.equal(L.classifyEntitlement('Included with Prime | Buy 4K $19.99'), 'included')
	assert.equal(L.classifyEntitlement('Watch with Prime'), 'included')
})

test('classifyEntitlement: rent, buy, channels and trials are paid', () => {
	assert.equal(L.classifyEntitlement('Rent or buy'), 'paid')
	assert.equal(L.classifyEntitlement('Available to rent'), 'paid')
	assert.equal(L.classifyEntitlement('Rent HD $3.99'), 'paid')
	assert.equal(L.classifyEntitlement('Subscribe'), 'paid')
	assert.equal(L.classifyEntitlement('Watch with a free trial'), 'paid')
	assert.equal(L.classifyEntitlement('Add Paramount+ to Prime'), 'paid')
	assert.equal(L.classifyEntitlement('Not included with your Prime'), 'paid')
})

test('classifyEntitlement: non-dollar storefront prices are paid', () => {
	assert.equal(L.classifyEntitlement('Rent £3.49'), 'paid')
	assert.equal(L.classifyEntitlement('Buy €9.99'), 'paid')
	assert.equal(L.classifyEntitlement('Rent ₹149'), 'paid')
	assert.equal(L.classifyEntitlement('Buy ¥1,200'), 'paid')
	assert.equal(L.classifyEntitlement('Rent CA$4.99'), 'paid')
	assert.equal(L.classifyEntitlement('Buy GBP 7.99'), 'paid')
	assert.equal(L.classifyEntitlement('Rent kr 49'), 'paid')
	assert.equal(L.classifyEntitlement('Rent 3,49'), 'paid')
})

test('classifyEntitlement: titles alone are not labels', () => {
	assert.equal(L.classifyEntitlement('Rent'), null)
	assert.equal(L.classifyEntitlement('Rent (2005)'), null)
	assert.equal(L.classifyEntitlement('Buy Now'), null)
	assert.equal(L.classifyEntitlement('Rent-a-Pal'), null)
	assert.equal(L.classifyEntitlement('The Subscriber'), null)
	assert.equal(L.classifyEntitlement(''), null)
	assert.equal(L.classifyEntitlement(undefined), null)
})

test('entitlementFromAttr', () => {
	assert.equal(L.entitlementFromAttr('Entitled'), 'included')
	assert.equal(L.entitlementFromAttr(' entitled '), 'included')
	assert.equal(L.entitlementFromAttr('Unentitled'), 'paid')
	assert.equal(L.entitlementFromAttr('EntitledToChannel'), 'paid')
	assert.equal(L.entitlementFromAttr(null), null)
	assert.equal(L.entitlementFromAttr(''), null)
})

test('progressFromAria handles 0–100, 0–1 and junk', () => {
	assert.equal(L.progressFromAria('45', '100'), 45)
	assert.equal(L.progressFromAria('0.95', '1'), 95)
	assert.equal(L.progressFromAria('60', null), 60)
	assert.equal(L.progressFromAria('150', '100'), 100)
	assert.equal(L.progressFromAria(null, '100'), null)
	assert.equal(L.progressFromAria('', '100'), null)
	assert.equal(L.progressFromAria('50', '0'), null)
})

test('progressFromWidth', () => {
	assert.equal(L.progressFromWidth('73%'), 73)
	assert.equal(L.progressFromWidth(' 73.5% '), 73.5)
	assert.equal(L.progressFromWidth('120px'), null)
	assert.equal(L.progressFromWidth(''), null)
})

test('hideReason: unknown facts never hide', () => {
	assert.equal(L.hideReason(UNKNOWN, ALL_ON), null)
})

test('hideReason: paused or filter off keeps everything', () => {
	const paid = { ...UNKNOWN, entitlement: 'paid' }
	assert.equal(L.hideReason(paid, { ...ALL_ON, enabled: false }), null)
	assert.equal(L.hideReason(paid, { ...ALL_ON, hideNotIncluded: false }), null)
	assert.equal(L.hideReason(paid, ALL_ON), 'not-included')
	assert.equal(L.hideReason({ ...UNKNOWN, entitlement: 'included' }, ALL_ON), null)
})

test('hideReason: watched threshold is inclusive', () => {
	assert.equal(L.hideReason({ ...UNKNOWN, progress: 89.9 }, ALL_ON), null)
	assert.equal(L.hideReason({ ...UNKNOWN, progress: 90 }, ALL_ON), 'watched')
	assert.equal(L.hideReason({ ...UNKNOWN, progress: 100 }, { ...ALL_ON, hideWatched: false }), null)
})

test('hideReason: rating threshold keeps the threshold itself', () => {
	assert.equal(L.hideReason({ ...UNKNOWN, rating: 6.9, ratingSettled: true }, ALL_ON), 'low-rated')
	assert.equal(L.hideReason({ ...UNKNOWN, rating: 7, ratingSettled: true }, ALL_ON), null)
})

test('hideReason: unrated hides only when asked and only once settled', () => {
	const pending = { ...UNKNOWN, ratingSettled: false }
	const none = { ...UNKNOWN, ratingSettled: true }
	assert.equal(L.hideReason(none, ALL_ON), null)
	assert.equal(L.hideReason(pending, { ...ALL_ON, hideUnrated: true }), null)
	assert.equal(L.hideReason(none, { ...ALL_ON, hideUnrated: true }), 'unrated')
})

test('hideReason: failed or halted lookups stay unknown, not unrated', () => {
	// readRating reports failed, halted and keyless lookups as unsettled, so
	// they must never reach the confirmed-unrated branch.
	const unknown = { ...UNKNOWN, rating: null, ratingSettled: false }
	const ON = { ...ALL_ON, hideUnrated: true }
	assert.equal(L.hideReason(unknown, ON), null)
	assert.equal(L.hideReason({ ...unknown, ratingSettled: true }, ON), 'unrated')
})

test('isRatingFresh: misses expire sooner than hits', () => {
	const now = 100 * DAY
	assert.equal(L.isRatingFresh({ r: 7, t: now - 10 * DAY }, now), true)
	assert.equal(L.isRatingFresh({ r: 7, t: now - 15 * DAY }, now), false)
	assert.equal(L.isRatingFresh({ r: null, t: now - 1 * DAY }, now), true)
	assert.equal(L.isRatingFresh({ r: null, t: now - 3 * DAY }, now), false)
	assert.equal(L.isRatingFresh(undefined, now), false)
	assert.equal(L.isRatingFresh({ r: 7 }, now), false)
})

test('detailKey', () => {
	assert.equal(L.detailKey('https://www.primevideo.com/detail/0ABCDEF123/ref=atv_hm_x'), '0ABCDEF123')
	assert.equal(L.detailKey('/gp/video/detail/B0XYZ12345?autoplay=0'), 'B0XYZ12345')
	assert.equal(L.detailKey('https://www.primevideo.com/storefront'), null)
	assert.equal(L.detailKey(null), null)
})

test('classifyRatingPage flags robot-check pages by URL or body', () => {
	// Redirected to Amazon's CAPTCHA page.
	assert.equal(
		L.classifyRatingPage(
			'https://www.amazon.com/errors/validateCaptcha?amzn=abc&amzn-r=detail',
			'<html></html>'
		),
		'captcha'
	)
	// A 200 challenge served under the detail URL is caught by its body.
	assert.equal(
		L.classifyRatingPage('https://www.primevideo.com/detail/0ABCDEF123', CAPTCHA_PAGE_HTML),
		'captcha'
	)
	// Each body marker stands on its own.
	assert.equal(
		L.classifyRatingPage(
			'https://www.primevideo.com/detail/0ABCDEF123',
			'<form action="/errors/validateCaptcha"></form>'
		),
		'captcha'
	)
	assert.equal(
		L.classifyRatingPage(
			'https://www.primevideo.com/detail/0ABCDEF123',
			'<p>Contact api-services-support@amazon.com</p>'
		),
		'captcha'
	)
	assert.equal(
		L.classifyRatingPage(
			'https://www.primevideo.com/detail/0ABCDEF123',
			'<input id="captchacharacters" name="field-keywords">'
		),
		'captcha'
	)
})

test('classifyRatingPage flags sign-in redirects and passes detail pages', () => {
	assert.equal(
		L.classifyRatingPage(
			'https://www.amazon.com/ap/signin?openid.return_to=https%3A%2F%2Fwww.primevideo.com%2Fdetail%2F0A',
			SIGNIN_PAGE_HTML
		),
		'signin'
	)
	assert.equal(
		L.classifyRatingPage('https://www.primevideo.com/detail/0ABCDEF123', DETAIL_PAGE_HTML),
		'detail'
	)
	// A sign-in link in the detail page's own markup is not a sign-in response.
	assert.equal(
		L.classifyRatingPage('https://www.primevideo.com/detail/0ABCDEF123', SIGNIN_PAGE_HTML),
		'detail'
	)
	// A /ap/signin mention in a query value doesn't make it a sign-in redirect.
	assert.equal(
		L.classifyRatingPage('https://www.primevideo.com/detail/0A?next=/ap/signin', DETAIL_PAGE_HTML),
		'detail'
	)
	assert.equal(L.classifyRatingPage('', ''), 'detail')
	assert.equal(L.classifyRatingPage(null, null), 'detail')
})

test('formatRating and roundTo', () => {
	assert.equal(L.formatRating(7), '7.0')
	assert.equal(L.roundTo(7.04, 0.1), 7)
	assert.equal(L.roundTo(6.9, 0.1), 6.9)
	// A title rated exactly at the threshold must survive it.
	const at = { ...UNKNOWN, rating: 6.9, ratingSettled: true }
	assert.equal(L.hideReason(at, { ...ALL_ON, minRating: L.roundTo(6.9, 0.1) }), null)
})

test('parseRetryAfterMs parses seconds and HTTP dates', () => {
	const now = Date.parse('2026-11-15T12:00:00Z')
	assert.equal(L.parseRetryAfterMs(null, now), 0)
	assert.equal(L.parseRetryAfterMs('', now), 0)
	assert.equal(L.parseRetryAfterMs('5', now), 5000)
	assert.equal(L.parseRetryAfterMs('1.5', now), 1500)
	assert.equal(L.parseRetryAfterMs('Sun, 15 Nov 2026 12:00:08 GMT', now), 8000)
	assert.equal(L.parseRetryAfterMs('Sun, 15 Nov 2026 11:59:50 GMT', now), 0)
})

test('computeRatingBackoffMs applies exponential backoff and honours Retry-After', () => {
	assert.equal(L.computeRatingBackoffMs(100, 0, 0, 10000), 100)
	assert.equal(L.computeRatingBackoffMs(100, 1, 0, 10000), 200)
	assert.equal(L.computeRatingBackoffMs(100, 2, 0, 10000), 400)
	assert.equal(L.computeRatingBackoffMs(100, 8, 0, 10000), 10000)
	assert.equal(L.computeRatingBackoffMs(100, 1, 6000, 10000), 6000)
})

test('pruneRatingTimestamps & computeRatingRateWaitMs enforce 60/min rate cap', () => {
	const now = 100_000
	const stamps = [10_000, 39_999, 40_000, 40_001, 99_500]
	assert.deepEqual(L.pruneRatingTimestamps(stamps, now, 60_000), [40_001, 99_500])

	const under = Array.from({ length: 59 }, (_, i) => now - i * 500)
	assert.equal(L.computeRatingRateWaitMs(under, now, 60, 60_000), 0)

	const atCap = Array.from({ length: 60 }, (_, i) => 60_000 + i * 500)
	assert.equal(L.computeRatingRateWaitMs(atCap, now, 60, 60_000), 20_000)
})

test('recordRatingFailure halts at threshold and ignores subsequent concurrent failures', () => {
	const f1 = L.recordRatingFailure(0, null, new Error('HTTP 503'), 3, 100, 10000)
	assert.deepEqual(f1, {
		ignored: false,
		consecutiveFailures: 1,
		haltedReason: null,
		justHalted: false,
		immediate: false,
		delayMs: 200,
	})

	const f2 = L.recordRatingFailure(
		f1.consecutiveFailures,
		f1.haltedReason,
		new Error('HTTP 503'),
		3,
		100,
		10000
	)
	assert.deepEqual(f2, {
		ignored: false,
		consecutiveFailures: 2,
		haltedReason: null,
		justHalted: false,
		immediate: false,
		delayMs: 400,
	})

	const f3 = L.recordRatingFailure(
		f2.consecutiveFailures,
		f2.haltedReason,
		new Error('HTTP 503'),
		3,
		100,
		10000
	)
	assert.deepEqual(f3, {
		ignored: false,
		consecutiveFailures: 3,
		haltedReason: 'HTTP 503',
		justHalted: true,
		immediate: false,
		delayMs: 800,
	})

	// 4th concurrent in-flight failure after halt must be ignored: does not increment
	// consecutiveFailures past 3, overwrite haltedReason, or re-trigger justHalted.
	const f4 = L.recordRatingFailure(
		f3.consecutiveFailures,
		f3.haltedReason,
		new Error('HTTP 500'),
		3,
		100,
		10000
	)
	assert.deepEqual(f4, {
		ignored: true,
		consecutiveFailures: 3,
		haltedReason: 'HTTP 503',
		justHalted: false,
		immediate: false,
		delayMs: 0,
	})
})

test('recordRatingFailure halts immediately on a bot challenge', () => {
	const err = new Error('Amazon robot check (CAPTCHA) page')
	err.haltImmediately = true
	const outcome = L.recordRatingFailure(0, null, err, 3, 100, 10000)
	assert.deepEqual(outcome, {
		ignored: false,
		consecutiveFailures: 1,
		haltedReason: 'Amazon robot check (CAPTCHA) page',
		justHalted: true,
		immediate: true,
		delayMs: 0,
	})

	// A later concurrent challenge after the halt is ignored, not re-halted.
	const after = L.recordRatingFailure(
		outcome.consecutiveFailures,
		outcome.haltedReason,
		err,
		3,
		100,
		10000
	)
	assert.equal(after.ignored, true)
	assert.equal(after.justHalted, false)
})
