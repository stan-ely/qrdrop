/**
 * The `<qr-drop>` component's full stylesheet, as a JS string.
 *
 * A real `.css` import would be simpler, but constraint 3 rules it out:
 * `exports["./web"]` in package.json points a consumer straight at raw ESM,
 * with no bundler guaranteed to sit between `npm install` and a working
 * import. A `.css` import needs one; a template literal does not. This is
 * also why the stylesheet used to live inline inside src/web/element.js's
 * TEMPLATE -- moving it here just gets the ~250 lines of it out of a
 * behaviour file and into one whose only job is to be read as CSS.
 *
 * `tokensCSS(':host')` supplies every custom property this file reads
 * (`--sp-*`, `--r-*`, `--fs-*`, colours, shadows, focus ring) -- see
 * src/web/tokens.js for the palette and the contrast reasoning behind it.
 *
 * Class names below are a contract with src/web/view.js, which renders the
 * markup these rules target. Element ids (`#qr`, `#sas`, `#manual-code`, ...)
 * stay the e2e contract described in element.js; classes are free to be
 * whatever reads best, since nothing outside this component depends on them.
 */
import { tokensCSS, BREAKPOINT_WIDE, BREAKPOINT_SHORT, BREAKPOINT_FLAT } from './tokens.js'

/**
 * Core `.sheet` (dialog) CSS rules, extracted from src/web/styles.js and
 * site/styles.css so there is one definition, not two hand-kept copies.
 *
 * Used by both the component's shadow-DOM stylesheet and the site's main
 * stylesheet (injected at build time by scripts/build-site.mjs).
 *
 * @param {string} maxInlineSize The max-inline-size value; component uses
 *   '30rem' while the site uses 'var(--col)' for wider dialogs.
 * @returns {string}
 */
export function sheetCSS(maxInlineSize = '30rem') {
  return `
.sheet {
  max-inline-size: min(${maxInlineSize}, calc(100vw - var(--sp-6)));
  max-block-size: min(80dvh, calc(100dvh - var(--sp-6)));
  inline-size: 100%;
  margin: auto;
  padding: var(--sp-5);
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-1);
  overflow: hidden;
  flex-direction: column;
  gap: var(--sp-4);
  font: var(--fs-0)/var(--lh-body) var(--font-sans);
}

.sheet[open] { display: flex; }

.sheet::backdrop { background: rgb(0 0 0 / 0.45); }

/*
 * A sheet arrives and leaves; it does not appear.
 *
 * A dialog that blinks in over a screen reads as an interruption, and every
 * one of these is a step the person asked for (Details, Review file, a tap on
 * Type a message). So it fades and settles from slightly small on a mouse, and
 * on a finger rises from the bottom edge it is anchored to, below -- the
 * direction tells the eye where the sheet will go when it is dismissed, which
 * is also the direction the drag in sheet-gesture.js pulls it.
 *
 * Two pieces do the work and both are needed. @starting-style gives an opening
 * dialog a "before" to transition from, since it goes from display: none to
 * shown in one style change. And display and overlay are transitioned with
 * allow-discrete, which keeps a closing dialog rendered, and in the top layer,
 * for the length of its exit -- without them the exit is an instant cut and only
 * the entrance animates. An engine with neither (Firefox before 129 for
 * @starting-style) shows and hides the sheet as it always did, which is the
 * whole of the fallback. Reduced motion zeroes every duration at the foot of
 * the stylesheet, this one included.
 */
.sheet {
  opacity: 0;
  transform: scale(0.96);
  transition:
    opacity var(--dur-base) ease-out,
    transform var(--dur-slow) cubic-bezier(0.2, 0.8, 0.2, 1),
    display var(--dur-slow) allow-discrete,
    overlay var(--dur-slow) allow-discrete;
}
.sheet[open] { opacity: 1; transform: none; }
@starting-style {
  .sheet[open] { opacity: 0; transform: scale(0.96); }
}
.sheet::backdrop {
  opacity: 0;
  transition:
    opacity var(--dur-slow) ease-out,
    display var(--dur-slow) allow-discrete,
    overlay var(--dur-slow) allow-discrete;
}
.sheet[open]::backdrop { opacity: 1; }
@starting-style {
  .sheet[open]::backdrop { opacity: 0; }
}

/*
 * On a finger, a sheet comes up from the bottom.
 *
 * Not decoration. A centred dialog on a phone puts its buttons in the middle
 * of the screen, which is the part of a large phone a thumb reaches last --
 * and this component's sheets are where the beam Accept lives, so "hard to
 * reach" is the same failure the body/actions split exists to prevent, moved
 * into the one box that is exempt from the card's layout rules.
 *
 * margin-block-start: auto is what does it. The base rule sets margin: auto,
 * which centres on both axes; overriding only the block-start edge pushes it
 * down while leaving the inline centring alone, so this stays one declaration
 * rather than a repositioning that has to restate the horizontal case.
 *
 * The bottom corners go square because the sheet now meets the edge of the
 * screen, and a rounded corner against a screen edge reads as a rendering
 * fault rather than as a radius. env(safe-area-inset-bottom) keeps the last
 * control clear of the home indicator: a dialog is outside the flow that
 * site/styles.css's main padding covers, so it has to say this itself.
 *
 * pointer: coarse, not a width query, for the reason the block at the foot of
 * this file gives: a tablet is as wide as a laptop and still has a thumb.
 */
@media (pointer: coarse) {
  .sheet {
    max-inline-size: 100%;
    max-block-size: 85dvh;
    margin-block-start: auto;
    margin-block-end: 0;
    border-radius: var(--r-lg) var(--r-lg) 0 0;
    border-block-end: none;
    padding-block-end: calc(var(--sp-5) + env(safe-area-inset-bottom));
    /* Rises rather than scales: closed is off the bottom edge, so both the
     * entrance and the exit travel the one axis a finger dismisses it on. A
     * full translate needs no fade, and an opacity ramp on a sheet that is
     * still mostly off-screen only makes the backdrop look late. */
    opacity: 1;
    transform: translateY(100%);
    padding-block-start: var(--sp-6);
  }
  .sheet[open] { transform: none; }
  @starting-style {
    .sheet[open] { opacity: 1; transform: translateY(100%); }
  }
  /* The handle: the drawn half of the drag in sheet-gesture.js, whose handle
   * zone is the top 40px this sits in. Without it a drag-to-dismiss is a
   * gesture with no affordance, discoverable only by accident; with it the
   * sheet says what it is. Decoration to assistive tech, which has Escape and
   * every sheet's own buttons. padding-block-start above is what makes room. */
  .sheet::before {
    content: '';
    position: absolute;
    inset-block-start: var(--sp-2);
    inset-inline-start: 50%;
    inline-size: 2.25rem;
    block-size: 4px;
    margin-inline-start: -1.125rem;
    border-radius: 2px;
    background: var(--line-strong);
  }
}

/* Said here as well as at the foot of the component's stylesheet, because the
 * site's dialogs get this block and not that one. */
@media (prefers-reduced-motion: reduce) {
  .sheet, .sheet::backdrop { transition-duration: 0s; }
}
`
}

/**
 * Button ghost variant CSS rules, extracted so there is one definition for
 * both the component's buttons and the site's .chip element.
 *
 * Used by both the component's shadow-DOM stylesheet and the site's main
 * stylesheet (injected at build time by scripts/build-site.mjs).
 *
 * @returns {string}
 */
export function buttonCSS() {
  return `
.btn.ghost {
  border-color: transparent;
  background: none;
  color: var(--text);
  font-weight: 500;
}
.btn.ghost:hover { background: var(--surface-tonal); color: var(--text); }
`
}

