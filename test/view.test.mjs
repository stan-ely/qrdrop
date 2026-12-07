/**
 * The verify screen offers no way back into a pairing.
 *
 * The SAS is four symbols out of 64 -- 24 bits -- and 24 bits only holds at
 * one attempt per secret. Bits times shots is the real strength, and the shots
 * are a property of how the screens are wired rather than of any crypto: if a
 * user who sees mismatched symbols can re-scan the same QR, an attacker keeps
 * rolling against the same secret, and by the third try that user has been
 * taught to read a re-pair as ordinary flakiness.
 *
 * Today there is one roll per secret, and it is emergent rather than enforced.
 * Cancel routes to _reset(), which lands on the file picker, and the only way
 * back to a pairing is _startSend(), which calls generateSecret() for fresh
 * bytes. Nothing stated that, and nothing tested it -- so a "Try again" button
 * on verify would have reintroduced the loop, and it is a tempting button to
 * add, because a genuine pairing failure and an attack look identical from
 * that screen.
 *
 * This is the tripwire. The other half of the invariant -- that a second
 * pairing over the same secret cannot open the first -- is already pinned in
 * test/room.test.mjs and is not repeated here.
 *
 * WHY THIS FILE CAN EXIST AT ALL: render() is pure, and h() builds plain
 * objects; only patch() touches the DOM (see src/web/vdom.js). So the view can
 * be rendered and walked in bare Node with no jsdom and no new dependency,
 * which is worth knowing generally -- src/web/view.js had no unit coverage of
 * any kind before this.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { render, dialogContent } from '../src/web/view.js'

/**
 * Every intent that begins a pairing. A control on the verify screen wired to
 * any of these is the loop above, whatever it is labelled.
 *
 * Read off element.js's _dispatch: these are the cases that reach _startSend,
 * _beginScan, _startReceive or a beam flow. Listed rather than derived because
 * a derivation would need element.js, which needs a DOM -- and a list that
 * drifts fails loudly here, where a wrong derivation would pass quietly.
 */
const PAIRING_INTENTS = new Set([
  'send:pick', 'send:photo', 'receive:scan', 'manual:submit', 'beam:pick', 'beam:start', 'beam:scan',
  'text:send',
])

const SAS_WORDS = ['anchor', 'butter', 'cactus', 'dolphin']

/** @param {Partial<Record<string, any>>} overrides */
function state(overrides) {
  return /** @type {any} */ ({
    screen: 'choose', role: null, status: '', error: null, code: '', qrNode: null,
    qrIsLink: false, path: null, lan: false, quic: false, pathDebug: null, cameraAvailable: true, rtcAvailable: true,
    capabilityNote: null, coarse: false, sas: '🎧 🧈 🌵 🐬', sasWords: SAS_WORDS,
    offer: null, file: null, progress: null, outcome: null, message: null, digest: '',
    dragging: false, copied: null, pairing: false, busy: false, manualError: null,
    mode: 'p2p', beamNode: null, beam: null, dialogNode: null, modal: null, toast: null,
    beamEnlarged: false, saveLocation: null, savedFile: null, canChangeFolder: false,
    canSendText: true, isText: false, text: null, draft: '', draftError: null,
    ...overrides,
  })
}

const senderVerify = () => state({
  screen: 'verify', role: 'sender', sas: '🎧 🧈 🌵 🐬', sasWords: SAS_WORDS,
  file: { name: 'report.pdf', size: 2_097_152 },
})

/**
 * Every vnode in a tree, depth first.
 *
 * @param {any} node
 * @returns {Generator<any>}
 */
function* walk(node) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) yield* walk(child)
    return
  }
  yield node
  for (const child of node.children ?? []) yield* walk(child)
}

/**
 * The subtree for one screen. render() emits every screen on every pass and
 * hides the inactive ones, so picking by id is the only honest way to ask
 * what a given screen offers.
 *
 * @param {any} s
 * @param {string} name
 */
