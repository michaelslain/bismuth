// app/src/editor/harper.ts
// CM6 spell + grammar checking via Harper (WASM, in-browser). App-only: never
// import this from core/ (the $bunfs WASM path bug). The pure offset/body/store
// logic lives in sibling modules and is unit-tested headless; this file is the glue.
//
// `checkText` is the check itself, for any text. A CodeMirror editor draws what it finds through
// `harperSpellcheck` (a note) or `fieldSpellcheck` (every other markdown field); the plain inputs
// (editor/inputSpelling.ts) and the rich-text field (milkdown/spelling.ts) draw it themselves.
//
// Diagnostics carry quick-fix actions; the right-click menu that surfaces them is
// the shared editorContextMenu (editor/contextMenu.ts), so spelling, grammar, and
// property menus all look identical. Hover tooltips are suppressed (tooltipFilter).
import { createEffect, createRoot, on } from 'solid-js'
import { linter, type Diagnostic, type Action } from '@codemirror/lint'
import { syntaxTree } from '@codemirror/language'
import { ViewPlugin, type EditorView } from '@codemirror/view'
import type { Extension } from '@codemirror/state'
import { WorkerLinter, Dialect, SuggestionKind, type Lint } from 'harper.js'
// Harper 2.x requires a BinaryModule to construct a Linter. The `harper.js/binary`
// subpath ships a ready-made module that loads the WASM from its own URL — which is
// exactly why vite.config.ts excludes `harper.js` from pre-bundling (so the WASM
// path resolves correctly at runtime).
import { binary } from 'harper.js/binary'
import { scalarToUtf16 } from './harperOffsets'
import {
    HARPER_KEY,
    loadHarperState,
    addWord,
    removeWord,
    addIgnoredLint,
    normalizeDictWord,
} from './harperStore'
import { columnHostFacet, noteViewOf } from './columnHost'
import { relintNeedsRefresh, requestRelint } from './relint'
import { relintAllEditors } from '../editorRegistry'
import { settings } from '../settings'
import { inAddress, inQuote } from './address'
import { spellingOn, spellcheckKeyChange } from './noteSpellcheck'

// markClass per Harper diagnostic, chosen by lint kind: spelling vs grammar. Drives
// the squiggle color (red vs blue, styled in livePreview's theme).
const SPELL_MARK = 'spell-mark'
const GRAMMAR_MARK = 'grammar-mark'

export interface HarperOpts {
    // Returns the document char range of the prose body (frontmatter skipped).
    getBodyRange: (doc: string) => { from: number; to: number }
    // Lint-category gates, toggled independently by editor.spellcheck /
    // editor.grammarCheck. Spelling lints surface iff `spelling` (overridden per note by
    // its `spellcheck:` frontmatter key); everything else Harper flags
    // (grammar/style/agreement) surfaces iff `grammar`.
    spelling: boolean
    grammar: boolean
}

/** One thing the checker found in a text, at UTF-16 offsets of that text. */
export type TextMark = {
    from: number
    to: number
    /** The text at [from, to) when it was checked: a fix applies only while it still stands there. */
    flagged: string
    /** Spelling (a red line), else grammar or style (a blue one). */
    spelling: boolean
    message: string
    fixes: TextFix[]
}

/** A row of the right-click menu: new words for the mark, or something to do. */
export type TextFix = { name: string } & (
    | { replacement: string; run?: undefined }
    | { run: () => void; replacement?: undefined }
)

/** Which kinds of mark to give. */
export type TextCheck = { spelling: boolean; grammar: boolean }

/** Spelling lints (vs grammar/style/agreement). Drives both the squiggle color
 *  and the independent spelling/grammar enable gates. */
function isSpellingLint(lint: Lint): boolean {
    return /spell/i.test(lint.lint_kind())
}

// Module-level singleton: one WorkerLinter for the whole app. Created lazily and
// prewarmed during idle so the first lint isn't paying WASM init latency inline.
let linterInstance: WorkerLinter | null = null
let setupPromise: Promise<void> | null = null

