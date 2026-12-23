# The flashcards layout

The flashcards layout reviews a base's rows as spaced-repetition cards: each row is one card with a front, a back and three scheduling columns the reviewer fills in. How grades change the schedule, and the separate markdown-card syntax, live in [Flashcards and spaced repetition](../../flashcards/srs.md). Decks from Anki arrive as this layout; see [Importing an Anki deck](../../guides/importing-anki.md).

```markdown
---
type: base
view: flashcards
---
- front: hola
  back: hello
- front: casa
  back: house
```

The base is a collection: its rows sit in the file's body, as a YAML list. Both cards are new, so both are due now. Grading one writes `due`, `ease` and `interval` onto its row.

## Flashcards config keys

Every key below is a top-level frontmatter key beside `view: flashcards`. Each names a row column; the base settings panel (the gear in the toolbar) binds all of them without editing YAML.

| Key | Type | Allowed values | Default | Effect |
|---|---|---|---|---|
| `frontField` | string | any column name | `front` | Column shown first; rendered as markdown |
| `backField` | string | any column name | `back` | Column shown under the question once the card is revealed; rendered as markdown |
| `dueField` | string | any column name | `due` | Next review date, `YYYY-MM-DD` |
| `easeField` | string | any column name | `ease` | Ease factor, written by the reviewer |
| `intervalField` | string | any column name | `interval` | Interval in days, written by the reviewer |
| `bidirectional` | boolean | `true`, `false` | `false` | Review every card both ways, each with its own schedule |

A card is due when its due column is missing, empty, or a date on or before today. A card with only `front` and `back` is new and due at once; you never write `due`, `ease` or `interval` yourself.

## Review both directions

`bidirectional: true` puts every row in the queue twice: front → back and back → front. The reverse direction keeps its own schedule in companion columns named by appending `Back` to each scheduling column:

| Direction | Due | Ease | Interval |
|---|---|---|---|
| front → back | `due` | `ease` | `interval` |
| back → front | `dueBack` | `easeBack` | `intervalBack` |

The companion name always follows the configured name: `dueField: nextReview` gives `nextReviewBack`. Each direction is due on its own, so a row can be due one way and not the other. The toolbar shows **front → back** or **back → front** for the card in front of you.

## Review the cards of another base

A flashcards base can draw a deck stored in another base. `French review.md`:

```markdown
---
type: base
view: flashcards
source: base
ref: "[[French words]]"
---
```

Grades are saved in `French words`, on the row each card comes from, and so are edits, resets, deletes and changes made in the cards list. `French review` itself is never written to. The same holds for a view of a view, and for a ` ```query ` block over a base (`of: [[French words]]`, `view: flashcards`).

A column key the view leaves out (`frontField`, `backField`, `dueField`, `easeField`, `intervalField`) is taken from the base that stores the cards, whatever layout that base has, so both read one schedule. Name another `dueField`, `easeField` and `intervalField` in the view to keep a second schedule on the same cards. `bidirectional` is not taken over: set it in the view.

## Review a deck

The stage shows one card at a time and a progress meter. The card is a dashed box holding the question; reveal it and the card turns over, coming back round with the answer under a `---` rule, in full ink, while the question stays above it in muted ink. Then grade it with the row under the card. The card's own actions (sound, edit, reset, `[x]` delete) sit over its top right corner.

| Key | Action |
|---|---|
| Space | Reveal the answer (also: click the card) |
| 0 or `` ` `` | Grade **again**: you forgot it |
| 1 | Grade **hard** |
| 2 | Grade **good** |
| 3 | Grade **easy** |

The grade keys work only once the answer shows. All of them are rebindable keybindings (`flashcard-flip`, `flashcard-again`, `flashcard-hard`, `flashcard-good`, `flashcard-easy`); see [Keybindings](../../settings/keybindings.md). The grade buttons show the current key under each label. In a split, only the deck in the focused pane answers its keys, and none does while a dialog is open.

A grade moves the card out of the queue straight away and writes its new schedule to the row. The toolbar shows your position (`n / total`) and a running **again**, **hard**, **good** and **easy** tally. Its cram, shuffle and cards controls are icons: hover one for its name, and a toggle that is on is drawn in brackets. When the queue empties, the stage shows **Deck complete**; **No cards due** means nothing is due today.

Your place in a deck (position, tally, cram and shuffle state) survives switching tabs and reloading the app. It is kept per deck and per vault on this device. A review started on an earlier day starts over at the first due card; a cram carries over.