export const STYLES = `
/*
 * The component fills the box it is given, and does NOT claim the viewport.
 *
 * \`block-size: 100%\` rather than \`100dvh\`, which is the obvious thing to
 * write and is wrong here: on the deployed site <qr-drop> is one row of a page
 * grid that also holds a heading and a footer (site/index.html), so a
 * component sized to the whole viewport would overflow it by exactly the
 * height of that chrome -- which is the bug this layout exists to fix,
 * reintroduced one level up. The page owns the viewport; the component owns
 * its row. site/styles.css is where \`100dvh\` is allowed to appear.
 *
 * It also degrades correctly for the embedding case package.json's
 * \`exports["./web"]\` exists to serve: \`height: 100%\` inside a parent of
 * auto height resolves to auto, so a consumer who drops <qr-drop> into an
 * ordinary flowing page gets a component the height of its content, exactly
 * as before. Nothing about this requires the host page to cooperate.
 *
 * min-block-size: 0 because this is itself a grid item on that page, and a
 * grid item refuses to shrink below its content without it -- the single most
 * common reason a "fixed height" layout silently keeps growing.
 *
 * A flex column rather than a grid with named rows, which was tried first and
 * does not survive contact with render(): the shadow root's children are all
 * eight screens, the dialog host (\`display: contents\`, so it lays out
 * nothing) and the toast (absolutely positioned, so it lays out nothing
 * either), of which seven screens are \`hidden\`. The number of laid-out
 * children is therefore exactly one, but it was 1, 2 or 3 when the step rail
 * and the error banner were still root children, and a three-row template
 * silently put the card in the wrong row whenever the rail was absent. Flex
 * asks nothing about how many children there are, which is why it survived
 * both of those elements moving.
 */
:host {
  all: initial;
  display: flex;
  flex-direction: column;
  block-size: 100%;
  min-block-size: 0;
  font: var(--fs-0)/var(--lh-body) var(--font-sans);
  -webkit-font-smoothing: antialiased;
  color: var(--text);
}

${tokensCSS(':host')}

*, *::before, *::after { box-sizing: border-box; }

/* ---- step rail: Connect · Verify · Transfer ----
 *
 * Three segments of a hairline along the card's top edge, and it is a hairline
 * rather than the row of labelled pills it used to be for one reason above the
 * rest: it costs no height at all.
 *
 * The labelled version sat OUTSIDE .card, as a sibling, and was hidden on the
 * choose screen and on both beam screens. So it appeared and disappeared during
 * ordinary use, and every appearance moved the card and everything in it down
 * by ~50px -- most visibly on the way into beam, where the whole layout jumped
 * as the sheet closed. A conditional element in the block flow cannot not do
 * that. This one is absolutely positioned inside the card, so it contributes
 * zero height whether it is there or not, and the jump is gone by construction
 * rather than by remembering to reserve a placeholder.
 *
 * The second reason is that it never survived being short of room. Under
 * BREAKPOINT_SHORT the rail collapsed to three 8px dots via \`font-size: 0\`,
 * which the comment beside it described as "the sr-only clip technique
 * preserving them for assistive tech" -- it is not that, it has no clip and no
 * overflow, and text at zero size is read by nothing. So on the viewport where
 * it mattered most the rail was three identical grey dots to a sighted user and
 * absent to everyone else. The labels here are genuinely clipped (view.js
 * passes SR_ONLY_STYLE), so they read the same at every size, and there is one
 * appearance instead of two.
 *
 * The inline inset is --r-lg, the card's own corner radius, because that is
 * exactly the distance the rounded corner curves away from the top edge -- a
 * 3px bar run to inset-inline: 0 pokes out past the curve at both ends.
 * Naming the radius rather than a literal keeps the two tied if it changes.
 *
 * Not rendered at all on the beam screens -- see stepRail() in view.js for why
 * inventing a middle step for a mode that has no handshake would be the UI
 * telling the same lie core/beam.js refuses to tell about encryption. That it
 * can simply be absent, with no layout consequence, is what makes keeping that
 * position free.
 */
.rail {
  position: absolute;
  inset-block-start: 0;
  inset-inline: var(--r-lg);
  display: flex;
  gap: 2px;
  block-size: 3px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.rail-seg {
  flex: 1 1 0;
  border-radius: var(--r-full);
  background: var(--line);
  transition: background var(--dur-slower) var(--ease-out);
}

/* The third time this note has had to be written in this codebase, after
 * .card[hidden] and .sheet[open]: the rule above sets an author \`display\`, and
 * an author \`display\` beats the UA stylesheet's [hidden] { display: none } on
 * specificity. Without this the beam screens -- which render the rail hidden
 * rather than absent, so its siblings keep their positions and the adopted
 * canvas survives -- would show a full step rail for a mode that has no steps. */
.rail[hidden] { display: none; }

/* Accent up to and including the current step, --line for the steps to come:
 * how far along, which is one of the two things the accent means. Done steps
 * used to be --ok beside an --accent current one, and green and terracotta side
 * by side on a card read as a status light -- a green that meant nothing yet,
 * on the screen before the one where green means the file arrived. */
.rail-seg.is-active, .rail-seg.is-done { background: var(--accent); }

/*
 * The live screen. Exactly one .card is ever laid out -- screen() renders all
 * eight and marks seven \`hidden\` -- so this is the component's flexible row,
 * and it is split into a body that may give up space and an action bar that
 * may not.
 *
 * That split is the whole fix. A beam receiver used to render its heading,
 * warning, camera, filename and two paragraphs of notes above Accept, in one
 * flat column, and on a phone Accept landed 99px past the bottom of the
 * screen: the tester read a camera with nothing under it as a failed scan and
 * put the phone down. Buttons are no longer laid out after content -- they are
 * laid out in a row content cannot reach, so "below the fold" stops being a
 * state this component can express.
 */
.card {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-block-size: 0;
  /* The containing block for .rail above, which is positioned against this
   * card's top edge rather than against the component. Anchoring it to :host
   * would put it above the card on the screens where the card is not the
   * component's full height. */
  position: relative;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-1);
  padding: var(--sp-6);
  gap: var(--sp-4);
}

/*
 * The entrance runs on the card's CONTENTS, not on the card.
 *
 * It used to be \`.card:not([hidden]) { animation: screen-in }\` with a keyframe
 * that only moved opacity, and between those two facts it animated the one
 * thing on screen that had not changed. The card is the same size, in the same
 * place, with the same border, on every screen -- it is the frame. What
 * actually changes is what is inside it, so that is what should arrive: a
 * short rise, settling, on the media block and the copy column.
 *
 * The selector still keys off :not([hidden]), so this matches on a screen
 * change and not on the progress ticks that re-render the same visible screen
 * ten times a second during a beam.
 */
.card:not([hidden]) > .card-body > .card-title,
.card:not([hidden]) > .card-body > .card-media,
.card:not([hidden]) > .card-body > .card-copy {
  animation: screen-in var(--dur-slower) var(--ease-out);
}

/*
 * Restores what \`display: flex\` above just broke.
 *
 * screen() renders all eight screens and marks seven \`hidden\`, and \`hidden\`
 * hides them by exactly one mechanism: \`[hidden] { display: none }\` in the UA
 * stylesheet. Any author \`display\` on the same element wins on specificity, so
 * the moment .card gained one, all eight screens laid themselves out in a
 * column -- a 4300px page inside a component that had just been told to be
 * exactly one viewport tall.
 *
 * This is the same edit that has to be made for \`<dialog>\` in
 * site/styles.css, and for the same reason. Anywhere a rule sets \`display\` on
 * something the platform hides with \`display: none\`, the hiding has to be
 * said again.
 */
.card[hidden] { display: none; }

/* The card body: the heading, the media slot and the copy slot, stacked. */
.card-body {
  flex: 1 1 auto;
  min-block-size: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-4);
}

/* flex: none: the question is the last thing on a screen to give up room. */
.card-title { flex: none; }

/*
 * The two screens whose media is the answer -- transfer's percentage and
 * done's outcome -- put the heading under it, as its caption.
 *
 * And the group stops filling the card. Everywhere else the media slot takes
 * the slack (see its grow factor below), which here would have the number
 * centred in a tall box and its caption at the box's foot, a third of a
 * screen from it. A percentage and an outcome have no shape to keep, so the
 * slot hugs them and the three pieces centre together. \`order\`, never a
 * different tree: see the heading's comment in view.js.
 */
.card-body.hero-first { justify-content: center; }
.card-body.hero-first > .card-media { flex: 0 1 auto; }
.card-body.hero-first > .card-title { order: 1; text-align: center; }
.card-body.hero-first > .card-copy { order: 2; align-items: center; text-align: center; }
.card-body.hero-first .path-badge { align-self: center; }
.card-body.hero-first .done-meta { justify-content: center; }

/* The two halves of a card body. .card-media holds the screen's one visual
 * thing -- QR, camera, SAS tiles -- and .card-copy everything else. They stack
 * at most sizes and sit side by side on a wide, short window; see the media
 * query further down. The slot exists in the markup at every size so that the
 * switch is a change of direction and nothing else.
 *
 * The scroll lives on .card-copy rather than on .card-body, or the two columns
 * would scroll as one and take the camera with them. */
/* flex-shrink: 4, so the media gives up space roughly four times as readily as
 * the words beside it. Equal shrink is the default and is wrong here: the two
 * had similar natural heights, so both gave up the same amount, and since the
 * copy is the half that can scroll it was the half that ended up scrolling --
 * a camera holding its full size above a clipped sentence. The media has a
 * floor it cannot pass (a QR below ~7rem stops being scannable, a viewfinder
 * below 8rem stops being aimable), so letting it yield first costs nothing
 * until that floor and buys the copy every pixel up to it. */
/*
 * min-block-size is the fix for the vertical twin of the reflow the
 * \`media: null\` comment in view.js's transfer() already records fixing
 * horizontally.
 *
 * The slot sizes to its content, and its contents across one run of the flow
 * are: a 16rem QR, a 1:1 camera frame, the SAS tiles at ~7rem, transfer's
 * progress bar at EIGHT PIXELS, and the outcome banner at ~5rem. So the copy
 * column's top edge -- the heading, the first thing read on every screen --
 * jumped several hundred pixels between verify, transfer and done, which is a
 * third of the way down the card and back in the space of two clicks. Nothing
 * was broken and everything moved, which is most of what "clunky" describes.
 *
 * A floor plus centring means the short blocks sit in a box the tall ones
 * already needed, so the heading holds still.
 *
 * 7rem IS NOT A ROUND NUMBER, IT IS .qr's OWN min-block-size. The floor has to
 * be the largest one the media already had, never larger: at 9rem, which was
 * the first guess, this rule stopped being free and started being a demand --
 * the QR could no longer shrink to the 7rem below which a phone camera stops
 * locking on, so it held 32px it used to give up and the send screen's copy
 * scrolled by 30px on a 390x844 phone. Which is the original bug, reintroduced
 * by the fix for the reflow. check-layout.mjs caught it; that is what it is
 * for. At 7rem nothing that was already tall gives up anything, and only the
 * short blocks -- the transfer meter, the outcome banner -- are lifted.
 *
 * \`min()\` against 20vh so the reserve still gives way first on a genuinely
 * short viewport, and BREAKPOINT_SHORT drops it entirely.
 */
.card-media {
  /* A size container, so the square boxes in it can be capped at the slot's
   * own width (100cqi, below) rather than at a guess at it. */
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-block-size: min(7rem, 20vh);
  /*
   * shrink 20, not 4, and the number is doing real work.
   *
   * The intent written below has always been "the media yields, the words do
   * not, until the media hits a floor it cannot pass". Flexbox does not
   * express that directly: it distributes a deficit across every shrinkable
   * item at once, in proportion to shrink-factor x base-size. At 4 against the
   * copy column's 1 that split a 94px deficit as 82px of media and 12px of
   * copy -- so the copy gave up 12px it did not have to, and scrolled, while
   * the camera above it still had 100px of slack before its own floor. Every
   * "card copy scrolls by 3px" in the sweep was a version of that: not too
   * little room, room taken from the wrong box.
   *
   * A ratio cannot make the copy's share exactly zero -- flex-shrink: 0 would,
   * and is wrong, because then a deficit the media cannot absorb has nowhere
   * to go and .card-body's content overflows across the action bar instead of
   * scrolling inside the one box allowed to scroll. So the copy stays
   * shrinkable as the last resort it is meant to be, and 20 makes its share
   * GROW 1, for the opposite problem at the other end of the range. The card
   * is a fixed height and several screens have very little to say in it -- the
   * choose screen is a heading and a dropzone, transfer is a filename and a
   * status line -- so with nothing growing, the content sat at the top and left
   * a 450px white void above the action bar. That void is the single most
   * visible unfinished thing on a phone. Letting the media take the slack fills
   * it with the screen's own subject: the dropzone becomes a target worth
   * aiming at, the QR and the outcome banner centre in the space, and the words
   * settle just above the buttons instead of floating half a screen away from
   * them. The copy column takes grow: 0 below so the slack goes to the media
   * rather than being split with a text block that cannot use it.
   *
   * 20 was the first try
   * and left 2-4px of it on three screens, which is still a scrollbar; 100
   * puts the copy's share under the sweep's 1px tolerance on every viewport it
   * checks, while keeping it non-zero so the fallback above still exists.
   */
  flex: 1 100 auto;
}
.card-copy {
  /* grow 0: see .card-media above. Free space belongs to the visual block,
   * not to a column of top-aligned text that looks identical either way. */
  flex: 0 1 auto;
  min-block-size: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--sp-4);
}

/*
 * SPACING HAS ONE OWNER, AND IT IS \`gap\`.
 *
 * These are gapped flex containers, and until now nearly every child also
 * carried its own margin -- h2 \`0 0 sp-4\`, .qr \`0 auto sp-5\`, .bar
 * \`sp-4 0 sp-3\`, .callout \`0 0 sp-4\`, .sas-grid \`sp-5 0\`, .status
 * \`sp-2 0 0\`, and six more. Flex gaps do not collapse with margins, so every
 * real gap was the sum of two numbers written in different places: heading to
 * note was 32px, note to code 24px, filename to controls 16px. No two
 * adjacent pairs on a screen matched, and no single edit could make them,
 * because half the spacing was per-element and half was per-container.
 *
 * So: nothing inside a gapped container sets a margin, and this rule is the
 * backstop rather than the mechanism -- the margins are gone from the rules
 * themselves below, and this only catches the next one. Where two things want
 * to sit closer than the container gap, they get grouped in a .stack rather
 * than clawing a margin back.
 *
 * Descendants, not children, and that is not tidiness. The half of this the
 * per-element rules could not reach was the UA's own margins on text nested
 * one level down -- \`.outcome p\` (a 16px top margin pushing the outcome
 * sentence out of line with the glyph beside it) and \`.dropzone p\` (16px top
 * and bottom inside a box already padded --sp-7, which is a good part of why
 * the choose screen's dropzone is the tallest block in the app). Neither was
 * ever written down anywhere; they came free with <p>.
 */
.card :where(p, h2, ul, ol, pre, figure), .sheet-body > * { margin: 0; }

/*
 * The one deliberate exception to the single gap: a group whose members belong
 * to each other more than to the screen. The copy column at --sp-4 throughout
 * lists everything at one weight, so a code block and the sentence explaining
 * it read as two unrelated paragraphs; grouped at --sp-2 inside a --sp-4
 * column they read as one thing with a caption, which is what they are.
 *
 * Four of them, all named at the call site in view.js: the transfer code and
 * its warning, a filename and its path badge, a progress bar and its
 * percentage line, the beam speed control and its status.
 */
.stack {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

/* send's indeterminate bar and the sentence it is the picture of, on one line.
 * The sentence comes first and the bar takes the rest: it has no content width
 * of its own, and stacked the two cost a row a landscape phone does not have. */
.wait-row {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
}
.wait-row > .status { flex: 0 1 auto; }
.wait-row > .bar { flex: 1 1 3rem; }

/* Every member of a stack is conditional somewhere -- the sender has no
 * \`offer\`, so its filename line is absent, and pathBadge() returns null until
 * classification resolves, which on the verify screen is both of them at once.
 * An empty flex child still consumes one of the parent's gaps, so without this
 * the sender's verify screen carries 16px of nothing between the SAS warning
 * and the action bar for the first second or two and then silently loses it.
 * The same argument as .card-actions:empty above. */
.stack:empty { display: none; }
/* A small button in a stack is sized to its label, not stretched to the
 * column: it is a secondary action sitting among lines of text. */
.stack > .btn.small { align-self: flex-start; }

/*
 * flex: none, so it keeps its height while .card-body above gives up whatever
 * is needed. The separator is drawn only when the body can scroll away
 * underneath it, which is what makes the bar read as pinned rather than as
 * the end of the content.
 */
.card-actions {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-3);
  align-items: center;
  padding-block-start: var(--sp-4);
  border-block-start: 1px solid var(--line);
}

/* The primary action leads and takes the room; the ghost escape hatch does
 * not stretch to match it. Reusing .choices' flex basis so a button in the bar
 * and a button in the body are visibly the same object. */
.card-actions .btn { flex: 1 1 12rem; }
.card-actions .btn.ghost { flex: 0 1 auto; }

/* An action bar with nothing in it draws a rule across the card for no
 * reason -- the choose screen has no cancel and no primary. */
.card-actions:empty { display: none; }

/*
 * The controls slot: a screen's one control that is not a button.
 *
 * Only beam-send fills it (view.js's \`controls\`), and this rule is what makes
 * it look no different from the .stack it used to be inside .card-copy --
 * same direction, same gap, so the stacked layout is unchanged by the move.
 * What the move buys is that it is now a child of .card, which is the only
 * place the landscape branch further down can reposition it from.
 *
 * flex: none for .card-actions' reason: it is a control, not prose, and it
 * must not be the thing that gives way while the body above it scrolls.
 *
 * :empty is not an optimisation. view.js renders this element on EVERY screen
 * rather than only where there is something to put in it, because vdom.js's
 * canReuse matches children by position and a slot that came and went would
 * shift .card-actions' index -- next to a .card-body holding an adopted canvas
 * that web/beam.js is repainting. Rendered-and-hidden is the same bargain the
 * step rail already strikes, and this line is the hiding half of it.
 */
.card-controls {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
.card-controls:empty { display: none; }

/*
 * The rule this element never had.
 *
 * #verify-status is a plain <div> holding the verify screen's role-dependent
 * controls, and it had no CSS at all -- so it was a block box inside
 * .card-actions' flex row, and \`.card-actions .btn\` above did not reach its
 * children. Accept and Decline therefore laid out as two inline-level boxes
 * with no gap between them and no flex basis, touching edge to edge, on the
 * one screen in the app where the two buttons mean opposite things. Every
 * other action bar in the component has a --sp-3 gap. This is that gap,
 * arriving on the screen that most needed it.
 *
 * Restating .card-actions' own values rather than \`display: contents\`, which
 * is shorter and was rejected: this element carries aria-live="polite" and is
 * how a receiver is told an offer arrived, and dropping a live region's box to
 * save four declarations is not a trade worth making. It also stays a real
 * element for check-layout.mjs, whose strayActions assertion names it by id as
 * the single permitted non-button in the bar.
 *
 * flex: 1 1 auto so the group takes the row and the sibling Cancel stays
 * ghost-sized beside it, exactly as a primary/ghost pair does anywhere else.
 */
#verify-status {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-3);
}
#verify-status .btn { flex: 1 1 12rem; }
#verify-status .btn.ghost { flex: 0 1 auto; }
/*
 * The sender's bar is three buttons, and they are two decisions: the primary
 * alone on the first row, and the two ways of not sending -- "They don't
 * match" and Cancel -- sharing the second. The primary names the file, so it
 * is truncated on one line rather than wrapped into a block that pushes the
 * refusals apart. Cancel lives inside #verify-status for exactly this, since
 * a sibling of the group could not share a row with one of its children.
 */
#verify-status:has(> .btn.danger) > .btn.primary {
  flex-basis: 100%;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#verify-status .btn.danger { flex: 1 1 auto; }

/* The waiting branch: an indeterminate bar and the line explaining it, in the
 * same row the buttons will occupy once the offer lands. The bar has no
 * content width, so without a basis it collapses to nothing in a flex row. */
#verify-status .bar { flex: 1 1 100%; }
#verify-status .status { flex: 1 1 100%; }

/*
 * The sheet: the component's one <dialog>, owned by element.js and adopted by
 * the view (see the .dialog-host wrapper in view.js).
 *
 * .dialog-host is display: contents so that wrapping the dialog in a <div> the
 * \`adopt\` prop needs does not put a flex item in :host's column. The dialog
 * itself is out of flow the moment showModal() runs, but the wrapper is not,
 * and an empty flex child still eats the column's gap.
 *
 * display goes on [open], never on .sheet. A closed <dialog> is hidden by
 * exactly one thing -- \`display: none\` in the UA stylesheet -- and any author
 * \`display\` beats it, which renders the sheet permanently, in flow, at the
 * bottom of the component. That mistake cost 4300px of page height once
 * already in this file's sibling, site/styles.css; it is written down in both
 * places because it looks correct in a stylesheet either way.
 *
 * No z-index: showModal() promotes the element to the browser's top layer,
 * which is above every stacking context by definition. That immunity is the
 * reason this is a real <dialog> rather than a positioned div -- the layout it
 * sits inside is made of fixed-height, overflow-hidden boxes, and any
 * in-flow overlay would be clipped by one of them.
 */
.dialog-host { display: contents; }

${sheetCSS()}

.sheet-title {
  margin: 0;
  font-size: var(--fs-2);
  line-height: 1.2;
  font-weight: 700;
  letter-spacing: -0.012em;
}
/* No ring, for the reason already written above h2:focus -- a rounded box
 * around a line of text is the universal look of an editable field, and users
 * tried to type in it. The sheet heading takes focus on open (see
 * dialogContent) precisely so Accept does not, so it is a focus target that is
 * never Tab-reachable, and the ring would be misleading rather than helpful.
 * This rule exists only because .sheet-title would otherwise out-specify that
 * one; it says the same thing. */
.sheet-title:focus, .sheet-title:focus-visible { outline: none; box-shadow: none; }

/* The one box in the component allowed to scroll. Long copy lives here
 * precisely so that it does not have to fit on a screen that cannot grow. */
.sheet-body {
  overflow-y: auto;
  min-block-size: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}
.sheet-body p { margin: 0; color: var(--muted); font-size: var(--fs-note); }
.sheet-body .filename { color: var(--text); font-size: var(--fs-0); }

/* The raw failure text, for a bug report. Closed by default and deliberately
 * quieter than the sentence above it: this is the developer's copy of the
 * message, and a user who does not need it should not have to read past it.
 * Monospace because the interesting part is usually a number. */
.error-detail > summary {
  cursor: pointer;
  color: var(--muted);
  font-size: var(--fs-note);
}
.error-detail > p {
  margin-block-start: var(--sp-2);
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

.sheet-actions {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-3);
}
.sheet-actions .btn { flex: 1 1 10rem; }
.sheet-actions .btn.ghost { flex: 0 1 auto; }

/*
 * The toast: one transient line, for a change the user did not cause.
 *
 * position: absolute against :host, NOT fixed against the viewport. Fixed was
 * the first attempt and is wrong on the deployed site: the viewport's bottom
 * edge is the page's, not the component's, so the toast landed on top of the
 * site footer's links. Absolute anchors it to the component, which is the
 * thing it is reporting about. Nothing clips it -- :host sets no overflow, and
 * only .card-body does, which is not an ancestor of this.
 *
 * It sits at the top of the component, over the heading. It used to sit
 * just above the bottom edge, on the reasoning that the action bar is where
 * the eye already is, and that is exactly what was wrong with it: on a phone
 * the path toast fires on the verify screen, and it lay over "They don't
 * match" for its four seconds -- the one decision the app exists to put in
 * front of someone. On done it covered "Receive another file". A heading the
 * person has already read is the cheapest thing on any screen to cover.
 * On the site the component's top is below the page header, so this stays
 * clear of the page's own chrome, the reason it is not position: fixed.
 *
 * pointer-events: none because it must never intercept a tap meant for the
 * button underneath it. It says something; it is not something to use.
 */
:host { position: relative; }

.toast {
  position: absolute;
  inset-block-start: var(--sp-4);
  inset-inline: var(--sp-4);
  margin-inline: auto;
  inline-size: fit-content;
  max-inline-size: calc(100% - var(--sp-6));
  z-index: var(--z-toast);
  pointer-events: none;
  padding: var(--sp-2) var(--sp-4);
  border-radius: var(--r-full);
  background: var(--text);
  color: var(--surface);
  font-size: var(--fs--1);
  font-weight: 500;
  box-shadow: var(--shadow-1);
  animation: toast-in var(--dur-slow) ease-out;
}

@keyframes toast-in {
  from { opacity: 0; transform: translateY(calc(-1 * var(--sp-3))); }
  to { opacity: 1; transform: none; }
}

/* A short rise, not just a fade. Opacity alone reads as a flicker at this
 * duration -- something replacing something -- where a few pixels of travel
 * reads as the new screen arriving. --sp-2 and not more: this runs on every
 * screen change in a flow that is three screens long, so it has to be
 * invisible by the third time you see it. */
@keyframes screen-in {
  from { opacity: 0; transform: translateY(var(--sp-2)); }
  to { opacity: 1; transform: none; }
}

/*
 * The screen's question, and the first thing read on it. 22px at 700 and
 * tightened, where it was 18px at 600: at that size it was the weakest line on
 * most screens, below a 16px filename at 600 and beside 30px emoji, so the
 * screen's hierarchy started from its second item. It holds this on a phone
 * too -- see the 26rem block for the rule it replaces there.
 */
h2 {
  margin: 0;
  font-size: var(--fs-2);
  line-height: 1.2;
  font-weight: 700;
  letter-spacing: -0.012em;
  text-wrap: balance;
}

/* The screen's <h2> takes focus on every transition (see element.js's
 * _afterRender) so assistive tech announces the new screen instead of
 * leaving focus stranded on a button that just went hidden. outline: none
 * on plain :focus keeps that programmatic move visually silent; :focus-visible
 * still shows a ring for anyone who then tabs away and back with a keyboard. */
/* The heading takes focus on every screen change so assistive tech announces
   the new screen instead of leaving focus stranded. It is tabindex="-1", so
   it is never reachable by Tab and a person navigating by keyboard can never
   land here by accident -- which is why it carries no focus ring in either
   state. A ring here is actively misleading: h2 is a block element, so it
   paints a full-width rounded box around the line, and a rounded box around
   text is the universal look of an editable field. Users tried to type in it. */
h2:focus, h2:focus-visible { outline: none; box-shadow: none; }

/* ---- buttons ---- */
/*
 * Three weights, and every button in the component is one of them: .primary,
 * filled in the accent, one per screen; plain .btn, a tonal fill for a second
 * choice that is still a real choice; and .ghost, the way out. .danger is the
 * one outlined exception, on the verify screen.
 *
 * The plain .btn was an outline in --line-strong on --surface, and with the
 * ghost a muted label on nothing, the screen had one button and two pieces of
 * text: "Take a photo" and "No network?" were read as captions. A fill is
 * what makes the secondary read as pressable without competing with the
 * primary, which is the one thing still filled in colour.
 */
.btn {
  font: inherit;
  font-weight: 600;
  font-size: var(--fs-0);
  padding: var(--sp-3) var(--sp-4);
  /* Belt and braces with the padding above, which already computes to ~50px
   * at the default font size -- but the padding is in rem and a user who has
   * turned their base size DOWN would shrink the target along with the text,
   * which is the opposite of what they asked for. */
  min-block-size: var(--tap);
  border-radius: var(--r-sm);
  border: 1px solid transparent;
  background: var(--surface-tonal);
  color: var(--text);
  cursor: pointer;
  /* box-shadow joins the list so .primary's rest/hover/press elevation below
   * animates rather than snapping. */
  transition: border-color var(--dur-base), background var(--dur-base),
    box-shadow var(--dur-base), transform var(--dur-fast);
}

.btn:hover { background: color-mix(in srgb, var(--surface-tonal), var(--text) 7%); }
.btn:active { transform: translateY(1px); }
.btn:focus-visible { outline: none; box-shadow: var(--focus-ring); }
.btn:disabled { opacity: 0.5; cursor: default; transform: none; }

/*
 * The primary action is the only thing in the component that sits above the
 * card, and it now looks it. Everything here was one weight -- card, code
 * block, input and button all --surface inside a 1px line -- so the button a
 * screen exists to get someone to press was distinguished by hue alone.
 *
 * The press has somewhere to go: shadow at rest, more on hover, none while
 * held, alongside the 1px nudge that was previously carrying the whole
 * gesture on its own.
 */
.btn.primary {
  background: var(--accent);
  color: var(--accent-text);
  border-color: transparent;
  box-shadow: var(--shadow-1);
}
.btn.primary:hover { background: var(--accent-hover); box-shadow: var(--shadow-2); }
.btn.primary:active { box-shadow: none; }
/* focus-visible's ring must win over both of the above, or a keyboard user
 * tabbing onto the primary button gets an elevation change and no ring. */
.btn.primary:focus-visible { box-shadow: var(--focus-ring); }
.btn.primary:disabled { box-shadow: none; }

/* The mismatch button on the verify screen, and the only place this variant
 * is used. Outlined rather than filled: it sits beside the filled primary,
 * and two filled buttons in one row would be asking the user to pick between
 * two equally-weighted calls to action when only one of them is a decision
 * about their file. The --bad pair is the same one .outcome.bad and
 * .callout.danger already use, and it is defined in both palettes, so this
 * needs no new token. */
.btn.danger {
  border-color: var(--bad);
  background: transparent;
  color: var(--bad);
}
.btn.danger:hover { background: var(--bad-soft); border-color: var(--bad); }

${buttonCSS()}

/* Small in type and padding, not in target. This is the Copy chip beside the
 * transfer code and the digest, and at --sp-1/--sp-2 it computed to about
 * 28px -- comfortably missable with a thumb, and never caught, because
 * check-layout.mjs asks whether a button is on the screen rather than whether
 * it can be hit. The label stays --fs--1 so it still reads as subordinate to
 * the action bar; only the box grows. */
.btn.small {
  padding: var(--sp-1) var(--sp-3);
  min-block-size: var(--tap);
  font-size: var(--fs--1);
}

.choices { display: flex; gap: var(--sp-3); flex-wrap: wrap; }
.choices .btn { flex: 1 1 12rem; }

/* .beam-entry used to style the wrapper around the two beam buttons on the
 * choose screen. Those buttons moved into the info sheet several commits ago
 * and the wrapper went with them; the rule stayed, matching nothing. */
.choices.secondary { display: flex; gap: var(--sp-2); flex-wrap: wrap; }
/* The two beam entries in the No network? sheet. They were bordered ghosts,
 * the one exception to ghost meaning "the way out": entry points into a mode
 * nobody is looking for yet, which without an edge read as centred body text.
 * They are plain tonal buttons now, which is what that exception was reaching
 * for, and the sheet's Close is the ghost. */
.choices.secondary .btn { flex: 1 1 12rem; }

/* ---- callout boxes: warn and danger ----
 *
 * A left border rather than a full outline keeps boxed guidance from reading
 * as an error the way a bordered box always would. The tinted background, the
 * coloured border and the colour of the text itself all carry the level; the
 * shape is shared.
 *
 * font-weight 500, down from 600. The longest text in the component is
 * BEAM_WARNING, which is two full sentences and renders in one of these, and
 * at 600 the single most important paragraph in the app was a solid block of
 * bold -- the least readable treatment available, applied to the text that
 * most needs reading. Nothing about the warning is softened by this: the
 * wording is untouched, and it keeps the danger tint, the --bad text colour
 * and the border. It is only being made legible.
 *
 * An .info variant existed here too and was never rendered by view.js; the
 * only levels the UI has are warn and danger.
 */
.callout {
  border-left: 3px solid;
  padding: var(--sp-3) var(--sp-4);
  border-radius: var(--r-sm);
  font-weight: 500;
  font-size: var(--fs-note);
}

.callout.warn {
  border-left-color: var(--warn);
  background: var(--warn-soft);
  color: var(--warn);
}

.callout.danger {
  border-left-color: var(--bad);
  background: var(--bad-soft);
  color: var(--bad);
}

/* ---- drop zone: the choose screen's file-picking target ----
 *
 * A <button> now, at every pointer (see view.js's dropzone()), so the first
 * block of this rule is undoing the UA button styling that arrived with the
 * tag. The all shorthand is not used, and appearance: none alone is not
 * enough: Safari keeps the UA font on a button whatever the appearance is set
 * to, so a box that inherited the card's type on every other engine rendered
 * in 13px system-ui there. Naming font, colour and text-align explicitly is
 * what makes this look identical to the div it replaced.
 *
 * inline-size: 100% because a button shrink-wraps its content and a div did
 * not -- without it the dashed box became a pill around one sentence, which
 * is the single most visible way this change could have gone wrong.
 */
.dropzone {
  appearance: none;
  /* appearance: none does NOT clear the UA background. A <button> keeps
   * background-color: buttonface, which is rgb(239,239,239) -- close enough to
   * this card's white to pass for deliberate in a desktop screenshot, and a
   * solid grey slab filling most of the landing screen on a phone in dark
   * mode. The div this replaced had no background at all, so transparent is
   * what restores the look it is meant to have. .is-dragging below still sets
   * its own. Found on a device; no assertion in check-layout.mjs could have
   * seen it, and neither could I in the light-theme pictures. */
  background: transparent;
  inline-size: 100%;
  font: inherit;
  cursor: pointer;
  border: 2px dashed var(--line-strong);
  border-radius: var(--r-md);
  /* --sp-6, down from --sp-7, and the UA margins inside it are gone (see the
   * margin reset above). Together those were ~112px of vertical space on the
   * landing screen for one sentence and a dashed edge, which is more than the
   * two buttons it sits above are given between them. */
  padding: var(--sp-6) var(--sp-4);
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--muted);
  transition: border-color var(--dur-base), background var(--dur-base);
}

/* Same treatment for the pointer that can hover and the one that cannot: on
 * touch there is no hover, and :active is what a finger produces. */
.dropzone:hover { border-color: var(--muted); color: var(--text); }
.dropzone:active { background: var(--surface-raised); }
.dropzone:focus-visible { outline: none; box-shadow: var(--focus-ring); }

/* Filling the slot on every pointer, where it used to be the touch branch's
 * alone. On a mouse it was a short dashed box adrift in the media slot's
 * slack -- a target worth aiming at is the reason it is the media at all. The
 * scan panel opts out for its square, as it does below. */
.dropzone:not(.scan-panel) { flex: 1 1 auto; }

/*
 * The choose bar: the two verbs, then the quieter ways in.
 *
 * Send and Receive take 40% each so they share the first row and nothing else
 * fits beside them; the ghosts -- Take a photo, Send text, No network? -- are
 * ordered after them, since Send text comes before Receive in the tree, and
 * wrap to the row under it and share that. On a phone the scan panel has taken
 * Receive, so Send shares its row with the first ghost instead. A wrap and a
 * basis, not a second container: check-layout.mjs holds the bar to buttons.
 */
#screen-choose .card-actions .btn:not(.ghost) { flex: 1 1 40%; }
#screen-choose .card-actions .btn.ghost { flex: 1 1 auto; order: 1; }

.dropzone.is-dragging {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text);
}

/* ---- the same box, as a viewfinder ----
 *
 * On a coarse pointer with a camera the choose screen's slot stops being a
 * drag target and becomes the way into the scanner (view.js's dropzone). It
 * is the SAME element restyled rather than a second one swapped in, because
 * vdom.js's canReuse matches by tag and position and the rule that a pointer
 * change may alter copy and never shape is worth keeping unbroken where it is
 * free. Nothing adopted lives on this screen, so breaking it here would be
 * survivable -- and the screens where it is not free give no warning.
 *
 * It has to READ as the receive screen's viewfinder, since that is what it is
 * a preview of: same dark ground, same corner brackets, same square. A box
 * that merely said "tap to scan" would be a button with new words on it, and
 * the tap it saves is not the point -- the point is that a phone opening this
 * app looks like a scanner.
 *
 * The dark ground is not decoration and it is why the brackets can exist:
 * --scan-line is white (tokens.js), so the brackets are invisible on the light
 * card this box otherwise sits on. Ground and brackets ship together or
 * neither does.
 *
 * Specificity, not order, is what these have to beat: .dropzone:hover and
 * .dropzone:focus-visible are 0-2-0, so a plain .scan-panel rule later in the
 * file still loses to them. Each state is therefore restated here rather than
 * inherited, which is also why this block looks more repetitive than it is.
 */
.scan-panel {
  /* Read by the corner-bracket rules further down, which are shared with
   * .viewfinder. That one is an absolutely positioned overlay already inset
   * 12% from the video, so its corners sit at 0; this one IS the box, so its
   * corners need holding off the dashed edge themselves. */
  --corner-inset: var(--sp-4);
  position: relative;
  background: var(--scan-bg);
  color: var(--scan-line);
  /*
   * Square, by the same mechanism .qr uses and for a related reason: this is a
   * picture of a viewfinder, and a viewfinder that is not square stops looking
   * like one -- it reads as a slab with brackets stuck on the corners.
   *
   * flex: 0 0 auto, and that is the whole trick. The coarse rule at the foot
   * of this file gives .dropzone a grow of 1 so the DRAG TARGET fills the
   * slot, which is right for a box whose only job is to be big. Applied to an
   * aspect-ratio box it is the 352x306 bug again from the growth side instead
   * of the shrink side: check-layout measured 302x417, 332x461 and 478x622
   * across the viewports before this line existed, because flex-grow settles
   * the block axis and aspect-ratio never gets to. Hence the :not() on that
   * rule -- the panel opts out of filling and states its own shape.
   *
   * Which axis DRIVES that shape then depends on which one is scarce, exactly
   * as it does for .qr: inline here, where height is plentiful, and block in
   * the short and wide branches below, where it is not. Setting both pins the
   * box and clamping one without releasing the other is what breaks the
   * square.
   */
  aspect-ratio: 1;
  flex: 0 0 auto;
  min-block-size: 8rem;
  margin-inline: auto;
}

/* Neither of these inherits from the .dropzone versions: those resolve to
 * --text and --surface-raised, which are the page's dark-on-light pair and
 * disappear on this box's dark ground. */
.scan-panel:hover { border-color: var(--scan-line); color: var(--scan-line); }
.scan-panel:active { background: var(--scan-bg); border-color: var(--accent); }

/* Always light, whatever the page theme: scanners read dark-on-light best. */
/*
 * Sized from its INLINE size, with aspect-ratio deriving the height, and NOT
 * flex-shrinkable. Both halves of that are load-bearing.
 *
 * A QR is square, so whichever axis is scarcer has to be the one that
 * governs, and the version before this drove the block size for exactly that
 * reason: a 16rem-wide code demands 16rem of vertical space unconditionally,
 * and on the send screen that was 322px of a card that did not have it. That
 * reasoning was right; the mechanism was not. \`flex: 0 1 auto\` in a column
 * flex container leaves the BLOCK axis shrinkable, and an aspect-ratio box
 * that is allowed to shrink on one axis only is no longer square -- it just
 * quietly stops being. check-layout.mjs caught this at 1280x620, where the
 * box measured 352x306 in both engines and the extra 46px paid out as a white
 * band beside a code pinned to the corner by preserveAspectRatio.
 *
 * So: the scarcer axis is respected by CAPPING the inline size with a
 * viewport-height term, not by handing the browser a second axis to squash.
 * Same device .card-media uses one rule up (\`min-block-size: min(7rem, 20vh)\`),
 * and it holds in both directions -- the box shrinks on a short card and sits
 * at full size on a tall one, while staying square at every step.
 *
 * The floor matters: below roughly 7rem the modules of a version-6 code get
 * small enough that a phone camera at arm length stops locking on, and a QR
 * nobody can scan is not a smaller QR, it is a broken screen. It has only
 * changed axis, not value.
 */
/* One rule, not two. A beam frame is read by the exact same class of scanner
 * as the pairing QR -- same quiet zone, same always-light surface, same
 * unscannable floor -- and these were two byte-for-byte identical blocks
 * differing only in a bottom margin that .card-copy's gap now owns anyway.
 * Both media queries below already grouped them in one selector, which is the
 * tell that they were one thing. */
.qr, .beam-stage {
  background: var(--qr-quiet-zone);
  border-radius: var(--r-sm);
  padding: var(--sp-3);
  flex: 0 1 auto;
  block-size: min(16rem, 100%);
  min-block-size: 7rem;
  aspect-ratio: 1;
  /* inline-size stays AUTO on purpose, and every override below must keep it
   * that way. It is what lets aspect-ratio derive the width from whatever
   * block size the box ends up with after .card-media (flex: 1 100 auto) has
   * taken its share -- so a squeezed box gets smaller rather than oblong.
   * Pin it, and the two axes stop agreeing the moment anything shrinks. */
  max-inline-size: 100%;
  margin-inline: auto;
}
/* aspect-ratio as well as 100%/100%: the box above is square by construction,
 * but this says so a second time at the one element that has no intrinsic
 * size of its own to fall back on -- qrcode-generator's \`scalable: true\`
 * emits a viewBox and no width/height, and an inline <svg> with no size is
 * 300x150 by CSS default. site/styles.css:375 records the same trap for the
 * footer icons. */
.qr svg { display: block; inline-size: 100%; block-size: 100%; aspect-ratio: 1; }

/*
 * Never taller than the slot is wide.
 *
 * The block cap is the scarce-axis rule above, and it assumes height is the
 * short side. When it is not, block-size reaches past max-inline-size, and an
 * aspect-ratio box whose width is clamped and whose height is not stops being
 * square: the beam stage came out 352x361 in the wide layout's 22rem column
 * once the heading left the copy column and the media spanned the body's full
 * height. 100cqi is that column's width, read off .card-media as a size
 * container, so the cap is the real one at every layout without restating
 * each branch's track. Not on the enlarged code, which is fixed to the
 * viewport and sizes itself -- and would otherwise still be measured against
 * the slot it left. The choose screen's scan panel is the same kind of box
 * and needs the same cap: in the app at 844x390, with no page chrome taking
 * height, its block size outgrew the 18rem track, and the panel ran into the
 * heading beside it.
 */
.qr, .beam-stage:not([aria-pressed="true"]), .scan-panel { max-block-size: 100cqi; }

/*
 * The beam code gets a higher cap than the pairing QR, and that is the whole
 * of the difference between them.
 *
 * A pairing QR is one version-6 code read once, from a hand's length. A beam
 * frame is denser and is read hundreds of times in a row, often from across a
 * desk by a camera that has to hold focus for minutes -- so every pixel this
 * box gives up costs lock-on rate, and it used to give up a lot: capped at
 * 16rem and sharing its column with two callouts, it came out small under a
 * wall of warnings. BEAM_WARNING moved to the sheets before the transfer (see
 * view.js), so the copy beside it is three short lines, and this cap is what
 * lets the code take the room that freed.
 *
 * It is a <button> -- pressing it enlarges it, below -- so the first half of
 * this is the UA button styling undone, as the dropzone's rule does it.
 */
.beam-stage {
  /* A floor that scales with the window, where .qr's is a fixed 7rem. The
   * stage is the box .card-media gives up first, so on any card with copy in
   * it the code sat AT its floor -- 112px, the size of the README picture
   * this change started from -- on windows with hundreds of pixels to spare.
   * 40vh still lets a genuinely short viewport (a landscape phone) take it
   * down to what fits, and check-layout.mjs holds both ends of that. */
  min-block-size: min(16rem, 40vh);
  appearance: none;
  border: 0;
  font: inherit;
  color: inherit;
  cursor: zoom-in;
  -webkit-tap-highlight-color: transparent;
}
.beam-stage:focus-visible { outline: none; box-shadow: var(--focus-ring); }

/*
 * The slot hugs the code on a stacked layout, rather than taking the card's
 * slack as every other media slot does.
 *
 * On a phone the code is bounded by the slot's WIDTH, so a growing slot could
 * not make it any bigger: it only centred a square in a taller box, and the
 * difference came out as about 80px of nothing between the caption and the
 * filename. Hugging, the code, its caption and the copy sit together under
 * the heading and the slack collects above the speed control, next to the
 * thing it is spare room for. The stage sizes from the slot's width (cqi)
 * here, not from a percentage of a height that is now its own. The wide and
 * flat branches place the slot in a grid track, where none of this applies.
 *
 * min-block-size: 0 is the other half, and without it the hug is a fixed
 * height: a flex item's automatic minimum is its content, so the slot could
 * never shrink below the code it hugs, and a card a few pixels short
 * scrolled its copy instead (8px at 390x844). With it the slot gives way
 * first and the stage, flex: 0 1 auto inside it, follows it down to its floor.
 * The shrink factor is the default slot's 100, for its reason: the code gives way
 * before the copy does, where 1 against the copy's 1 split the difference.
 */
.card-media:has(> .beam-stage) { flex: 0 100 auto; min-block-size: 0; }
.beam-stage { block-size: min(26rem, 100cqi); }

/* The caption under the code in the card; see the enlarged rules for its
 * second job. flex: none, so the code is what gives way to a short card. */
.beam-hint {
  flex: none;
  color: var(--muted);
  font-size: var(--fs-note);
  text-align: center;
}

/*
 * Enlarged: the code fills the display, square, on the quiet zone.
 *
 * Square and NOT the whole viewport, even though the backdrop is. The code
 * is square whatever box it is drawn into, and check-layout.mjs asserts that
 * .beam-stage is -- a stage stretched to the viewport would be an oblong with
 * the code pinned into it, the 352x306 failure over again. So the stage is
 * the largest square that fits (vmin), and the backdrop behind it paints the
 * rest in the same white, which a scanner reads as one large quiet zone.
 *
 * dvmin with a vmin fallback: on a phone the dynamic viewport is the one the
 * URL bar has not taken a bite out of. The inset term is the LARGEST of the
 * four safe-area insets, doubled, because a centred box has to clear the
 * notch on whichever side it is -- a landscape phone has it on one side only,
 * and centring moves the square just as far from both.
 */
.beam-stage[aria-pressed="true"] {
  --beam-inset: max(var(--sp-4), env(safe-area-inset-top), env(safe-area-inset-right),
    env(safe-area-inset-bottom), env(safe-area-inset-left));
  --beam-full: calc(100vmin - 2 * var(--beam-inset));
  position: fixed;
  inset: 0;
  margin: auto;
  z-index: calc(var(--z-overlay) + 1);
  inline-size: var(--beam-full);
  block-size: var(--beam-full);
  max-inline-size: none;
  min-block-size: 0;
  border-radius: 0;
  cursor: zoom-out;
}
@supports (width: 100dvmin) {
  .beam-stage[aria-pressed="true"] { --beam-full: calc(100dvmin - 2 * var(--beam-inset)); }
}

/* The entrance animation moves .card-media with a transform, and a
 * transformed ancestor becomes the containing block for everything fixed
 * inside it -- so for the length of that animation the "full-screen" code was
 * a 352px column's worth of overlay, 31px above the top of the viewport.
 * check-layout.mjs measured exactly that, since it samples one frame after a
 * state lands. A person cannot tap within the entrance, but the overlay must
 * not depend on anybody's timing to be where it says it is. */
.card:not([hidden]) > .card-body > .card-media:has(> .beam-stage[aria-pressed="true"]) { animation: none; }

/* The backdrop, and it is the caption. Fixed across the whole viewport so a
 * tap anywhere outside the code shrinks it, and so nothing underneath -- the
 * Stop button least of all -- can be hit by a thumb that missed. The words
 * sit below the code in portrait and beside it in landscape, where the spare
 * room is. Ink is --scan-bg, not --muted: the surface is the unthemed quiet
 * zone, so the text on it has to be unthemed too or dark mode greys it out. */
.beam-stage[aria-pressed="true"] + .beam-hint {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: max(var(--sp-4), env(safe-area-inset-top)) max(var(--sp-4), env(safe-area-inset-right))
    max(var(--sp-4), env(safe-area-inset-bottom)) max(var(--sp-4), env(safe-area-inset-left));
  background: var(--qr-quiet-zone);
  color: var(--scan-bg);
  cursor: zoom-out;
}
@media (orientation: landscape) {
  .beam-stage[aria-pressed="true"] + .beam-hint { justify-content: flex-end; }
}

/* The file and the "Not encrypted" tag, on one line on both beam screens.
 * The name is truncated rather than wrapped: the full name is in the sheet
 * that came before this screen, and a long one wrapping here took lines from
 * the code. */
.beam-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2) var(--sp-3);
}
.beam-meta .filename {
  min-inline-size: 0;
  max-inline-size: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  word-break: normal;
}

/* A fact, not a control -- flat, unclickable, the .path-badge shape. */
.tag {
  flex: none;
  padding: var(--sp-1) var(--sp-3);
  border-radius: var(--r-full);
  font-size: var(--fs--1);
  font-weight: 600;
  white-space: nowrap;
}
.tag.danger { background: var(--bad-soft); color: var(--bad); }

/* web/beam.js paints one canvas pixel per QR module and leaves the CSS to
 * blow it up to display size (see startBeamSend's canvas). image-rendering:
 * pixelated is not decorative here -- the default smoothing algorithm blurs
 * those hard module edges into a soft gradient a scanner cannot binarize, so
 * an un-pixelated beam looks fine to a person and is unreadable to a camera. */
.beam-canvas {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  image-rendering: pixelated;
}


/* Wrapping, so its narrowest is the segmented track alone. In the flat
 * branch this is an auto grid track beside the buttons, and on one line the
 * label, the four segments and a unit beside them came to 276px and pushed Stop off the
 * right edge of an 800px phone. Wrapped there, the label takes the line
 * above; everywhere else the row has room and stays one line. */
.beam-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2) var(--sp-3);
}
.beam-fps-label { font-weight: 600; }

/*
 * The speed picker: four radios in one track, the checked one raised out of
 * it. The track is the tonal fill the secondary buttons use, so it reads as a
 * control at the same weight as Stop beside it, and the raised segment is
 * --surface with the first elevation step -- the same "this one" a tab strip
 * uses, rather than the accent, which on this screen would compete with the
 * Not encrypted tag for the eye. Each segment is a --tap square: the one
 * control on the one screen that runs for minutes.
 *
 * The input itself is hidden with the sr-only clip, not display: none, so it
 * stays focusable and arrow keys still move the selection; the ring is drawn
 * on the segment while its input has focus.
 */
.segmented {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border-radius: var(--r-sm);
  background: var(--surface-tonal);
}
.segment {
  position: relative;
  display: grid;
  place-items: center;
  min-inline-size: var(--tap);
  min-block-size: calc(var(--tap) - 6px);
  padding-inline: var(--sp-2);
  border-radius: calc(var(--r-sm) - 3px);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
  cursor: pointer;
  transition: background var(--dur-base), color var(--dur-base);
}
.segment > input {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  margin: 0;
}
.segment:hover { color: var(--text); }
.segment:has(> input:checked) {
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-1);
}
.segment:has(> input:focus-visible) { box-shadow: var(--focus-ring); }

/* ---- camera scanner + corner-bracket viewfinder ----
 * .scanner-frame is a plain positioned box; .viewfinder draws its four
 * corner brackets with box-shadow slivers rather than four extra elements,
 * so it can sit over the <video> without intercepting pointer events. */
/*
 * The camera is the one element allowed to give up space, and it is the reason
 * everything else used to be pushed off the screen.
 *
 * \`width: 100%; aspect-ratio: 1\` with nothing capping it made this an
 * unconditional 390px square on a 390px phone -- the tallest thing in the app,
 * demanding its full height before any of the text or buttons under it were
 * given a pixel. \`flex: 1 1 auto\` with \`min-block-size\` puts that the other
 * way round: the frame takes the space the card has left after the copy and
 * the action bar are served, down to a floor below which a viewfinder stops
 * being usable to aim with. The square is now a preference, not a demand --
 * \`object-fit: cover\` on the video means a shorter frame crops the picture
 * rather than distorting it, which is what a camera viewfinder does anyway.
 */
.scanner-frame {
  position: relative;
  flex: 1 1 auto;
  inline-size: 100%;
  aspect-ratio: 1;
  min-block-size: 8rem;
  /* And never taller than wide. flex-grow settles the block axis before
   * aspect-ratio gets to, so in a full-bleed window -- the app, a tall phone --
   * the frame came out twice as tall as it is wide: a slab with brackets on it,
   * not a viewfinder. 100cqi is the slot's width (.card-media is the size
   * container); object-fit: cover crops the picture to whatever this leaves. */
  max-block-size: min(100%, 100cqi);
}

.scanner {
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: var(--scan-bg);
  border-radius: var(--r-sm);
  display: block;
}

.viewfinder {
  position: absolute;
  inset: 12%;
  pointer-events: none;
  border-radius: var(--r-sm);
}
/*
 * Four corners out of two elements, and the choose screen's scan panel is
 * hung on the same rules rather than given its own copy of them.
 *
 * A pseudo-element pair gives two corners, so the bottom two come from a
 * child's pair: .viewfinder's <span>, and on the panel the <p> holding its one
 * line (view.js keeps that child there at every pointer). Neither child is
 * positioned, so all four resolve against the same containing block. Four
 * extra elements was the alternative, and it puts markup in the vdom that
 * exists only to be drawn on.
 *
 * --corner-inset is how one set of rules serves both. .viewfinder is an
 * overlay already inset 12% from the video, so it wants 0; .scan-panel is the
 * box itself and has to hold its corners off its own dashed edge. Pseudo
 * elements inherit from the element they belong to, and the child inherits
 * from the parent, so setting it once on each host reaches all four.
 */
.viewfinder { --corner-inset: 0px; }
.viewfinder::before, .viewfinder::after,
.viewfinder > span::before, .viewfinder > span::after,
.scan-panel::before, .scan-panel::after,
.scan-panel > p::before, .scan-panel > p::after {
  content: '';
  position: absolute;
  width: var(--sp-5);
  height: var(--sp-5);
  border: 3px solid var(--scan-line);
  /* The panel's <p> is a flex item that would otherwise be laid out around
   * these; the viewfinder's <span> is empty so it costs nothing there. */
  pointer-events: none;
}
.viewfinder::before, .scan-panel::before {
  top: var(--corner-inset); left: var(--corner-inset);
  border-right: none; border-bottom: none;
}
.viewfinder::after, .scan-panel::after {
  top: var(--corner-inset); right: var(--corner-inset);
  border-left: none; border-bottom: none;
}
.viewfinder > span::before, .scan-panel > p::before {
  bottom: var(--corner-inset); left: var(--corner-inset);
  border-right: none; border-top: none;
}
.viewfinder > span::after, .scan-panel > p::after {
  bottom: var(--corner-inset); right: var(--corner-inset);
  border-left: none; border-top: none;
}

/* No camera on this device: view.js still fills the media slot, with an empty
 * frame the same size and shape as the live one so the screen keeps its
 * two-column wide-and-short layout instead of collapsing to one column on the
 * screens that have no camera to show. Nothing to aim, so it reads as an inert
 * placeholder -- dashed edge, muted fill -- with its one line centred where the
 * picture would have been. It inherits the box (aspect-ratio, min-block-size,
 * margin) from .scanner-frame above; this rule only restyles the surface. */
/*
 * A short box, not a camera-sized one, and on the page's own surface.
 *
 * It was the frame's full square in --scan-bg with --muted text on it, which
 * measured about 3:1 -- and a black square is the look of a camera that is
 * about to show something, which this one never will. The receive screen's
 * form under it is the only way through on such a device, and the square was
 * taking its room. So it hugs its one line, and the slot hugs it (the :has()
 * rule below), and --muted on --surface-sunken is 5.78:1 (8.52 in dark).
 */
.scanner-frame.is-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: auto;
  flex: 0 0 auto;
  min-block-size: 0;
  padding: var(--sp-4);
  border: 2px dashed var(--line-strong);
  border-radius: var(--r-sm);
  background: var(--surface-sunken);
  text-align: center;
}
.scanner-frame.is-empty .note { margin: 0; }
.card-media:has(> .scanner-frame.is-empty) { flex: 0 1 auto; min-block-size: 0; }

/*
 * The scanner's status, as the camera's caption, directly under the frame.
 *
 * Over the picture was the first try, in the unthemed scan colours, and it sat
 * on top of the viewfinder's bottom corners on a phone, which are at 12% of a
 * frame that is short there. Under it is where beam-send's hint already is, so
 * the two camera-and-code screens caption their media the same way. flex: none
 * for the hint's reason: the frame is what gives way.
 */
.scanner-caption {
  flex: none;
  color: var(--muted);
  font-size: var(--fs-note);
  text-align: center;
}

/* ---- SAS tiles: emoji above word, so the pair can be read aloud ---- */
/*
 * Two by two, at every size, and it is a grid rather than a wrapping flex row
 * for one reason: a wrapping row of four cannot be stopped from breaking 3 + 1.
 *
 * At a 6rem flex basis the tiles fit four across whenever ~420px is available
 * and three otherwise -- and "otherwise" includes the wide two-column layout,
 * where the media column is 22rem however wide the window is. So on a 1280x620
 * laptop the verification code rendered as three tiles and then one stretched
 * across the full width beneath them, which is not a layout, and no viewport
 * media query can fix it because the viewport is not what is narrow.
 *
 * Four fixed columns would be the other option and is worse on a phone, where
 * it was already being overridden to 2x2. So 2x2 everywhere: it is the shape
 * the smallest screen had already settled on, it never reflows, and four
 * things a person reads aloud in pairs is if anything easier to keep your
 * place in than a row of four.
 */
/*
 * And the grid fills the media slot, up to a cap.
 *
 * The tiles were about 80x60 with 200px of white above them on a phone: the
 * one check in the app that stands between a person and an attacker was the
 * smallest thing on its screen. The rows are 1fr, so the tiles share whatever
 * height the slot has, down to a floor where four of them still read; the cap
 * keeps them from becoming slabs on a tablet. The emoji scales with the slot's
 * width (cqi, off .card-media) between the two sizes it used to switch
 * between at the narrow breakpoints, which is why those rules are gone.
 */
.sas-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  grid-auto-rows: 1fr;
  gap: var(--sp-3);
  flex: 1 1 auto;
  inline-size: min(100%, 28rem);
  max-block-size: 22rem;
  min-block-size: 9rem;
  margin-inline: auto;
}

.sas-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  padding: var(--sp-2);
  min-block-size: 0;
  background: var(--surface-raised);
  border-radius: var(--r-md);
  /* One after another, in reading order. They are read aloud in that order --
   * "taco, umbrella, snake, rainbow" -- and four tiles landing at once are a
   * block, where four landing in turn are a sequence. 60ms apart, so the last
   * one is in place inside a quarter of a second: the screen is waiting on a
   * person, and nothing on it may make them wait on it. \`both\` holds each
   * tile hidden through its delay rather than flashing it in first. Once per
   * screen, because the tiles are keyed by word and patch() keeps them across
   * renders; reduced motion zeroes the delays as well as the durations. */
  animation: sas-in var(--dur-slower) cubic-bezier(0.2, 0.8, 0.2, 1) both;
}
.sas-tile:nth-child(2) { animation-delay: 60ms; }
.sas-tile:nth-child(3) { animation-delay: 120ms; }
.sas-tile:nth-child(4) { animation-delay: 180ms; }
@keyframes sas-in {
  from { opacity: 0; transform: translateY(var(--sp-2)) scale(0.96); }
  to { opacity: 1; transform: none; }
}

.sas-emoji {
  font-size: clamp(var(--fs-2), 11cqi, 3.25rem);
  line-height: 1;
  /* Emoji fonts vary; give the glyph room so it cannot be mistaken. */
}

/* --text, not --muted: the word is the content, the thing said aloud. */
.sas-word {
  font-size: var(--fs-note);
  font-weight: 700;
  color: var(--text);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

/* ---- code block + copy button ---- */
/* Row, at every width. Stacking this to a column on a phone was tried, on the
 * grounds that a --tap-tall Copy button under the code is an easier target
 * than one beside it -- and it cost the send screen 52px on a 390x844 viewport,
 * where the check-layout sweep was already failing. Beside a code block that
 * wraps to four lines the button adds no height at all, which on the tightest
 * screen in the app is worth more than the extra width. */
.code-row {
  display: flex;
  /* Centre, not stretch: stretch makes a "Copy" chip as tall as a four-line
   * code block, which reads as a second panel rather than a button. */
  align-items: center;
  gap: var(--sp-2);
}

.code {
  flex: 1 1 auto;
  display: block;
  font-family: var(--font-mono);
  font-size: var(--fs--1);
  word-break: break-all;
  /* Sunken rather than --bg. The distinction was invisible in light mode (--bg
   * against a white card) and inverted in dark, where --bg is lighter than
   * nothing the card contains. A field that holds a value someone reads out or
   * copies should look like a field. */
  background: var(--surface-sunken);
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  padding: var(--sp-3);
}

/* ---- progress bar ----
 * .bar-fill's width is driven by a --progress custom property set via
 * .style.setProperty from element.js on every progress event -- this is the
 * inline style write that keeps style-src 'unsafe-inline' in the site's CSP
 * (see scripts/build-site.mjs). Do not replace it with a class toggle; there
 * is no finite set of classes for a continuously-varying percentage. */
.bar {
  height: 0.5rem;
  background: var(--line);
  border-radius: var(--r-full);
  overflow: hidden;
}

/*
 * The transfer screen's media block: a big percentage over the bar.
 *
 * The bar alone was 8px of content in the slot that had held a 256px QR one
 * screen earlier and would hold the outcome banner on the next -- the emptiest
 * moment in the app placed at its longest wait. .card-media's floor now
 * reserves that space whatever fills it, so the choice was between reserving it
 * for nothing and giving the screen a subject. The percentage was already being
 * computed for the bar's width and already being said, in the status line, as
 * part of "Sent 1.2 MB of 2.3 MB"; this is the same number at the size the
 * screen's importance deserves. Both stay: the readout answers "how far", the
 * status line answers "how far in bytes", and they are not the same question
 * when the file is 40 KB.
 *
 * font-variant-numeric: tabular-nums so the digits do not reflow the line as
 * the number climbs -- proportional digits make a percentage counter twitch
 * horizontally on every tick, which is exactly the kind of small constant
 * movement that reads as unfinished.
 */
.transfer-pct {
  font-size: var(--fs-4);
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: var(--lh-tight);
  font-variant-numeric: tabular-nums;
  color: var(--text);
  text-align: center;
}

/* .card-media is a column flex box whose wide-and-short query sets
 * align-items: center, which on a bar with no content width of its own would
 * shrink it to nothing. align-self: stretch opts this one child back out, so
 * the meter fills the media column at every width. (This used to be
 * \`.card-media > .bar\`, when the bar was the media block itself.) */
.transfer-meter {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  align-self: stretch;
}
/* Twice the bar's height: this one is watched, the others are glanced at. */
.transfer-meter > .bar { block-size: 0.75rem; }

.bar-fill {
  height: 100%;
  width: var(--progress, 0%);
  background: var(--accent);
  border-radius: var(--r-full);
  transition: width var(--dur-slow) ease-out;
}

/* Indeterminate: pairing has no percentage to report, so a shimmering fixed
 * segment reads as "working" instead of the old static "Starting…" text. */
.bar.indeterminate .bar-fill {
  width: 40%;
  animation: qrdrop-shimmer var(--dur-shimmer) ease-in-out infinite;
}

@keyframes qrdrop-shimmer {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(250%); }
}

/* ---- outcome: a failed transfer must not look like a success ----
 *
 * A solid disc in the outcome's colour with the glyph on it, where it was a
 * pale banner carrying the sentence. Solid because this is the one moment the
 * flow uses green or red at all, so it can afford the full strength, and
 * because a tint at 12% beside a heading in --text read as decoration. The
 * glyph is --on-status, measured against all three colours in tokens.js. The
 * colour is never the only signal: the glyph's shape and the heading say it
 * too.
 */
.outcome {
  display: flex;
  justify-content: center;
}

.outcome .glyph,
.title-glyph {
  display: grid;
  place-items: center;
  flex: none;
  border-radius: var(--r-full);
  color: var(--on-status);
  font-weight: 700;
  line-height: 1;
}
.outcome .glyph {
  inline-size: 5.5rem; block-size: 5.5rem; font-size: 2.75rem;
  /* Lands once, with a little overshoot: the one moment in the flow that is a
   * result rather than a step, and the only motion on this screen. Not a loop
   * and not a pulse -- a done screen can sit open for an hour. */
  animation: outcome-in var(--dur-slower) cubic-bezier(0.34, 1.56, 0.64, 1) both;
  animation-delay: 80ms;
}
@keyframes outcome-in {
  from { opacity: 0; transform: scale(0.6); }
  to { opacity: 1; transform: none; }
}

.outcome.ok .glyph, .title-glyph.ok { background: var(--ok); }
.outcome.bad .glyph, .title-glyph.bad { background: var(--bad); }
.outcome.warn .glyph, .title-glyph.warn { background: var(--warn); }

/* The same disc, small, beside a heading whose media is not an outcome --
 * received text, where the message is the subject. */
.card-title:has(> .title-glyph) { display: flex; align-items: center; gap: var(--sp-3); }
.title-glyph { inline-size: 1.75rem; block-size: 1.75rem; font-size: var(--fs-0); }

/* The outcome's sentence, directly under the heading it explains. */
.outcome-message { color: var(--text); }

/* A note and the one control that answers it, on a line. */
.caption-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2) var(--sp-3);
}

/* An action that is a word in a sentence: the done screen's Show in folder
 * and Change folder, after "Saved to …". A button, because it does something
 * rather than going somewhere, drawn as a link because it reads as part of
 * the line. Inline rather than a .btn.small, which took a row of its own on a
 * short phone (view.js says what was measured). The label stays the
 * sentence's size; on a coarse pointer the target grows to --tap by padding
 * that negative margins hand back, so the line box does not grow with it. */
.inline-action {
  display: inline;
  padding: 0;
  border: none;
  background: none;
  color: var(--accent);
  font: inherit;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 0.15em;
  cursor: pointer;
}
.inline-action:focus-visible { outline: none; box-shadow: var(--focus-ring); border-radius: var(--r-sm); }
@media (pointer: coarse) {
  .inline-action {
    display: inline-block;
    padding-block: calc((var(--tap) - 1lh) / 2);
    margin-block: calc((var(--tap) - 1lh) / -2);
  }
}

/* The route and the digest, one quiet row. A <details> that opens wraps under
 * the badge and takes the width it needs. */
.done-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 var(--sp-4);
}
.done-meta:empty { display: none; }
.done-meta > details[open] { flex-basis: 100%; }
.done-meta .path-info .note { display: none; }

/* ---- network path: which route the bytes actually took ----
   A pill plus one explanatory line, sitting next to the SAS confirm and the
   Accept button. Styled flat and unclickable on purpose: it is the answer to
   "is this costing me data", not a control, and anything button-shaped beside
   a safety gesture is something people learn to click through. Same reasoning
   as .callout above -- a permanent property of the connection, not a
   fault. */
/* A .stack in its own right -- the pill, its sentence, and any warning belong
 * to each other more than to the column. Same --sp-2 the .stack helper uses;
 * not the helper itself, because this group is built by pathBadge() rather
 * than named at a call site. */
.path-info {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

.path-badge {
  /* align-self, not align-items on the parent: as a flex item the pill would
   * otherwise stretch to the column width, turning a badge into a banner --
   * but the metered warning below it is a .callout and does want the full
   * width, so the opt-out has to be on this child alone. */
  align-self: flex-start;
  padding: var(--sp-1) var(--sp-3);
  border-radius: var(--r-full);
  font-size: var(--fs--1);
  font-weight: 600;
}

.path-badge.local { background: var(--ok-soft); color: var(--ok); }
.path-badge.direct { background: var(--accent-soft); color: var(--accent); }
.path-badge.relay { background: var(--warn-soft); color: var(--warn); }
.path-badge.unknown { background: var(--surface-raised); color: var(--muted); }

/* TEMPORARY, ?debug=path only -- the raw candidate-pair dump. Scrolls in its
   own box so a long dump cannot make the page scroll sideways. Remove along
   with collectPathEvidence. */
.path-debug {
  padding: var(--sp-2);
  border-radius: var(--r-sm);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: 0.7rem;
  line-height: 1.4;
  max-height: 18rem;
  overflow: auto;
  white-space: pre;
}


.status { color: var(--muted); font-size: var(--fs-note); }
.note { color: var(--muted); font-size: var(--fs-note); }
.filename { font-weight: 600; word-break: break-all; }

/* The only <summary> left in the component is the done screen's verification
 * digest, which is a real <details>. The receive screen used to carry one
 * outside any <details> -- inert, but styled exactly like this, so it looked
 * like a control that did nothing when pressed. It is a <label> now; see
 * .manual-label below. */
summary {
  cursor: pointer;
  color: var(--muted);
  font-size: var(--fs--1);
  min-block-size: var(--tap);
  display: flex;
  align-items: center;
}

/* ---- manual code entry ----
 * A group: the label, the field, and the error that belongs to the field. This
 * had no rule at all, so its three parts sat at the copy column's --sp-4 and
 * read as three unrelated things, one of which happened to be an input. */
.manual {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

.manual-label {
  color: var(--muted);
  font-size: var(--fs-note);
  font-weight: 500;
}

#manual-form { display: flex; gap: var(--sp-2); }

/* --fs-0, where these were --fs--1. A field is where a person reads what they
 * typed back character by character -- a pasted code, a message -- and it is
 * the one place 13px was smaller than the text it was about. On iOS a field
 * under 16px also makes Safari zoom the page on focus. */
input[type="text"], .text-input {
  flex: 1;
  font: inherit;
  font-size: var(--fs-0);
  padding: var(--sp-2) var(--sp-3);
  /* ~36px before this, and it is the fallback every user without a working
   * camera has to hit. */
  min-block-size: var(--tap);
  border-radius: var(--r-sm);
  border: 1px solid var(--line-strong);
  background: var(--surface-sunken);
  color: var(--text);
  min-width: 0;
}
input[type="text"]:focus-visible, .text-input:focus-visible { outline: none; box-shadow: var(--focus-ring); }

/* ---- text ----
 * The compose box, and the received message on the done screen. Both keep the
 * person's line breaks and wrap long lines rather than scrolling sideways: a
 * pasted link is one very long word, and a horizontal scrollbar inside a
 * fixed-height card is a second place to scroll on a page that has one. The
 * received text is capped and scrolls inside itself, so a long message costs
 * the done screen its own box and never pushes the action bar away. */
.text-input {
  resize: vertical;
  min-block-size: 6lh;
  line-height: 1.4;
}
/* On a phone the compose sheet is a page for writing on, and the box takes it.
 * Six rows in a sheet that rose to its content left a short box above a
 * keyboard, and the sheet's own resize handle is a mouse affordance. The sheet
 * is given a height (dvh, so it gives way when the keyboard opens) and the box
 * grows into every pixel of it the heading, the note and the buttons do not
 * need. :has() rather than a class on the dialog, which element.js creates once
 * and shares between every sheet. */
@media (pointer: coarse) {
  .sheet:has(#text-form) { block-size: min(85dvh, 40rem); }
  .sheet-body:has(> #text-form) { flex: 1; }
  #text-form { flex: 1; min-block-size: 0; }
  /* Its six-line floor goes here, since growing is what sizes it now: on a
   * landscape phone the sheet's height is under six lines plus the heading
   * and the bar, and the floor ran the box over the note beneath it. */
  #text-form .text-input { flex: 1; resize: none; min-block-size: 3lh; }
}
.message-text {
  margin: 0;
  font-family: inherit;
  font-size: var(--fs-0);
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  /* It is the done screen's media block, which grows into the card's slack
   * and yields first, down to .card-media's own floor. Filling the slot is
   * this box's job; scrolling inside it is the last resort. */
  flex: 1 1 auto;
  min-block-size: 0;
  overflow: auto;
  padding: var(--sp-2) var(--sp-3);
  background: var(--surface-sunken);
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
}
.message-text:focus-visible { outline: none; box-shadow: var(--focus-ring); }

@media (max-width: 30rem) {
  .card { padding: var(--sp-4); gap: var(--sp-3); }
  .card-body, .card-copy { gap: var(--sp-3); }
  .card-actions { padding-block-start: var(--sp-3); }
  /* .sas-tile { flex: 1 1 40% } used to live here to force 2x2 on a phone.
   * The grid does that at every size now, so only the gap is worth trimming. */
  .sas-grid { gap: var(--sp-2); }

}

/*
 * The height counterpart, and the query this stylesheet did not have.
 *
 * Every breakpoint here used to be about width, which is the axis a phone
 * makes obvious and the one this component was never actually short of. The
 * failure mode was always vertical -- a wide, short laptop window has plenty
 * of room for the text and none for the padding around it, and the first thing
 * to go was whatever sat at the bottom of the card. Trading generous spacing
 * for a screen that fits is the right way round: the padding is a comfort and
 * the content is the point.
 */
@media ${BREAKPOINT_SHORT} {
  .card { padding: var(--sp-4); gap: var(--sp-3); }
  .card-body { gap: var(--sp-3); }
  .card-actions { padding-block-start: var(--sp-3); }
  .outcome { padding: var(--sp-3); }
  .qr { block-size: min(12rem, 100%); }
  /* Higher than the pairing QR here too, for the reason on the base rule --
   * but back on .qr's plain 7rem floor. The base rule's 40vh floor is a
   * demand, and a short card cannot meet it: at 1280x620 it made the stage
   * 248px in a media column with less than that to give, and the caption
   * under it painted across the speed control. Legal to every assertion in
   * check-layout.mjs, and visible in the first screenshot. */
  .beam-stage { block-size: min(18rem, 100cqi); min-block-size: 7rem; }
  /* The scan panel joins them, and for the same reason spelled out on the
   * wide-branch rule below: height is the scarce axis here, so it has to be
   * the one that governs, with inline-size released so aspect-ratio can
   * derive it. It keeps its own floor rather than taking the QR's cap -- 8rem
   * is where a viewfinder stops being aimable, and unlike a code there is
   * nothing here that has to resolve. */
  .scan-panel { block-size: min(12rem, 100%); inline-size: auto; }
  .transfer-pct { font-size: var(--fs-3); }

  /* Callouts keep their colour, border and every word, and give up eight
   * pixels of padding each. It was written when the beam send screen carried
   * two of them, and on a 1280x620 laptop that was the last 6px between that
   * screen and a scrollbar; the SAS and path callouts on the network screens
   * still take the same saving. Exactly the trade the card padding above
   * makes, and for the reason written there: the padding is a comfort, the
   * content is the point. */
  .callout { padding: var(--sp-2) var(--sp-3); }

  /* The whole step-rail branch that used to live here is gone with the rail
   * itself -- it collapsed the three labelled pills to bare dots to buy back
   * ~50px of a 258px content box. A 3px hairline has no height to buy back. */

  /* The media floor is the first thing to give when height is the scarce axis.
   * It exists to stop the heading jumping between screens, which is a comfort;
   * a screen that fits is the point. This is the same trade the padding above
   * makes, and the reason that comment is written where it is. */
  .card-media { min-block-size: 0; }
}

/*
 * Short AND narrow: a 360x640 phone, the small end of what Android still
 * ships. Each branch above answers one axis and assumes the other has slack,
 * so here the copy column kept the narrow branch's 12px gaps while the media
 * above it had already given up everything down to the pairing QR's floor --
 * and the send screen scrolled by 2px in both engines. The gaps between the
 * copy's blocks are what is left to give; the QR's floor is not, because a
 * code that does not resolve fails the one job that screen has.
 */
@media ${BREAKPOINT_SHORT} and (max-width: 30rem) {
  .card-copy { gap: var(--sp-2); }
}

/*
 * Wide and short: media beside the words instead of above them.
 *
 * A laptop in landscape is short of height with several hundred horizontal
 * pixels to spare, so a single column scrolls next to an empty margin -- the
 * layout refusing to use the axis it has plenty of. The send screen scrolled
 * 303px internally in exactly that window.
 *
 * The media query is interpolated from src/web/tokens.js at build time,
 * so there is one definition shared with site/styles.css. CSS cannot read
 * a custom property in a media query, so build-time interpolation is the
 * only single-home option.
 */
@media ${BREAKPOINT_WIDE} {
  /*
   * A grid now, where it was a flex row of media and copy, because the heading
   * is a third child and belongs at the head of the copy column: a row of three
   * would put it in a column of its own.
   *
   * The four rows centre the heading and the copy as one block beside the
   * media, which \`safe center\` on the copy column did when the heading was
   * inside it. The outer two are 1fr spacers, the copy's is
   * \`minmax(0, max-content)\`: it takes what it needs while there is room and
   * gives way to zero when there is not, so a long column scrolls inside its
   * own track, from the top, with the heading still above it -- the clipped-
   * above failure \`safe\` was written for cannot arise, because nothing is
   * centred inside the box that scrolls.
   *
   * \`row-gap: 0\` because a gap would also fall between the empty spacer
   * rows; the heading carries the one space it needs as padding.
   */
  .card-body.has-media {
    display: grid;
    grid-template-columns: minmax(0, 22rem) minmax(0, 1fr);
    grid-template-rows: 1fr auto minmax(0, max-content) 1fr;
    column-gap: var(--sp-5);
    row-gap: 0;
  }
  .card-body.has-media > .card-media { grid-area: 1 / 1 / 5 / 2; }
  .card-body.has-media > .card-title { grid-area: 2 / 2 / 3 / 3; padding-block-end: var(--sp-4); text-align: start; }
  .card-body.has-media > .card-copy { grid-area: 3 / 2 / 4 / 3; }
  .card-body.hero-first > .card-copy { align-items: stretch; text-align: start; }
  .card-body.hero-first .path-badge { align-self: flex-start; }
  .card-body.hero-first .done-meta { justify-content: flex-start; }
  /* The floor is a stacked-layout concern only: in two columns the media
   * column already stretches to the row's height, so reserving a minimum
   * would be reserving space the layout has given it anyway. */
  .card-media { flex: 0 1 22rem; align-items: center; min-block-size: 0; }
  /* Centred against the media column beside it, which .card-media's own
   * justify-content already is. Top-aligned, three short lines of copy sat
   * against the top of a 600px row with the SAS tiles floating at its middle
   * -- two columns that had visibly not been laid out together. In one column
   * this changes nothing: the copy hugs its content there (grow 0) and there
   * is no slack to centre within. */
  /*
   * \`safe center\`, and the keyword is the whole point rather than a nicety.
   *
   * Plain \`center\` distributes overflow to BOTH ends, and the start end of a
   * scroll container is not reachable -- scrollTop 0 is already the top, so
   * anything pushed above it can never be scrolled back to. On a landscape
   * phone (800x360) the copy column gets 111px and beam's content wants 213,
   * and the measurement was unambiguous: the column ran y=110..221 while its
   * <h2> sat at y=8 and the encryption callout at y=46, both off the top and
   * unreachable. The screen looked like it had lost its heading, which is
   * exactly what it had done.
   *
   * \`safe\` falls back to flex-start the moment the content overflows, so the
   * column reads from the top and the rest is a scroll away. Centred still,
   * whenever there is room to centre -- which is every other viewport in
   * check-layout.mjs, so this changes nothing anywhere it was already right.
   * Both engines were checked for support before this shipped.
   */
  .card-copy { flex: 1 1 20rem; justify-content: safe center; }

  /* Height stops being the scarce axis in two columns, so the QR goes back to
   * filling the width it is given. */
  /*
   * Left-aligned in its column rather than centred, and bigger than the base
   * rule allows -- there is width to spare in this layout and a larger code
   * is easier to scan across a desk.
   *
   * What it must NOT do is pin the inline size, which is what this rule used
   * to say (\`block-size: auto; inline-size: 100%\`). .card-media is
   * flex: 1 100 auto and gives way readily, so on a short window the box was
   * squeezed on the block axis while its width stayed nailed to the column:
   * check-layout.mjs measured 352x306 at 1280x620, in both engines. A QR is
   * square or it is a QR with a white band down one side, because
   * preserveAspectRatio pins the code to the corner of whatever box it is
   * handed. So this raises the block cap and lets aspect-ratio derive the
   * width, exactly as the base rule does.
   */
  .qr, .beam-stage { block-size: min(22rem, 100%); margin-inline: 0; }
  .beam-stage { block-size: min(30rem, 100%); }

  /* The scan panel, same treatment and the same reasoning. This is the branch
   * that exposed the bug: at 1280x620 the panel measured 352x302 in both
   * engines, its width nailed to the 22rem column while the block axis gave
   * way -- the 352x306 QR failure, on a different element, five hundred lines
   * further down the file. It stays centred rather than taking the QR's
   * margin-inline: 0, because a viewfinder centred in its column is where a
   * person expects to aim and a code pushed left is easier to hold a phone up
   * to. */
  .scan-panel { block-size: min(22rem, 100%); inline-size: auto; }
}


/*
 * The SAS tiles on a small phone, which is the one screen where trimming
 * padding was not enough.
 *
 * Four tiles at their full size, a two-line heading and the "if these differ"
 * warning together overflow a 390x844 viewport, and the warning is the half
 * that was being cut -- the sentence that tells a person what the screen is
 * FOR. Shrinking the tiles is the right trade: the emoji is decoration and the
 * word underneath is the content (see view.js), so the tile can lose a few
 * millimetres without losing anything a person reads aloud.
 */
@media (max-width: 26rem) {
  /*
   * h2 used to drop to --fs-0 here, and that inverted the type hierarchy on
   * the smallest screen in the app: the heading became the same size as body
   * text while .filename, at --fs-0 and weight 600, became the heaviest thing
   * on the card. So on a 390px phone the most prominent line on the verify
   * screen was the name of the file, and the sentence saying what to do with
   * it was not.
   *
   * The heading keeps its size. The pixels it costs come from the tiles above
   * and from the copy column's line height instead, neither of which is
   * carrying the screen's meaning.
   */
  .card-copy { line-height: 1.45; }
}

/*
 * One rule, two ways to be short of room. This was declared identically in
 * both blocks above -- once against height and once against width -- which is
 * two places to edit a decision made once.
 *
 * The trade: the path badge keeps its label and loses its explanatory
 * sentence. That sentence is the third time the same fact is stated (the toast
 * announces the route, the badge names it, this explains it) and it was
 * costing 40px that the "if these differ" warning needed. The badge stays --
 * losing the fact would be a different and worse trade.
 */
@media ${BREAKPOINT_SHORT}, (max-width: 26rem) {
  .path-info .note { display: none; }
}

/*
 * The touch branch.
 *
 * pointer: coarse rather than a width breakpoint, because every rule in here
 * answers a question about the input device and not about how many pixels it
 * has -- a tablet is as wide as a laptop and still has a thumb, and a laptop
 * with a touchscreen is still being driven by a trackpad.
 *
 * This block used to be one line, shrinking .dropzone's padding on the
 * reasoning that a touch device cannot drag and so should not spend the
 * landing screen's tallest element on a drag target. Half of that survives:
 * the box is still the tallest thing on the choose screen, and it still gets
 * less padding here. The other half turned out to be the wrong fix for the
 * right complaint. The box is not the problem -- it is the only element on
 * that screen big enough to hit without looking -- so it is now a button that
 * picks a file (view.js's dropzone()) rather than a smaller version of
 * something inert.
 */
@media (pointer: coarse) {
  /*
   * The box fills the slot it is given, instead of floating in the middle of
   * it.
   *
   * .card-media is a column flex container with justify-content: center, so
   * every child is centred on the BLOCK axis and takes only its content
   * height. That is right for the QR and the viewfinder, which have a fixed
   * shape and must keep it -- check-layout.mjs asserts the QR is square. It
   * was wrong for the dropzone, and the pictures are what showed it: at
   * 834x1112 the choose screen was a small dashed box adrift in ~600px of
   * white, and at 390x844 about 380px of it.
   *
   * The comment on .card-media's flex-shrink already claims this space gets
   * "filled with the screen's own subject", so "the dropzone becomes a target
   * worth aiming at". That was the intent and it never actually happened --
   * growing the media SLOT does nothing if the thing inside it is centred at
   * its natural height. This is the missing half, and it only matters on a
   * pointer that has to hit the thing: a mouse can click a 60px box exactly,
   * a thumb aims for whatever is biggest.
   *
   * Scoped to .dropzone, not to .card-media's children, precisely so the QR
   * and the camera keep the shape they are asserted to have.
   */
  /* :not(.scan-panel), because "fill the slot" is advice for a box with no
   * shape of its own. The scan panel is square and says so where it is
   * defined; letting flex-grow reach it settles the block axis before
   * aspect-ratio can, which is the same class of bug as the 352x306 QR seen
   * from the other end. Both halves are needed -- the padding here is still
   * right for it, only the flex is not. */
  .dropzone { padding: var(--sp-5) var(--sp-4); }
  .dropzone:not(.scan-panel) { flex: 1 1 auto; }

  /*
   * 2.75rem is 44px, which is the floor every platform guideline names, and a
   * floor is not a target. It is the size below which a control is reported
   * as a defect, reached by a thumb on a still phone held in two hands. 3rem
   * is 48px, which is Android's own recommendation and what the same thumb
   * wants while walking. The cost is 4px per button on a screen that has at
   * most three of them; the card's padding below gives back three times that.
   */
  .btn, .card-actions .btn { min-block-size: 3rem; }

  /*
   * The card gives up --sp-6 (32px) of padding for --sp-4 (16px), so 32px of
   * vertical room comes back to the content -- which on the verify screen is
   * most of what the "if these differ" warning needed at 390x844, and on
   * beam-receive is most of what put Accept below the fold.
   *
   * The border and radius stay. A card that loses its edge on a phone stops
   * reading as a single object holding one step of a flow, and the step rail
   * is drawn against this element's top edge.
   */
  .card { padding: var(--sp-4); gap: var(--sp-3); }
  .card-actions { padding-block-start: var(--sp-3); gap: var(--sp-2); }
}

/*
 * A phone on its side: the action bar stops spanning the card.
 *
 * The wide branch above puts the media beside the words, which is right, and
 * leaves the action bar underneath both -- which on a laptop is right too and
 * on a phone held sideways is the layout's last piece of waste. Measured at
 * 800x360 with everything else on this page already applied: a 64px row plus
 * a 12px gap, running the card's full 734px, holding two buttons 82px wide.
 * Seventy-six pixels of the scarce axis for 165px of content on the axis
 * there is plenty of.
 *
 * So the card becomes a grid here and the bar moves into the second column,
 * under the copy it belongs to. The media column then spans both rows and
 * takes the card's whole height: the scan panel and the QR went from 182px
 * square to 258, which on a 360px-tall screen is the difference between a
 * viewfinder you aim and a thumbnail you hunt for. The copy column gains the
 * height too (182 -> 194), and the divider .card-actions already draws now
 * separates the copy from its own buttons rather than cutting the card in
 * half beneath a camera.
 *
 * .card-body is \`display: contents\` rather than a third grid item, because
 * the two columns have to be siblings in ONE grid for the media to span the
 * action row -- a nested grid can only ever be as tall as the body box. The
 * div carries no semantics of its own, so removing its box removes nothing
 * else. Its \`.has-media\` class is what makes this safe to key on: a screen
 * with no media keeps its box and spans both columns, because a single copy
 * column pinned to the right half of a landscape card with an empty left half
 * is worse than the stacked layout it replaced.
 *
 * The rail is not a consideration here and that is worth stating, because it
 * looks like it should be: it is \`position: absolute\` against the card, so it
 * is not a grid item, does not occupy a row, and does not need one reserved.
 *
 * 18rem, not the 22rem the wide branch hands the media column. The box in it
 * is capped by aspect-ratio on the SHORT axis at this shape -- 258px of
 * height at 800x360 -- so every pixel of column past 258 was empty, and 22rem
 * (352) left 94 of them beside a copy column that was scrolling. 18rem (288)
 * still clears the box at every viewport in this band and hands the rest to
 * the copy, which is what takes the second column from 358px wide to 422 and
 * the action bar from two rows to one on the accept screen -- the one screen
 * in the app where the two buttons mean opposite things and must be read
 * together. Narrower than 18rem starts cropping the box itself.
 *
 * \`row-gap: 0\`, deliberately, and the spacing is not lost: .card-actions
 * carries its own padding-block-start above its divider, so a row gap here
 * would draw the line 12px away from what it separates. The column gap is the
 * wide branch's --sp-5, unchanged.
 */
@media ${BREAKPOINT_FLAT} {
  /*
   * Three columns, not two, and the middle one is usually zero.
   *
   * It holds the controls slot -- beam-send's speed picker and its readout --
   * BESIDE the buttons rather than above them, and that placement was measured
   * rather than assumed. A third grid ROW was tried first and is worse by the
   * arithmetic that decides this: side by side the bottom row is
   * max(controls, buttons), stacked it is their sum. At 800x360 the controls
   * wrap to 108px and the bar is 64, so beside costs 108 and above costs 172 --
   * the copy column came out at 150px one way and 106 the other, against 194
   * with no controls at all.
   *
   * \`auto\` because on the seven screens with no controls the element is
   * \`display: none\` (.card-controls:empty), which takes it out of the grid and
   * collapses the track to nothing -- those screens lay out exactly as they did
   * before the slot existed. What is left over is one --sp-5 column gap
   * spanning nothing, and it stays there deliberately: 24px on the axis this
   * shape has 800 of is not worth a second grid definition, and the
   * alternative -- switching the template on a class -- puts a layout decision
   * back in view.js, which is the thing this slot exists to take out of it.
   *
   * The media track is a bare \`18rem\` and NOT \`minmax(0, 18rem)\`, which is the
   * bug this arrangement introduced and then fixed. A minmax with a zero floor
   * gives way to the auto track beside it, so the controls' max-content pulled
   * the media column down to 186px while the box in it stayed 258 tall: the
   * beam QR came out 186x258, which is the 352x306 failure the square
   * assertion in check-layout.mjs was written for, on a third element. Pinned,
   * the track cannot be the one that yields.
   *
   * 13rem on the button track for a reason worth a line, because it looks
   * arbitrary and one pixel decided it: Cancel and Details are both ghosts and
   * measure 82 and 83 with a --sp-3 gap, so 177px puts them on one row and
   * 176 stacks them into a 108px column. A floor of 11rem is 176.
   */
  /* A heading row on top of the second and third tracks, which the copy used
   * to start at. It is \`auto\` and the copy's row the one that gives way, so
   * the question is never what scrolls. */
  .card {
    display: grid;
    grid-template-columns: 18rem auto minmax(13rem, 1fr);
    grid-template-rows: auto minmax(0, 1fr) auto;
    column-gap: var(--sp-5);
    row-gap: 0;
  }

  .card-body.has-media { display: contents; }
  .card-body.has-media > .card-media { grid-area: 1 / 1 / 4 / 2; }
  .card-body.has-media > .card-title { grid-area: 1 / 2 / 2 / 4; padding-block-end: var(--sp-3); text-align: start; }
  .card-body.has-media > .card-copy { grid-area: 2 / 2 / 3 / 4; justify-content: flex-start; }
  .card-controls { grid-area: 3 / 2 / 4 / 3; }
  .card-actions { grid-area: 3 / 3 / 4 / 4; }

  /* A row here, a column everywhere else: wrapping, because the track it is
   * in is about 190px at 800x360 and the label, the select and the "shown in
   * full N times" line want nearer 400. It comes out two or three lines deep,
   * which is the height this branch pays and the reason it is beside the
   * buttons rather than above them -- see the arithmetic above.
   *
   * Baseline rather than centre, for .masthead's reason: these are pieces of
   * type and a shared baseline is what makes them read as one object rather
   * than as a control with a caption parked near it. No border of its own --
   * the divider belongs to .card-actions and stays with the buttons, because
   * this slot is not a second action bar and must not grow to look like one. */
  .card-controls {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-2) var(--sp-3);
    padding-block-start: var(--sp-4);
  }

  /*
   * Three buttons wrapped this bar onto two rows at 800x360 and took 59px out
   * of the copy column beside it; two fit on one. "Take a photo" is the one to
   * go: it is a second way to start a send, next to "Send a file" which is the
   * first, and framing a photo is a thing done with the phone upright. It
   * comes back the moment the phone is turned back -- this hides a duplicate
   * route, never the only route to anything.
   *
   * A rule here rather than a branch in view.js's choose(), so the vnode shape
   * stays identical across orientations -- the same discipline this component
   * already holds for pointer. \`display: none\` and not visibility or opacity:
   * it has to leave the tab order and the accessibility tree with the pixels,
   * or a rotation leaves a control that can be focused and cannot be seen.
   */
  #btn-photo { display: none; }

  /* The speed row without its visible label, which is the one word this
   * track cannot afford: wrapped onto its own line it made the controls 174px
   * tall and the copy beside them scroll by 36. The readout under the segments
   * still says what they are, and the label stays the radio group's accessible
   * name -- aria-labelledby reads a node that is not rendered. */
  .beam-fps-label { display: none; }

  /* An 8rem basis for the bar's buttons here, not the 12rem they take
   * everywhere else. This bar is the third grid track, about 400px at
   * 800x360, so 12rem beside a ghost wraps any pair whose ghost is long: Copy
   * and Receive something else measured 192 + 12 + 203 against 398, and the
   * second row cost the copy column beside it 63px. The primary still grows
   * to fill what the row leaves. */
  .card-actions .btn { flex-basis: 8rem; }
  /* A rule used to sit here giving the beam screens' filename order: 1, so
   * that in landscape the keep-it-on-screen callout was not the line pushed
   * below the fold. The filename now shares a line with the Not-encrypted tag
   * inside .beam-meta, and BEAM_WARNING left the screen for the sheets, so
   * beam's copy fits this column and there is nothing left to reorder. */


  /* No media: one column across all three tracks, and the bar back underneath
   * it. The sibling combinator rather than a second class, because
   * \`has-media\` already records the fact and a screen should not have to say
   * it twice. */
  .card-body:not(.has-media) { grid-area: 1 / 1 / 3 / 4; }
  .card-body:not(.has-media) ~ .card-actions { grid-area: 3 / 1 / 4 / 4; }
}

/*
 * Inside the app: the screens lose the card and fill the window.
 *
 * The card is what says "a widget on a web page": a floating box with a border,
 * a shadow and a page behind it. app/src/shell.js puts shell="app" on the host
 * and owns everything around it, so here the same tree draws edge to edge with
 * the action bar at the bottom of the window.
 *
 * An attribute and these rules, and never a branch in view.js. The vnode tree
 * must be the same shape on both, or canReuse would lose the adopted <svg>,
 * <video> and <canvas> by position, and the site would no longer be checking
 * the app's screens simply by being checked.
 *
 * \`:host([shell="app"]) .card\` outranks every plain \`.card\` padding rule in
 * the media queries above, so this padding holds at every size. The safe-area
 * insets are the shell's, on .app in app/styles.css: they have to clear the top
 * bar as well, and the bar is not in here.
 */
:host([shell="app"]) .card {
  background: none;
  border: none;
  border-radius: 0;
  box-shadow: none;
  padding: var(--sp-3) var(--sp-4) var(--sp-4);
  /* The width the site's column opens to on a wide window. A maximised desktop
   * window with no limit left a 22rem media box against one edge and the action
   * bar a thousand pixels from it. */
  inline-size: min(100%, 62rem);
  align-self: center;
}
/* The inset was the card's corner radius, and there is no corner any more. */
:host([shell="app"]) .rail { inset-inline: 0; }

/*
 * What gives a web page away under a finger or a mouse, said here as well as on
 * the app's body in app/styles.css because :host is \`all: initial\` and inherits
 * none of it: a long press selecting a button's label, the tap highlight, an
 * I-beam over a heading, a hand over every button where a desktop app shows the
 * arrow, and the stretch at the end of a scroll. Not on the site, where a page
 * that behaves like a page is right.
 *
 * overscroll-behavior is not inherited, hence the universal rule below; nothing
 * else in this file sets it. The beam stage keeps its zoom cursors, which say
 * what a click will do.
 */
:host([shell="app"]) {
  -webkit-user-select: none;
  user-select: none;
  cursor: default;
  -webkit-tap-highlight-color: transparent;
}
/* Under a finger only. Measured in Chromium: a scroller with a non-auto value
 * loses subpixel text, so the same rule everywhere turned the copy column's
 * text from ClearType to greyscale on a Windows desktop, where a mouse draws no
 * stretch for it to stop. A phone draws its text greyscale regardless. */
@media (pointer: coarse) {
  :host([shell="app"]) * { overscroll-behavior: none; }
}
:host([shell="app"]) :is(.btn, .dropzone, .segment, summary) { cursor: default; }
/* Text worth copying opts back in: the code and the digest (each has a Copy
 * button, and a person may want part of one), a received message, where it was
 * saved, and the failure text kept for a bug report. app/src/main.js offers the
 * context menu on exactly what this leaves selectable. */
:host([shell="app"]) :is(.code, .message-text, #done-location, .path-debug, .error-detail > p, input:not([type="radio"]), textarea) {
  -webkit-user-select: text;
  user-select: text;
  cursor: text;
}
:host([shell="app"]) :is(a, img, svg) { -webkit-user-drag: none; }
/* With no page chrome above it the media slot is taller than the window is wide,
 * so height stops being the scarce axis -- check-layout measured the stage
 * 328x416 at 360x800, a white band under the code. That used to be answered here
 * with a cap of 100vw less the gutters, and the 100cqi cap beside .qr's base rule
 * now answers it at every layout, this one included. The app copy was more
 * specific than that rule and so replaced it rather than joining it, and 100vw is
 * no cap at all on a laptop: the beam stage came out 352x480 in the wide
 * branch's 22rem column. */
@media ${BREAKPOINT_FLAT} {
  /* 18rem being the media track of this branch, above. */
  :host([shell="app"]) .qr,
  :host([shell="app"]) .beam-stage:not([aria-pressed="true"]) { max-block-size: 18rem; }
}

/* Absent from the pre-restyle stylesheet entirely: every transition and the
 * pairing shimmer are motion, and someone who has asked the OS to reduce
 * motion should get a UI that still communicates state (colour, text) without
 * moving anything to do it. */
@media (prefers-reduced-motion: reduce) {
  /* animation-delay too, and ::before, ::backdrop with it: a zero-length
   * animation still waits out its delay, and with fill-mode both that holds
   * the third SAS tile invisible for 120ms of nothing. */
  *, ::before, ::backdrop {
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    animation-iteration-count: 1 !important;
  }
  .bar.indeterminate .bar-fill { animation: none; width: 40%; }
}
`