function getLinter(): WorkerLinter {
    if (!linterInstance) {
        // Harper 2.x: WorkerLinter takes a LinterInit { binary, dialect? }. (The older
        // `{ dialect }`-only signature in early docs no longer type-checks against the
        // shipped index.d.ts — `binary` is required.)
        linterInstance = new WorkerLinter({ binary, dialect: Dialect.American })
    }
    return linterInstance
}

// Idempotent: ensures setup() has run and the persisted dictionary / ignored
// lints are loaded into the linter. Safe to await repeatedly.
function ensureSetup(): Promise<void> {
    if (!setupPromise) {
        const inst = getLinter()
        setupPromise = (async () => {
            await inst.setup()
            const { words, ignoredLints } = loadHarperState()
            // Normalize on import too, so words saved before this fix (possibly stored
            // capitalized, hence case-sensitive) become effective for every casing.
            const dictWords = [
                ...new Set(words.map(normalizeDictWord).filter(Boolean)),
            ]
            if (dictWords.length) await inst.importWords(dictWords)
            for (const blob of ignoredLints) {
                try {
                    await inst.importIgnoredLints(blob)
                } catch {
                    // a stale/incompatible ignore blob shouldn't break linting
                }
            }
        })()
    }
    return setupPromise
}

// Kick off WASM init during browser idle (falls back to a short timeout). Never
// blocks the first keystroke — the linter's {delay} also guards against that.
function prewarmOnIdle(): void {
    const start = () => void ensureSetup()
    const ric = (
        globalThis as { requestIdleCallback?: (cb: () => void) => void }
    ).requestIdleCallback
    if (ric) ric(start)
    else setTimeout(start, 600)
}

const recheckers = new Set<() => void>()

/** `check` runs when the same text may give other marks: a word added or removed, a mark ignored, a
 *  setting changed. Returns what takes it off again. */
export function onRecheck(check: () => void): () => void {
    recheckers.add(check)
    return () => void recheckers.delete(check)
}

function recheckAll(): void {
    relintAllEditors()
    recheckFields()
}

function recheckFields(): void {
    for (const check of [...recheckers]) check()
}

// A note's editor is built anew when a setting changes; a field lives on.
createRoot(() =>
    createEffect(
        on(() => [settings.editor.spellcheck, settings.editor.grammarCheck], recheckFields, { defer: true }),
    ),
)

/** Put the saved dictionary into the live linter: it can add words but not take one out. */
async function reloadDictionary(): Promise<void> {
    // Normalize + dedupe the way ensureSetup does, so re-importing can't regress a legacy
    // capitalized entry from case-insensitive back to case-sensitive.
    const words = [...new Set(loadHarperState().words.map(normalizeDictWord).filter(Boolean))]
    await ensureSetup()
    const inst = getLinter()
    await inst.clearWords()
    if (words.length) await inst.importWords(words)
    recheckAll()
}

// The jot panel is a window of its own that stays loaded, so a word added in either window reaches
// the other one's linter here.
if (typeof window !== 'undefined')
    window.addEventListener('storage', e => {
        if (e.key === HARPER_KEY && setupPromise) void reloadDictionary()
    })

/** Add a word to the personal dictionary and apply it everywhere: persist it, import
 *  it into the live linter, and re-lint every open editor so its squiggles clear at
 *  once. The single entry point for both the right-click action and the dictionary
 *  editor — keeps persistence and the live linter in lockstep on the canonical form. */
export async function addDictionaryWord(word: string): Promise<void> {
    const w = normalizeDictWord(word)
    if (!w) return
    addWord(w)
    await ensureSetup()
    await getLinter().importWords([w])
    recheckAll()
}

/** Remove a user-added word from the personal dictionary and apply it everywhere:
 *  persist the removal, re-sync the live linter, and re-lint every open editor so the
 *  word is flagged again. harper.js 2.x has no remove-single API, so the live sync is
 *  clearWords() + re-import of the survivors. Never touches the curated dictionary. */
export async function removeDictionaryWord(word: string): Promise<void> {
    removeWord(normalizeDictWord(word))
    await reloadDictionary()
}

