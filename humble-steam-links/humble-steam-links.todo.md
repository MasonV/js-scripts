# humble-steam-links — to do

## Check against a live Humble page (v0.1.0 was written without one)

- [ ] `.keyfield` is the key widget on both `/downloads?key=…` and `/home/keys`
- [ ] Unrevealed fields carry class `enabled` and/or text containing "Reveal"; revealed ones carry `redeemed`
- [ ] The row container is `.key-redeemer` (order page) or `tr` (Keys tab), and contains a Steam marker (`hb-steam` icon or the word "Steam") so the reveal button shows up
- [ ] Clicking the field (or the button inside it) reveals the key; note any confirmation modal
- [ ] Game name comes out right (`h4` / `.game-name` / `.heading-text`)
- [ ] Humble Choice monthly pages (`/membership/…`): does the "Get game on Steam" flow use `.keyfield`? If so, add an `@match`

## Ideas

- [ ] Copy-key button next to the link, for when Steam's page is not what you want
- [ ] Optional rolling-hour activation counter like fanatical-autoclaim