## Cram a deck

Click the cram icon (a lightning bolt) in the toolbar to review every card regardless of due date. Cram never writes a schedule.

A card stays in the cram until you grade it **easy**, and a card you miss comes back sooner than one you know:

| grade | the card comes back |
|---|---|
| again | after 2 other cards |
| hard | after 5 other cards |
| good | at the end of the round |
| easy | not again: the card is learned |

- The progress meter and the position count show the cards learned so far.
- When every card is easy, the stage shows **Cram complete**, with up to five cards that took the most tries and how many times you missed each. An empty deck shows **No cards in this deck**.
- **cram the missed ones** starts a cram of only the cards you missed at least once; **review again** crams the whole deck.
- A card added to the deck mid-cram joins the end of the round. A deleted card leaves it, and undoing the delete puts the card back on screen.
- Turning cram on or off restarts the session at the first card with an empty tally.

## Shuffle a deck

Click the shuffle icon (crossed arrows) in the toolbar to review the cards in a random order. The toolbar count reads `n / total // shuffled` while it is on, and clicking the icon again goes back to deck order.

- Turning shuffle on or off keeps the tally and starts again at the front of the new order, on the card's front face.
- Grading a card never re-deals: the rest keep their order. The same order comes back after switching tabs.
- Restarting a finished deck, or turning cram on or off, deals a fresh order.
- Shuffle works in normal review and in cram, and writes nothing to the deck.

## Ask the ai about the card in front of you

While a deck is the file you are on, every chat message carries the card on screen: its front, its back, its position, and whether the answer is showing. Ask "explain this one" or "give me a mnemonic" without pasting the card. A chat split beside the deck counts, since the deck stays the file you are on. What the block holds and how it is filtered is in [Chat](../../chat/overview.md).

## Play a card's sound

A card side that embeds an audio file (`![[hola.mp3]]`) shows a play button in the card's corner instead of the embed. It plays the sounds of the side showing, in order, or the front's again when the answer has none. Revealing the answer or leaving the card stops them, and a file that will not play says so in a toast.

## Edit, reset and delete the current card

Three buttons sit on both faces of the card under review:

- **Edit this card** opens a modal with **front** and **back** fields; saving writes the row and the card shows the new text straight away.
- **Reset this card's progress** removes its scheduling columns, the FSRS ones and the review history included (and the `Back` companions on a bidirectional deck), so the card is new again. Front, back and every other column stay.
- **`[delete]`** (Delete this card) removes the row at once and moves to the next card, with an **Undo** toast. The session total drops by the deleted card's remaining reviews.

Each of the three buttons, and grading, is ignored until the previous edit, reset or delete has reloaded the deck, so a second click never lands on a card that has already moved. One pressed right after a grade waits for that grade to reload the deck.

## Manage every card in the deck

Click the cards icon (stacked layers) in the toolbar to open the **edit cards** modal. It has two tabs.

**cards** lists every card with editable front and back cells (markdown preview, raw text while focused). Drag the `#` handle to reorder: a line marks where the card lands, before any card or after the last, and Escape cancels the drag. Up and Down on a focused handle move the card one place. Each row has reset and delete buttons, and a draft row at the bottom adds a card: Enter in front moves to back, Enter in back adds it. **reset all progress** in the footer resets every card after a second click within four seconds.

**bulk add** creates many cards from pasted text, one card per line, front and back split at the first separator:

| Separator | Splits on |
|---|---|
| auto | the first of tab, `:::`, `::`, `\|`, `–`, `:`, `,` found in the line |
| tab | a tab |
| `:::`, `::`, `:` | that run of colons |
| `\|` | a pipe |
| `,` | a comma |
| `–` | an en dash |

A line with no separator becomes a card with an empty back; a line with an empty front is skipped. A live preview marks cards with no back before you add them.

The modal saves each edit as you make it and refreshes the review queue when it closes.

## Silent failures