// Minimal slice of EditorView we need to re-validate a span at apply time.
// (Narrow on purpose so the guard is pure and unit-testable without a real view.)
export interface DocSlicer {
    state: { doc: { sliceString(from: number, to: number): string } }
}

/** True iff the document still holds the originally-flagged text at [from, to).
 *  Guards out-of-band quick-fixes (surfaced via the shared right-click menu, not
 *  CM's diagnostic pipeline) against stale offsets after the doc has changed: if
 *  the user edits elsewhere before applying a fix, the baked-in offsets may now
 *  point at unrelated text, so applying the change would corrupt the document. */
export function spanStillMatches(
    view: DocSlicer,
    from: number,
    to: number,
    flagged: string,
): boolean {
    const doc = view.state.doc
    // sliceString clamps out-of-range offsets, so an offset now past EOF returns a
    // shorter string than `flagged` and correctly fails the equality check.
    return doc.sliceString(from, to) === flagged
}

/** One Harper Lint (scalar-indexed) as a mark at UTF-16 offsets of `text`, with its fixes. */
function markOf(text: string, lint: Lint): TextMark {
    const span = lint.span()
    const from = scalarToUtf16(text, span.start)
    const to = scalarToUtf16(text, span.end)
    const flagged = text.slice(from, to)
    const spelling = isSpellingLint(lint)
    const fixes: TextFix[] = lint.suggestions().map(sug => {
        const text = sug.get_replacement_text()
        const replacement = sug.kind() === SuggestionKind.InsertAfter ? flagged + text : text
        return { name: replacement === '' ? 'Remove' : `→ ${replacement}`, replacement }
    })
    // "Add to dictionary" only for spelling lints — adding a multi-word grammar
    // phrase (e.g. "a apple") as a dictionary word is meaningless and pollutes the
    // user dictionary.
    if (spelling && flagged)
        fixes.push({ name: 'Add to dictionary', run: () => void addDictionaryWord(flagged) })
    // "Ignore" this specific lint: persist its exported ignore blob.
    fixes.push({
        name: 'Ignore',
        run: () => {
            const inst = getLinter()
            void (async () => {
                await inst.ignoreLint(text, lint)
                addIgnoredLint(await inst.exportIgnoredLints())
                recheckAll()
            })()
        },
    })
    return { from, to, flagged, spelling, message: lint.message(), fixes }
}

/** What the checker finds in `text`, read as markdown, of the kinds asked for. */
export async function checkText(text: string, { spelling, grammar }: TextCheck): Promise<TextMark[]> {
    if ((!spelling && !grammar) || !text.trim()) return []
    await ensureSetup()
    const lints = await getLinter().lint(text, { language: 'markdown' })
    return lints.filter(l => (isSpellingLint(l) ? spelling : grammar)).map(l => markOf(text, l))
}

/** What a field outside a note shows for its text: the kinds the settings turn on, and nothing inside
 *  a quote, a path, an address, a link or a mention. */
export async function checkField(text: string, spelling = settings.editor.spellcheck): Promise<TextMark[]> {
    const marks = await checkText(text, { spelling, grammar: settings.editor.grammarCheck })
    return marks.filter(m => !inQuote(text, m.from) && !(m.spelling && inAddress(text, m.from)))
}

/** A mark as a CodeMirror diagnostic, its offsets moved by where the checked text starts. */
function toDiagnostic(mark: TextMark, offset: number): Diagnostic {
    const from = offset + mark.from
    const to = offset + mark.to
    return {
        from,
        to,
        severity: 'error',
        message: mark.message,
        // Spelling → red, everything else Harper flags (grammar/style/agreement…) → blue.
        markClass: mark.spelling ? SPELL_MARK : GRAMMAR_MARK,
        actions: mark.fixes.map(
            ({ name, replacement, run }): Action => ({
                name,
                apply(v: EditorView) {
                    if (replacement === undefined) return run()
                    // These quick-fixes are surfaced out-of-band via the shared right-click
                    // menu, so CM's diagnostic pipeline doesn't remap/clear them when the doc
                    // changes between lint resolution and apply. Re-validate the span: only
                    // dispatch if it still holds the originally-flagged text, else no-op.
                    if (spanStillMatches(v, from, to, mark.flagged))
                        v.dispatch({ changes: { from, to, insert: replacement } })
                },
            }),
        ),
    }
}