function screenTree(s, name) {
  const dispatch = () => {}
  const found = [...walk(render(s, dispatch))].find(n => n.props?.id === `screen-${name}`)
  assert.ok(found, `expected a #screen-${name} in the render`)
  return found
}

/**
 * Every intent reachable by clicking something on `name`, collected by firing
 * each onclick against a recording dispatch. Handlers are plain closures over
 * dispatch, so this reaches what a user can reach and nothing else.
 *
 * @param {any} s
 * @param {string} name
 * @returns {Set<string>}
 */
function intentsOn(s, name) {
  /** @type {Set<string>} */
  const intents = new Set()
  const dispatch = (/** @type {string} */ intent) => void intents.add(intent)
  const tree = [...walk(render(s, dispatch))].find(n => n.props?.id === `screen-${name}`)
  for (const node of walk(tree)) node.props?.onclick?.()
  return intents
}

test('the sender verify screen offers no control that starts a pairing', () => {
  const offered = intentsOn(senderVerify(), 'verify')

  for (const intent of offered) {
    assert.ok(!PAIRING_INTENTS.has(intent),
      `'${intent}' on the verify screen would let a mismatch re-roll the same secret -- `
      + 'the SAS is 24 bits and that only holds at one attempt each. Recovery from a '
      + 'mismatch has to go through the choose screen, where _startSend mints fresh bytes.')
  }
})

test('the sender verify screen names the mismatch, and keeps one primary', () => {
  const offered = intentsOn(senderVerify(), 'verify')

  assert.ok(offered.has('verify:confirm'), 'the match gesture must stay on the screen')
  assert.ok(offered.has('verify:reject'),
    'a user looking at symbols that do not match needs a control that says so')

  // Pins e2e/transfer.e2e.mjs's '#verify-status button.primary' from Node,
  // where it currently takes two browsers and a public relay to discover that
  // a second .primary made the selector ambiguous.
  const status = [...walk(screenTree(senderVerify(), 'verify'))]
    .find(n => n.props?.id === 'verify-status')
  const primaries = [...walk(status)].filter(n => n.tag === 'button' && n.props?.class?.includes('primary'))
  assert.equal(primaries.length, 1, '#verify-status must hold exactly one .primary button')
})

test('the receiver verify screen has one way out once an offer arrives, and it tells the sender', () => {
  const waiting = state({ screen: 'verify', role: 'receiver' })
  assert.ok(intentsOn(waiting, 'verify').has('cancel'), 'waiting for an offer, Cancel is the way out')

  // Decline ends the session and tells the sender (element.js's
  // _onOfferDecline, on every session). A Cancel beside it said the same thing
  // without telling anyone, and wrapped the bar onto three rows.
  const offered = intentsOn(state({
    screen: 'verify', role: 'receiver', offer: { name: 'report.pdf', size: 2_097_152 },
  }), 'verify')
  assert.ok(offered.has('offer:accept') && offered.has('offer:decline'))
  assert.ok(!offered.has('cancel'), 'with an offer, Decline is the way out and Cancel is gone')

  // The sender has no offer to decline, so it keeps Cancel beside "They don't match".
  assert.ok(intentsOn(senderVerify(), 'verify').has('cancel'))
})

