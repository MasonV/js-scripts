// Tests for the PURE LOGIC section of humble-steam-links.user.js.
// The section's source, and STEAM_KEY_RE from the generated steam-redeem
// block, are sliced out of the userscript and evaluated as-is, so these
// tests can't drift from the shipped code.
//
//   node --test humble-steam-links/logic.test.js

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

function loadLogic() {
    const src = fs.readFileSync(path.join(__dirname, 'humble-steam-links.user.js'), 'utf8')

    const reLine = src.split('\n').find(line => /^\s*const STEAM_KEY_RE = /.test(line))
    assert.ok(reLine, 'STEAM_KEY_RE not found — is the steam-redeem block synced?')

    const start = src.indexOf('//  PURE LOGIC')
    assert.ok(start > 0, 'PURE LOGIC section not found')
    const bodyStart = src.indexOf('\n', src.indexOf('// ═', start)) + 1
    const end = src.indexOf('// ═', bodyStart)
    const body = src.slice(bodyStart, end)

    const names = ['STEAM_WEB_REDEEM_BASE', 'extractSteamKey', 'steamWebRedeemUrl', 'classifyKeyfield', 'isSteamRow']
    // eslint-disable-next-line no-new-func
    return new Function(`${reLine}\n${body}\nreturn { ${names.join(', ')} }`)()
}

const L = loadLogic()

test('steamWebRedeemUrl builds the prefilled https redeem page', () => {
    assert.equal(
        L.steamWebRedeemUrl('AAAAA-BBBBB-CCCCC'),
        'https://store.steampowered.com/account/registerkey?key=AAAAA-BBBBB-CCCCC',
    )
})

test('steamWebRedeemUrl accepts 5-group keys, whitespace and lower case', () => {
    assert.equal(
        L.steamWebRedeemUrl('  aaaaa-bbbbb-ccccc-ddddd-eeeee \n'),
        'https://store.steampowered.com/account/registerkey?key=AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
    )
})

test('steamWebRedeemUrl refuses anything that is not exactly one key', () => {
    for (const bad of [
        '',
        'not a key',
        'AAAAA-BBBBB',
        'Key: AAAAA-BBBBB-CCCCC',
        'AAAAA-BBBBB-CCCCC&foo=bar',
        'AAAAA-BBBBB-CCCCC-DDDDD',
        null,
        undefined,
        42,
    ]) {
        assert.equal(L.steamWebRedeemUrl(bad), null, `expected null for ${JSON.stringify(bad)}`)
    }
})

test('extractSteamKey finds a key inside surrounding text', () => {
    assert.equal(L.extractSteamKey('Your key:\n  ABCDE-12345-FGHIJ  (copy)'), 'ABCDE-12345-FGHIJ')
    assert.equal(L.extractSteamKey('Reveal your Steam key'), null)
    assert.equal(L.extractSteamKey(undefined), null)
})

test('extractSteamKey rejects keys glued to other characters', () => {
    assert.equal(L.extractSteamKey('XAAAAA-BBBBB-CCCCC'), null)
    assert.equal(L.extractSteamKey('AAAAA-BBBBB-CCCCC_'), null)
})

test('classifyKeyfield: a visible key is revealed', () => {
    assert.equal(L.classifyKeyfield({ text: 'AAAAA-BBBBB-CCCCC', classes: 'keyfield redeemed' }), 'revealed')
})

test('classifyKeyfield: a reveal prompt is hidden', () => {
    assert.equal(L.classifyKeyfield({ text: 'Reveal your Steam key', classes: 'keyfield enabled' }), 'hidden')
    assert.equal(L.classifyKeyfield({ text: '', classes: 'keyfield enabled' }), 'hidden')
    assert.equal(L.classifyKeyfield({ text: 'Click to reveal', classes: 'keyfield' }), 'hidden')
})

test('classifyKeyfield: non-Steam keys and other states are left alone', () => {
    assert.equal(L.classifyKeyfield({ text: 'GOG-ABCDEFGHIJKLMNOP', classes: 'keyfield redeemed' }), 'other')
    assert.equal(L.classifyKeyfield({ text: 'Redeemed', classes: 'keyfield redeemed' }), 'other')
    assert.equal(L.classifyKeyfield({}), 'other')
})

test('isSteamRow spots Steam by text or by platform icon class', () => {
    assert.equal(L.isSteamRow({ text: 'Some Game  Steam  Reveal', classes: '' }), true)
    assert.equal(L.isSteamRow({ text: 'Some Game', classes: 'platform hb hb-steam' }), true)
    assert.equal(L.isSteamRow({ text: 'Some Game', classes: 'icon steam' }), true)
})

test('isSteamRow does not match other platforms or lookalike words', () => {
    assert.equal(L.isSteamRow({ text: 'Some Game  GOG.com', classes: 'hb-gog' }), false)
    assert.equal(L.isSteamRow({ text: 'Steamworld Dig', classes: 'steamworld-cover' }), false)
    assert.equal(L.isSteamRow({}), false)
})