/** Spell check off for the whole note: writes `spellcheck: false` into its frontmatter, and the doc
 *  change re-lints it clean. */
const offForNote: Action = {
    name: 'Spell check off for this note',
    apply(v: EditorView) {
        const note = noteViewOf(v)
        const change = spellcheckKeyChange(note.state.doc.toString(), false)
        if (change) note.dispatch({ changes: change })
    },
}

/** True iff [from, to) intersects a Markdown Blockquote node in the syntax tree.
 *  Quoted text (`> …`) is someone else's prose — flagging its spelling/grammar is
 *  noise — so we drop any diagnostic landing inside a blockquote (always on, no
 *  setting). `iterate` enters nodes overlapping the range; returning false stops the
 *  walk as soon as one Blockquote is seen. */
function inBlockquote(view: EditorView, from: number, to: number): boolean {
    let hit = false
    syntaxTree(view.state).iterate({
        from,
        to,
        enter(n) {
            if (n.name === 'Blockquote') {
                hit = true
                return false
            }
            return undefined
        },
    })
    return hit
}

/** The checker as a CodeMirror extension; `source` gives the marks of a view's text. */
function proseLinter(source: (view: EditorView) => Promise<Diagnostic[]>): Extension {
    return linter(
        // Drop diagnostics inside Markdown blockquotes (`> …`): quoted prose isn't the
        // user's own writing, so spell/grammar squiggles there are noise (always on).
        async view => (await source(view)).filter(d => !inBlockquote(view, d.from, d.to)),
        {
            delay: 400,
            // "Add to dictionary" / "Ignore" mutate linter state without editing the doc,
            // so a doc-change can't trigger the re-lint that clears the mark. requestRelint
            // dispatches relintEffect; this predicate makes the lint plugin re-run on it.
            needsRefresh: relintNeedsRefresh,
            // No hover boxes anywhere — fixes are surfaced via the shared right-click
            // menu (editorContextMenu), so every diagnostic behaves the same way.
            tooltipFilter: () => [],
        },
    )
}

export function harperSpellcheck(opts: HarperOpts): Extension {
    if (opts.spelling || opts.grammar) prewarmOnIdle()
    return proseLinter(async view => {
        const doc = view.state.doc.toString()
        // The note's own `spellcheck:` key overrides editor.spellcheck for this note.
        const spelling = spellingOn(noteViewOf(view).state.doc.toString(), opts.spelling)
        // a column has no properties: all of it is body
        const { from, to } = view.state.facet(columnHostFacet)
            ? { from: 0, to: doc.length }
            : opts.getBodyRange(doc)
        const marks = await checkText(doc.slice(from, to), { spelling, grammar: opts.grammar })
        return marks.map(m => {
            const d = toDiagnostic(m, from)
            return m.spelling ? { ...d, actions: [...d.actions!, offForNote] } : d
        })
    })
}

/** Spell and grammar check for a CodeMirror field that is not a note's editor (a message, a comment,
 *  a card). It follows the settings while the field is open. `noteText`: the note whose text the field
 *  shows, for its own `spellcheck:` key. */
export function fieldSpellcheck(noteText?: () => string): Extension {
    if (settings.editor.spellcheck || settings.editor.grammarCheck) prewarmOnIdle()
    return [
        proseLinter(async view => {
            const vault = settings.editor.spellcheck
            const marks = await checkField(
                view.state.doc.toString(),
                noteText ? spellingOn(noteText(), vault) : vault,
            )
            return marks.map(m => toDiagnostic(m, 0))
        }),
        ViewPlugin.define(view => ({ destroy: onRecheck(() => requestRelint(view)) })),
    ]
}