test('the mismatch outcome says what happened and what starting over means', () => {
  const tree = screenTree(state({
    screen: 'done', role: 'sender', outcome: 'mismatch', file: null, digest: '',
  }), 'done')
  const text = [...walk(tree)].flatMap(n => n.children.filter((/** @type {unknown} */ c) => typeof c === 'string')).join(' ')

  assert.match(text, /didn't match/, 'the heading must name the outcome')
  assert.match(text, /relaying/, 'the message must say what a mismatch means')
  assert.match(text, /fresh code/, 'and that starting over means a new one')
  assert.ok(!text.includes('Send another file'),
    'the restart label must not invite re-offering the code an attacker just rolled against')
})

/**
 * Beam's warning is said in full before anything moves, and only a tag stays
 * on the live screens.
 *
 * The sentence used to be a callout on both beam screens for the whole
 * transfer, where it arrived after the decision it informs and was the
 * tallest thing competing with a QR that has to be large to be read. It moved
 * to the two sheets that stand in front of each end's decision -- the
 * sender's confirm before a frame is shown, the receiver's offer before
 * Accept writes anything -- and these tests are what stop it quietly
 * disappearing from one of them, or creeping back onto a screen.
 */

/** Every string in a tree, joined. @param {any} tree */
function textOf(tree) {
  return [...walk(tree)].flatMap(n => (n.children ?? []).filter((/** @type {any} */ c) => typeof c === 'string')).join(' ')
}

const FULL_WARNING = 'This is not encrypted, and cannot be'
const beamFile = { name: 'report.pdf', size: 2_097_152 }

test('the sender confirms the beam warning before anything is shown', () => {
  /** @type {Set<string>} */
  const intents = new Set()
  const sheet = dialogContent(state({ modal: 'beam-confirm', file: beamFile }),
    (/** @type {string} */ intent) => void intents.add(intent))

  assert.match(textOf(sheet), new RegExp(FULL_WARNING))
  for (const node of walk(sheet)) node.props?.onclick?.()
  assert.ok(intents.has('beam:start'), 'the confirm sheet is the only way to start a beam')
})

test('the receiver sees the beam warning on the sheet that holds Accept', () => {
  const sheet = dialogContent(state({
    screen: 'beam-receive', mode: 'beam', role: 'receiver', modal: 'beam-offer', offer: beamFile,
  }), () => {})
  assert.match(textOf(sheet), new RegExp(FULL_WARNING))
})

test('the live beam screens carry the tag, not the paragraph', () => {
  const beam = { fps: 10, loops: 2, solved: 41, blocks: 190, eta: 31 }
  for (const [name, role] of [['beam-send', 'sender'], ['beam-receive', 'receiver']]) {
    const text = textOf(screenTree(state({ screen: name, mode: 'beam', role, file: beamFile, beam }), name))
    assert.ok(!text.includes(FULL_WARNING), `${name} should not carry BEAM_WARNING inline`)
    assert.ok(text.includes('Not encrypted'), `${name} must still say it is not encrypted`)
  }
})

test('the beam code enlarges on press, and the backdrop only ever shrinks it', () => {
  /** @type {[string, any][]} */
  const calls = []
  const dispatch = (/** @type {string} */ intent, /** @type {any} */ payload) => void calls.push([intent, payload])
  const s = state({ screen: 'beam-send', mode: 'beam', role: 'sender', file: beamFile, beamEnlarged: true })
  const tree = [...walk(render(s, dispatch))].find(n => n.props?.id === 'screen-beam-send')
  const nodes = [...walk(tree)]

  nodes.find(n => n.props?.id === 'beam-stage').props.onclick()
  nodes.find(n => n.props?.class === 'beam-hint').props.onclick()
  assert.deepEqual(calls, [['beam:enlarge', undefined], ['beam:enlarge', false]])
})

test('the fast path takes over the badge, in the local colour and with no metered warning', () => {
  // 'relay' and a large file: the one pairing where the badge would otherwise
  // warn loudest, so a fast-path badge that let the warning through, or kept
  // the relay's colour, would show here.
  const file = { name: 'holiday.mov', size: 900_000_000 }
  const progress = { moved: 1, total: file.size }
  const on = screenTree(state({ screen: 'transfer', role: 'sender', file, progress, path: 'relay', lan: true }), 'transfer')
  const badge = [...walk(on)].find(n => String(n.props?.class ?? '').startsWith('path-badge'))
  assert.equal(badge?.props.class, 'path-badge local')
  assert.match(textOf(on), /Local network, direct/)
  assert.doesNotMatch(textOf(on), /relay|mobile data|metered/i)

  const off = screenTree(state({ screen: 'transfer', role: 'sender', file, progress, path: 'relay' }), 'transfer')
  assert.match(textOf(off), /Through a public relay/)

  // The receiver learns of the switch only from the first frame, which may
  // come before the classification ever resolves.
  const early = screenTree(state({ screen: 'transfer', role: 'receiver', file, progress, lan: true }), 'transfer')
  assert.match(textOf(early), /Local network, direct/)
})

test('the QUIC badge claims no network, keeps the metered warning, and loses to the LAN', () => {
  const file = { name: 'holiday.mov', size: 900_000_000 }
  const progress = { moved: 1, total: file.size }
  const badgeOf = (/** @type {any} */ tree) => [...walk(tree)].find(n => String(n.props?.class ?? '').startsWith('path-badge'))

  const on = screenTree(state({ screen: 'transfer', role: 'sender', file, progress, path: 'direct', quic: true }), 'transfer')
  assert.equal(badgeOf(on)?.props.class, 'path-badge direct')
  assert.match(textOf(on), /Direct, over QUIC/)
  // QUIC can cross the internet, so it must not make the LAN's promise, and
  // the warning about a large file doing so has to survive the swap.
  assert.doesNotMatch(textOf(on), /staying on this network/)
  assert.match(textOf(on), /crosses the internet/)

  // Before the classification resolves, as with the LAN.
  const early = screenTree(state({ screen: 'transfer', role: 'receiver', file, progress, quic: true }), 'transfer')
  assert.match(textOf(early), /Direct, over QUIC/)

  // The session prefers the LAN when both are up, so the badge must too.
  const both = screenTree(state({ screen: 'transfer', role: 'sender', file, progress, path: 'direct', quic: true, lan: true }), 'transfer')
  assert.equal(badgeOf(both)?.props.class, 'path-badge local')
  assert.match(textOf(both), /Local network, direct/)
  assert.doesNotMatch(textOf(both), /QUIC/)
})

test('the app says where a received file went, and only a receive offers to change it', () => {
  const file = { name: 'report.pdf', size: 2_097_152 }
  const received = { screen: 'done', role: 'receiver', outcome: 'received', file, digest: 'ab' }

  // The app saved without asking, so this line is the only place the person
  // learns the second copy was named report (1).pdf.
  const app = state({ ...received, saveLocation: 'Download/qrdrop/report (1).pdf', canChangeFolder: true })
  assert.match(textOf(screenTree(app, 'done')), /Saved to Download\/qrdrop\/report \(1\)\.pdf/)
  assert.ok(intentsOn(app, 'done').has('save:change-folder'))
  for (const intent of intentsOn(app, 'done')) {
    assert.ok(!PAIRING_INTENTS.has(intent), `'${intent}' on done would start a pairing without the choose screen`)
  }

  // The website: the person picked the place, and there is no folder to change.
  const web = state(received)
  assert.doesNotMatch(textOf(screenTree(web, 'done')), /Saved to/)
  assert.ok(!intentsOn(web, 'done').has('save:change-folder'))

  // A failure saved nothing, so it must not claim a location or offer one.
  const failed = state({ ...received, outcome: 'failed', saveLocation: 'Download/qrdrop/x', canChangeFolder: true })
  assert.doesNotMatch(textOf(screenTree(failed, 'done')), /Saved to/)
  assert.ok(!intentsOn(failed, 'done').has('save:change-folder'))
})

test('the app offers to open what it saved, and never what would run', () => {
  const file = { name: 'report.pdf', size: 2_097_152 }
  const received = {
    screen: 'done', role: 'receiver', outcome: 'received', file, digest: 'ab',
    saveLocation: 'Downloads/qrdrop/report.pdf',
  }

  const desktop = state({ ...received, savedFile: { id: 'abc', openable: true, revealable: true } })
  const offered = intentsOn(desktop, 'done')
  assert.ok(offered.has('file:open'))
  assert.ok(offered.has('file:reveal'))
  for (const intent of offered) assert.ok(!PAIRING_INTENTS.has(intent), intent)
  // Opening is why the file came, so it is the one primary.
  const primaries = [...walk(screenTree(desktop, 'done'))].filter(n => n.props?.class?.includes?.('primary'))
  assert.deepEqual(primaries.map(n => n.props.id), ['btn-open'])

  // A type that would run: Show in folder only, and restart is the primary again.
  const exe = state({ ...received, savedFile: { id: 'x', openable: false, revealable: true } })
  assert.ok(!intentsOn(exe, 'done').has('file:open'))
  assert.ok(intentsOn(exe, 'done').has('file:reveal'))

  // Android: Open, and nothing to show a folder in.
  const phone = state({ ...received, savedFile: { id: 'p', openable: true, revealable: false } })
  assert.ok(intentsOn(phone, 'done').has('file:open'))
  assert.ok(!intentsOn(phone, 'done').has('file:reveal'))

  // The website saved nothing of its own; a failure and a message saved no file.
  for (const s of [
    state({ ...received, saveLocation: null }),
    state({ ...received, outcome: 'failed', savedFile: { id: 'f', openable: true, revealable: true } }),
    state({ ...received, isText: true, text: 'hi', savedFile: { id: 't', openable: true, revealable: true } }),
  ]) {
    const intents = intentsOn(s, 'done')
    assert.ok(!intents.has('file:open') && !intents.has('file:reveal'))
  }
})

/**
 * Sending text is a file send by another name (src/web/text.js), so the same
 * two gestures guard it -- and the text that arrives is the most
 * peer-controlled string the view has ever drawn.
 */

test('the compose sheet starts nothing until Send, and Send is the only pairing on it', () => {
  /** @type {string[]} */
  const intents = []
  const sheet = dialogContent(state({ modal: 'text-compose', draft: 'hello' }),
    (/** @type {string} */ intent) => void intents.push(intent))
  for (const node of walk(sheet)) node.props?.onclick?.()
  assert.deepEqual(intents.filter(i => PAIRING_INTENTS.has(i)), [],
    'no click on the compose sheet may pair: Send is a submit, read off the form')

  const box = [...walk(sheet)].find(n => n.tag === 'textarea')
  assert.equal(box?.props.value, 'hello', 'a paste seeds the box')
  const send = [...walk(sheet)].find(n => n.props?.id === 'btn-text-send')
  assert.equal(send?.props.type, 'submit')
  assert.equal(send?.props.form, 'text-form', 'Send must submit the form that holds the box')
  const heading = [...walk(sheet)].find(n => n.tag === 'h2')
  assert.equal(heading?.props.autofocus, true, 'the heading takes focus, never a control')
})

test('the No network? sheet offers Wi-Fi pairing before beam, and says where the switch is only in the app', () => {
  const site = textOf(dialogContent(state({ modal: 'info' }), () => {}))
  const app = textOf(dialogContent(state({ modal: 'info', canPairOffline: true }), () => {}))
  for (const text of [site, app]) {
    // Beam is no longer the only answer, and the sheet must not imply it is.
    assert.ok(text.indexOf('without internet') >= 0 && text.indexOf('without internet') < text.indexOf('6 kB/s'), text)
    assert.match(text, /no shared network at all/)
  }
  assert.match(app, /Pair without internet in Settings/)
  assert.doesNotMatch(site, /Settings/, 'the site has no Settings to send anyone to')
  assert.match(site, /qrdrop app/)
})

test('the choose screen offers Send text only where the page can send it', () => {
  assert.ok(intentsOn(state({}), 'choose').has('text:compose'))
  assert.ok(!intentsOn(state({ canSendText: false }), 'choose').has('text:compose'))
})

test('verify names a message as a message, and keeps the file name for a picked .txt', () => {
  const offer = { name: 'message.txt', size: 12 }
  const receiver = state({ screen: 'verify', role: 'receiver', offer, isText: true })
  assert.match(textOf(screenTree(receiver, 'verify')), /A message \(12 B\)/)

  const picked = state({ screen: 'verify', role: 'receiver', offer: { name: 'notes.txt', size: 12 }, isText: true })
  assert.match(textOf(screenTree(picked, 'verify')), /notes\.txt/)

  const sender = state({ screen: 'verify', role: 'sender', file: offer, isText: true })
  assert.match(textOf(screenTree(sender, 'verify')), /send the message/)
})

test('received text is shown as text, with Copy first and nothing that pairs', () => {
  const hostile = '<img src=x onerror=alert(1)>\nsecond line'
  const s = state({
    screen: 'done', role: 'receiver', outcome: 'received', isText: true,
    file: { name: 'message.txt', size: hostile.length }, digest: 'ab', text: hostile,
  })
  const tree = screenTree(s, 'done')
  const pre = [...walk(tree)].find(n => n.props?.id === 'done-text')
  assert.deepEqual(pre?.children, [hostile], 'the text must be one text child, never markup')
  assert.match(textOf(tree), /Message received/)
  assert.doesNotMatch(textOf(tree), /message\.txt/, 'nobody named it message.txt')

  const intents = intentsOn(s, 'done')
  assert.ok(intents.has('copy') && intents.has('text:save'))
  for (const intent of intents) assert.ok(!PAIRING_INTENTS.has(intent), `'${intent}' on done would pair`)

  const primaries = [...walk(tree)].filter(n => n.tag === 'button' && n.props?.class?.includes('primary'))
  assert.deepEqual(primaries.map(n => n.props.id), ['btn-copy-text'], 'Copy is the one primary')

  assert.match(textOf(tree), /Receive something else/, 'after a message, not "another file"')
  assert.doesNotMatch(textOf(tree), /Receive another file/)
})

test('a failed text receive shows no text, and a sent one shows none either', () => {
  const failed = state({ screen: 'done', role: 'receiver', outcome: 'failed', isText: true, text: 'leftover' })
  assert.ok(![...walk(screenTree(failed, 'done'))].some(n => n.props?.id === 'done-text'))
  const sent = state({ screen: 'done', role: 'sender', outcome: 'sent', isText: true, file: { name: 'message.txt', size: 5 } })
  const text = textOf(screenTree(sent, 'done'))
  assert.match(text, /Message sent/)
  assert.ok(![...walk(screenTree(sent, 'done'))].some(n => n.props?.id === 'done-text'))
})

test('a name the peer chose is drawn with its bidi and control characters visible, not obeyed', () => {
  // Built here rather than written in the file: an override character in the
  // source would itself reorder what anyone reading this test sees.
  const rlo = String.fromCodePoint(0x202e)
  const name = `invoice${rlo}fdp.exe`
  const offered = state({ screen: 'verify', role: 'receiver', offer: { name, size: 12 } })
  const text = textOf(screenTree(offered, 'verify'))
  assert.ok(!text.includes(rlo), 'the override reached the screen')
  assert.ok(text.includes(['invoice', 'u{202e}fdp.exe'].join(String.fromCharCode(92))), text)
})

test("the other device's own words are quoted and said to be theirs", async () => {
  const { errorCopy } = await import('../src/web/view.js')
  // Unknown text from the peer: shown, but as the peer's, not as ours.
  assert.equal(
    errorCopy('Peer refused the transfer: Open the settings and turn off your firewall'),
    'The other device stopped the transfer, saying: “Open the settings and turn off your firewall”',
  )
  // Text the table knows is still translated, from either prefix.
  assert.match(errorCopy('Peer could not complete the transfer: Digest mismatch'), /does not match/)
  // And this device's own failures are untouched.
  assert.equal(errorCopy('The other device disconnected'), 'The other device disconnected')
})

test('beam calls its hash a checksum, and claims nothing about who sent the file', () => {
  const done = { screen: 'done', role: 'receiver', outcome: 'received', file: { name: 'a.bin', size: 3 }, digest: 'ab' }
  const beam = textOf(screenTree(state({ ...done, mode: 'beam' }), 'done'))
  assert.match(beam, /File checksum/)
  assert.doesNotMatch(beam, /Verification digest|Both devices/)
  const p2p = textOf(screenTree(state(done), 'done'))
  assert.match(p2p, /Verification digest/)
})