- A deck whose cards are notes (`source: notes`, or a base that draws notes) is practice only: grades are not saved, and the edit, reset and delete buttons and the cards icon are hidden. Store the cards as rows of a base to schedule them.
- The layout ignores the base's `filters`, `sort` and `limit`; every row is a card.
- Cram never saves a schedule. A deck reviewed only in cram is still due afterwards.
- A deck in an embedded ` ```query ` block sends no card to chat, and its shuffle starts over each time the block mounts.
- A deck whose file is hidden from the ai sends no card to chat (see [Visibility](../../vault/visibility.md)).
- The `flashcards` tag plays no part here. It only selects notes for markdown cards, described in [Flashcards and spaced repetition](../../flashcards/srs.md).

## How it works

`BaseView` renders flashcards full-pane: it hands `FlashcardsView` the base's resolved rows (`data().rows`) and skips `runView`, which is why filters, sort and limit do not apply. Field names come from the `ViewConfig` that `parse.ts`'s `normalizeView` builds.

The queue is pure and unit-tested in `flashcardsQueue.ts`: `buildQueue` (due filter, cram, bidirectional), `backField` (the `Back` suffix), `nextPosAfterGrade`, `itemKey` (`<rowIndex>:<dir>`, the key a cram keeps each card by), the cram order (`cramRequeue` with its `CRAM_GAPS`, `reconcileCramOrder` for a deck that changes mid-cram, `hardestCards` for the done screen, and `cardPrint` with `remapByPrint` and `remapCram`, which carry the cram's keys to each card's row when rows move), the pending-grade overlay (`withoutPending`, `livePending`) that hides a graded card until the refetch brings its new due date, `shuffleQueue`, which orders the queue by a hash of the session's seed and each card's `itemKey`, so a card leaving the queue leaves the rest in place, and the per-base-path session store (`loadSession`, `saveSession`), which keeps the seed as `shuffle` (null for deck order) and the cram's `order`, `misses` and `only`, and writes each session through to `localStorage` under `bismuth.flashcards.session:<base path>::<backend address>`; `sessionForToday` starts a review saved on an earlier day over. `flashcardsActions.ts` holds `scheduleColumns`, `resetKeys` and `stripSchedule`. `cardSounds.ts` takes the audio embeds out of a side's text for `PlaySoundButton`.

Writes go by row index to the base file that stores the cards. For a view over another base, `BaseView` finds that file from the resolved rows (`storedRowsPath` in `deckSource.ts`: every row stored in one file, each at its own index) and reads its config with them, so `withDeckColumns` can fill the column keys the view leaves out; `FlashcardsView` gets the file as `deckPath`. When no file fits or it cannot be read, the deck is `readOnly`. The calls are: a grade is `POST /cards/review` with `file` and `index` (`api.reviewCardRow`, which runs `applyReviewToRow` in `core/src/srs/reviewRow.ts`); edits and resets are `api.rowUpdate`, reset all is `api.rowUpdateMany`, adds are `api.rowCreate`, deletes `api.rowDelete`, reorders `api.rowReorder`. The bulk parser is `parseBulk` in `cardsEdit.ts`. `CardsListEditor` drags the `#` handle with pointer events, which the desktop app's WKWebView delivers where HTML5 drag-and-drop does not, sharing its slot and edge-scroll geometry with the book's page sorter in `pageSortDrag.ts`.

After an edit, reset or delete the layout awaits `onReviewed`, which BaseView wires to `revalidateAfterWrite`: it marks this base's document and rows entries stale (`RowCache.markStale`) before refetching, and has the rows request skip any `/rows` call already in flight, because the write's SSE version bump can arrive after the write's own response and both caches still count as fresh at the old version until it does. The view's write lock (`writing`) holds edit, reset, delete and grade until that refetch resolves. A delete also shifts the pending-grade overlay with `reindexPendingAfterDelete`, so an in-flight grade keeps hiding the card it graded rather than the row that slid into its index.

`FlashcardsView` publishes the card on screen to `publishFlashcard` in `app/src/chat/chatContext.ts`, keyed by the deck's base path, and clears it when no card shows or the view unmounts; `chatSession.ts` reads it with `getFlashcard(activeFile)` at send time.

Source: `app/src/bases/FlashcardsView.tsx`, `app/src/bases/cardSounds.ts`, `app/src/bases/PlaySoundButton.tsx`, `app/src/chat/chatContext.ts`, `app/src/bases/flashcardsQueue.ts`, `app/src/bases/flashcardsActions.ts`, `app/src/bases/EditCardsModal.tsx`, `app/src/bases/CardsListEditor.tsx`, `app/src/bases/pageSortDrag.ts`, `app/src/bases/paneKeys.ts`, `app/src/bases/cardsEdit.ts`, `app/src/bases/BaseView.tsx`, `app/src/bases/deckSource.ts`, `core/src/routes/bases.ts`, `core/src/srs/reviewRow.ts`
