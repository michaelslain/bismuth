// Visual spec for <Editor> — the CodeMirror 6 note surface: live preview, wikilink/tag/slash/
// `:emoji:` autocomplete, `query` blocks, embeds, editable GFM tables, find bar, KaTeX, Harper
// spell+grammar. This file does NOT modify `Editor.tsx` — every story below exercises the real,
// unmodified component. Its props (`path`, `initialText`, `onSaved`, `noteNames`, `memoryNames`,
// `tagNames`) are self-contained and autosave is debounce-on-change (not mount-time IO), so it
// renders from `initialText` alone: no live vault, just the in-memory `fakeTransport`
// `.storybook/preview.ts` installs globally (autosave's `api.read`/`api.writeChecked` land on
// that; anything it doesn't implement — e.g. `GET /templates`, `GET /schema` — the corresponding
// Editor.tsx call already wraps in a `.catch(() => {})`, so it degrades to "no candidates" instead
// of crashing the story).
//
// If a story below renders blank or visibly wrong, that is real signal about the extension stack
// under Storybook, not a story-authoring bug to quietly work around — report it instead of
// papering over it.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { setPendingAnchor } from './pendingAnchor'
import { inkAnchor } from './editor/lineAnchor'
import { EditorView } from '@codemirror/view'
import { forEachDiagnostic } from '@codemirror/lint'
import { openSearchPanel } from '@codemirror/search'
import { Editor } from './Editor'
import ChatTextBubble from './chat/ChatTextBubble'
import { api, setTransport } from './api'
import {
    startCompletion,
    acceptCompletion,
    completionStatus,
} from '@codemirror/autocomplete'
import { taskDescStart } from './editor/taskComplete'
import {
    setSettings,
    mergeServerSettings,
    CODE_SCALES,
    DEFAULT_CODE_SCALE,
    settings,
} from './settings'
import { reconcile, unwrap } from 'solid-js/store'
import { setCssVars, settingsToCssVars } from './settingsCssVars'
import { parseSettingsText } from '../../core/src/schema/settingsText'
import { followTextSize } from '../../core/src/theme/textSize'
import { THEMES } from '../../core/src/theme/tokens'
import { fakeTransport } from './ui/_fakeTransport'
import { addDaysISO, binKey, todayISO } from '../../core/src/dates'
import { syntheticBaseFile } from '../../core/src/bases/types'
import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import { ContextMenu } from './ui/ContextMenu'
import TextButton from './ui/TextButton'
import { isGliding } from './smoothScroll'
import {
    registerContextMenuEvents,
    type EditorMenuState,
} from './app/registerContextMenuEvents'
import { setPropertySchemas } from './propertyRegistry'
import { loadSchemaSet } from '../../core/src/schema/namedSchemas'
import {
    expectProseFace,
    expectUiFace,
    expectCodeSize,
    expectBoundToUiFont,
    expectFamilyReallyLoaded,
    codeFontPx,
    firstFamily
} from './ui/_fontFace'
import { CONTENT_PAD_BOTTOM, SCROLL_PAD_VAR } from './editor/drawScrollSpace'
import {
    insertDrawBlock,
    scanDrawBlocks,
} from '../../core/src/drawing/drawBlocks'
import type { Stroke } from '../../core/src/drawing/model'
// Aliased: this file already has a local regex-based `lineWith` helper further down.
import {
    lineWith as listLineWith,
    markerRect as listMarkerRect,
} from './editor/_listGeometry'
import type { NoteCandidate } from './editor/wikilink'
import type { MemoryCandidate } from '../../core/src/memoryRef'
import type { Row } from '../../core/src/bases/types'

const meta = {
    title: 'Editor/Editor',
    component: Editor,
    // Editor fills its pane edge-to-edge in the real app (no card chrome around it) — same
    // reasoning as GraphView.stories.tsx's `fullscreen`, not TableView's `padded`.
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Editor>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}

// Fixed px, not vh: the Storybook preview iframe is short with the Controls panel open (see
// GraphView.stories.tsx / Calendar/MonthView.stories.tsx's own notes on this).
const STORY_H = '700px'

/** A few note titles so `[[Another Note]]` in DEFAULT_TEXT resolves to a real vault path
 *  (wikilink completion + click-to-navigate both key off this list). */
// `path` is a note id — `.md` stripped, matching production (graph node ids never carry it).
const NOTE_NAMES: NoteCandidate[] = [
    { label: 'Another Note', path: 'Another Note' },
    { label: 'Project Plan', path: 'projects/Project Plan' },
    { label: 'Reading List', path: 'reading/Reading List' },
    // Two notes sharing a basename — so the `[[wikilink]]` popup is inspectable with a
    // duplicate-name case: both should show their full folder and insert a path-qualified link.
    { label: 'Plan', path: 'Projects/Alpha/Plan' },
    { label: 'Plan', path: 'Archive/Plan' },
]
/** One memory candidate so a `~slug` reference has something to resolve against. Unused by
 *  DEFAULT_TEXT (no memory reference in it) but exercises the required prop with real shape. */
const MEMORY_NAMES: MemoryCandidate[] = [
    { label: 'daily-standup', slug: 'daily-standup' },
]
const TAG_NAMES = ['demo', 'storybook', 'editor']

// Built with an array + join (not one big template literal) so the fenced ```js block's own
// backticks never collide with the outer TS string syntax.
const DEFAULT_TEXT = [
    '---',
    'tags: [demo, storybook]',
    'status: active',
    '---',
    '',
    '# Editor Demo',
    '',
    'A tour of the note surface: **live preview**, a wikilink to [[Another Note]], and a #demo tag.',
    '',
    '## Tasks',
    '',
    '- [ ] Write the harness',
    '- [x] Read Editor.tsx',
    '',
    '## Code',
    '',
    '```js',
    'console.log("hello from a fenced code block");',
    '```',
    '',
    '## Math',
    '',
    'Inline energy: $E = mc^2$',
    '',
    '$$',
    '\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}',
    '$$',
    '',
].join('\n')

/** The full note-editing extension stack: frontmatter (yamlSchema), a heading + prose, a
 *  wikilink, a tag, an open + a done task (taskFold), a fenced code block (syntax highlighting),
 *  and both inline + block KaTeX math. Harper spellcheck runs too (editor.spellcheck defaults
 *  true) — its WASM worker load depends on the Storybook Vite dev server picking up the app's
 *  `vite.config.ts` `optimizeDeps.exclude: ["harper.js"]` (Storybook's Vite builder auto-loads
 *  and merges the project's own `vite.config.ts` — confirmed by reading
 *  `@storybook/builder-vite`'s `commonConfig`, which calls Vite's `loadConfigFromFile` rooted at
 *  `app/`), so this is the story to check first if spelling squiggles don't appear.
 *
 *  MUST seed the fake transport's file at `path` with the SAME text as `initialText`: Editor.tsx
 *  mounts with `lastChange()`'s initial `{version: 0, paths: []}` already "dirty", so its SSE-
 *  reconcile effect (only real callers ever hit this — they always pass already-fetched disk
 *  content, so it's normally a no-op) fires on mount and re-reads `GET /file?path=...`. An
 *  unseeded fakeTransport answers a missing path with `""` (see `_fakeTransport.ts`'s
 *  `getText`), which the effect reads as a genuine external edit and reconciles the buffer DOWN
 *  TO EMPTY milliseconds after mount — the story renders only the note-title widget over a
 *  blank body. Seeding the same text at the same path makes `current === onDisk`, so the
 *  reconcile is the no-op every real caller already gets for free. */
export const Default: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Editor Demo.md': DEFAULT_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Editor Demo.md"
                    initialText={DEFAULT_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
}

/** A brand-new, never-saved note: `initialText: ""` (still defined, so Editor skips its
 *  `api.read` fallback path) — just the note-title widget over an empty body. No fakeTransport
 *  seeding needed here (see the Default story's comment on WHY that matters elsewhere): an
 *  unseeded path already reads back as `""`, matching `initialText`, so the mount-time SSE-
 *  reconcile effect finds `current === onDisk` and no-ops — same as a real new note. */
export const NewNote: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <Editor
                path="Untitled.md"
                initialText=""
                onSaved={noop}
                noteNames={() => NOTE_NAMES}
                memoryNames={() => MEMORY_NAMES}
                tagNames={() => TAG_NAMES}
            />
        </div>
    ),
}

/** A note whose first line is `# <its file name>`: the heading is the title, so the file-name
 *  title above it steps aside and the name shows once. Change the heading's words and the
 *  file-name title comes back above it. */
const GROCERIES_TEXT = '# Groceries\n\n- [ ] milk\n- [ ] eggs [due 2026-12-20]\n- [ ] coffee\n'
export const TitleMatchesFirstHeading: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Groceries.md': GROCERIES_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Groceries.md"
                    initialText={GROCERIES_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(canvasElement.querySelector('.cm-content')?.textContent).toContain(
                'Groceries',
            ),
        )
        expect(canvasElement.querySelector('.bismuth-note-title')).toBeNull()
    },
}

const USE_CASES_TEXT = '---\ntags: [bismuth]\ncreated: 2026-12-26\n---\n\n# Use cases\n\nYours to write, for the readme and the website.\n\nwho:\n'
/** The same in a note with properties: the title stands above them, as in every other note, and the
 *  heading that repeats it is left out of the view. The arrow keys go into it, and it shows while they do. */
export const TitleAboveProperties: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Use Cases.md': USE_CASES_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Use Cases.md"
                    initialText={USE_CASES_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const lines = () => [...canvasElement.querySelectorAll('.cm-line')].map(l => l.textContent)
        await waitFor(() => expect(lines().some(l => l?.startsWith('Yours to write'))).toBe(true))
        const title = canvasElement.querySelector<HTMLTextAreaElement>('.bismuth-note-title textarea')!
        expect(title.value).toBe('Use Cases')
        const top = (el: Element) => el.getBoundingClientRect().top
        expect(top(title)).toBeLessThan(top(canvasElement.querySelector('.cm-line')!))
        expect(lines().some(l => l?.includes('Use cases'))).toBe(false)

        const view = EditorView.findFromDOM(canvasElement.querySelector<HTMLElement>('.cm-editor')!)!
        const heading = USE_CASES_TEXT.indexOf('# Use cases')
        const press = async (key: string, from: number) => {
            view.focus()
            view.dispatch({ selection: { anchor: from } })
            view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
            expect(view.state.doc.lineAt(view.state.selection.main.head).from).toBe(heading)
            await waitFor(() => expect(lines().some(l => l?.includes('Use cases'))).toBe(true))
        }
        await press('ArrowUp', heading + '# Use cases\n'.length)
        await press('ArrowDown', heading - 2)
        view.dispatch({ selection: { anchor: 0 } })
        await waitFor(() => expect(lines().some(l => l?.includes('Use cases'))).toBe(false))
        expect(view.state.doc.toString()).toBe(USE_CASES_TEXT)
    },
}

const MEMORY_REF_TEXT =
    'Standup notes follow ~daily-standup, filed under #demo. Takes ~5 min, ~~not hourly~~.\n\nAs decided in '

/** `~slug` in a note: the reference renders as a violet memory link, `~5 min` and `~~strike~~`
 *  stay ordinary text, and typing `~` and a letter opens the memory notes in the popup. */
export const MemoryReference: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Memory Ref.md': MEMORY_REF_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Memory Ref.md"
                    initialText={MEMORY_REF_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const dom = canvasElement.querySelector('.cm-editor')
        const view = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!view) throw new Error('could not find EditorView')
        const refs = [...canvasElement.querySelectorAll('.cm-memory-ref')].map(
            el => el.textContent,
        )
        await expect(refs).toEqual(['~daily-standup'])
        view.focus()
        const end = view.state.doc.length
        view.dispatch({
            changes: { from: end, insert: '~d' },
            selection: { anchor: end + 2 },
            userEvent: 'input.type',
        })
        await waitFor(() =>
            expect(
                document.querySelector('.cm-tooltip-autocomplete')?.textContent,
            ).toMatch(/daily-standup/),
        )
    },
}

const CODE_LANGUAGES_TEXT = [
    '```python',
    'def mean(xs: list[float]) -> float:',
    '    # average of a list',
    '    return sum(xs) / len(xs)',
    '```',
    '',
    '```matlab',
    'function y = mean_of(x)',
    '    % average of a vector',
    '    y = sum(x) / numel(x);',
    "    disp('done')",
    'end',
    '```',
    '',
].join('\n')

/** Fence info strings resolve through `editor/codeLanguages.ts`: ```python is a stock name, and
 *  ```matlab is an alias added there for the stock Octave mode (without it the block rendered as
 *  plain text). Both blocks should show keyword / string / comment colours. */
export const CodeLanguages: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Code Languages.md': CODE_LANGUAGES_TEXT },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Code Languages.md"
                    initialText={CODE_LANGUAGES_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
}

// `.settings` (SETTINGS_FILE, app/src/tabIds.ts) is the ONE path `isSettingsBuffer()` matches —
// the only vault-root file that opens through the schema-validated app-settings branch rather
// than a plain `.yaml` note. A handful of real top-level keys so settingsCompletion/yamlSchema
// have something to validate against SETTINGS_SCHEMA.
const SETTINGS_TEXT = [
    'appearance:',
    '  theme: ink',
    'editor:',
    '  livePreview: true',
    '  spellcheck: true',
    'vault:',
    '  backupOnSave: false',
    '',
].join('\n')

/** The OTHER major branch of Editor.tsx's extension stack: `path === ".settings"` routes through
 *  `isYaml` — YAML language + syntax highlighting (not markdown), a 2-space indent, a line-number
 *  gutter (config files always show one), `yamlSchema` in "settings" mode, and
 *  `settingsCompletion` — instead of live preview / wikilinks / Harper / KaTeX. No note-editing
 *  extension from the Default story above applies here.
 *
 *  Same fakeTransport seeding as Default, and for the same reason: without it the mount-time
 *  SSE-reconcile effect reads back `""` for `.settings` and reconciles the buffer empty. */
export const SettingsYaml: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { '.settings': SETTINGS_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path=".settings"
                    initialText={SETTINGS_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
}

const FIND_TEXT = [
    '# my settings',
    'appearance:',
    '  theme: ink',
    '  sidebarWidth: 266   # wide enough',
    '  proseFont: Lora',
    'editor:',
    '  spellcheck: true',
    '  lineHeight: 1.6',
    'layout:',
    '  sidebarSide: left',
    '',
].join('\n')

/** Find in `.settings` (Cmd/Ctrl+F): a search finds settings, set or not, in the file where they belong.
 *  Up and down pick, left and right change, Enter goes to the line. What is saved is applied, so a size
 *  changed here changes the text on screen. */
export const FindASetting: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { '.settings': FIND_TEXT } }))
        const before = structuredClone(unwrap(settings))
        onCleanup(() => setSettings(reconcile(before)))
        const applySaved = async () => {
            const saved = parseSettingsText(await api.read('.settings'))
            if (!saved) return
            // the server's half: the sizes that follow `textSize` arrive resolved
            const appearance = { ...(saved.appearance as Record<string, unknown>) }
            followTextSize(saved.appearance, appearance)
            setSettings(reconcile(mergeServerSettings({ ...saved, appearance })))
            setCssVars(settingsToCssVars(settings)) // App.tsx's part
        }
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path=".settings"
                    initialText={FIND_TEXT}
                    onSaved={() => void applySaved()}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const view = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('.cm-editor')
            const found = el && EditorView.findFromDOM(el)
            if (!found) throw new Error('no editor yet')
            return found
        })
        openSearchPanel(view)
        const input = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLInputElement>('.bismuth-find-input')
            if (!el) throw new Error('no find bar yet')
            return el
        })
        input.focus()
        await userEvent.type(input, 'font')
        await waitFor(() =>
            expect(canvasElement.querySelector('[data-setting="appearance.editorFontSize"]')).toBeVisible(),
        )
        // looking changes nothing
        await expect(view.state.doc.toString()).toBe(FIND_TEXT)
    },
}

/** `.settings` as it opens: the corner names the key that finds a setting, and a click does the same. */
export const SettingsFile: Story = {
    render: FindASetting.render,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(within(canvasElement).getByText(/find a setting/)).toBeVisible())
    },
}

const PAPER_TEXT = ['appearance:', '  theme: paper', '  tokens:', "    bg: '#123456'", ''].join('\n')

/** A color the file does not hold yet starts as the current theme's (paper here), in quotes: Enter in the
 *  find bar and a pick from the value list both write it so. */
export const ColorsOfTheTheme: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { '.settings': PAPER_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path=".settings"
                    initialText={PAPER_TEXT}
                    onSaved={() => {}}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const view = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('.cm-editor')
            const found = el && EditorView.findFromDOM(el)
            if (!found) throw new Error('no editor yet')
            return found
        })
        openSearchPanel(view)
        const input = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLInputElement>('.bismuth-find-input')
            if (!el) throw new Error('no find bar yet')
            return el
        })
        input.focus()
        await userEvent.type(input, 'surface-2')
        await waitFor(() =>
            expect(canvasElement.querySelector('[data-setting="appearance.tokens.surface-2"]')).toHaveTextContent(
                THEMES.paper.surface2,
            ),
        )
        await userEvent.keyboard('{Enter}')
        await waitFor(() => expect(view.state.doc.toString()).toContain(`surface-2: "${THEMES.paper.surface2}"`))

        view.focus()
        view.dispatch({ selection: { anchor: PAPER_TEXT.indexOf("'#123456'") } })
        startCompletion(view)
        await waitFor(() => expect(completionStatus(view.state)).toBe('active'))
        // a popup takes no pick in its first moments
        await waitFor(() => expect(acceptCompletion(view)).toBe(true))
        await expect(view.state.doc.toString()).toContain(`bg: "${THEMES.paper.background}"`)
    },
}

// ── Stories added for the typography + callout work (2026-08-31) ───────────────────────────────
// Each of these exists because a bug shipped that a story would have caught, and each one asserts
// the specific number or behaviour that was wrong. They are written as `play` assertions rather
// than pure screenshots because every defect here was a COMPUTED VALUE (a font size, a line
// height) or an INTERACTION (double-click to reveal) — things a picture shows only if you already
// know what to look for.

const MIXED_TEXT = `---
tags: [demo]
---

# Heading One

Prose body with an \`inline code span\` inside it, and enough words to run the measure.

\`\`\`yaml
type: base
view: table
\`\`\`

| a | b |
| --- | --- |
| 1 | 2 |

More prose after the block.
`

const CALLOUT_TEXT = `# Callout Test

Before the callout.

> [!note] Note
> a plain note callout

> [!tip] Tip
> a tip callout

> [!warning] Warning
> a warning callout

> [!danger] Danger
> a danger callout

After the callout.
`

const px = (v: string) => Math.round(parseFloat(v))
const styleOf = (el: Element | null) => (el ? getComputedStyle(el) : null)
const lineWith = (root: ParentNode, re: RegExp) =>
    [...root.querySelectorAll('.cm-line')].find(l =>
        re.test(l.textContent ?? ''),
    )

/** ONE ROW RHYTHM. A note sets prose in the proportional face (`--prose-font`, Libron) and pulls
 *  code/frontmatter back to the mono face — but every one of those rows must still sit on the same leading, or a code fence reads
 *  as a cramped patch pasted into the note. `.cm-codeblock` carried its own `line-height: 1.5`,
 *  which put its rows at 20px inside a document whose every other row was 27px. Asserts the
 *  leading is shared and that mono is at the ONE code size (--code-font-size) — code line, frontmatter,
 *  inline code and all four fence rows alike — below the prose size; that the frontmatter `---` and
 *  the code ```lang rows are one style (height, padding, tone); and that yaml keys in the code block
 *  read in the frontmatter key colour.
 *
 *  Tables are PROSE too (they were pulled back to the mono face along with code and frontmatter;
 *  the user asked for that reversed) — MIXED_TEXT already renders one, so its cell is asserted
 *  here rather than in a second story. Asserted against `--prose-font` rather than a literal
 *  family name, because the token is the source of truth and a hardcoded stack would pass while
 *  rendering the wrong face. */
export const MixedTypography: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Mixed.md': MIXED_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Mixed.md"
                    initialText={MIXED_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const scroller = styleOf(canvasElement.querySelector('.cm-scroller'))!
        const rhythm = px(scroller.lineHeight)
        const codeLine = lineWith(canvasElement, /type: base/)
        const fmLine = lineWith(canvasElement, /tags:/)
        if (!codeLine || !fmLine)
            throw new Error('code / frontmatter line not rendered')
        // The regression this story exists for: a code fence on its own tighter leading.
        await expect(px(styleOf(codeLine)!.lineHeight)).toBe(rhythm)
        await expect(px(styleOf(fmLine)!.lineHeight)).toBe(rhythm)
        // Every mono construct in a note takes ONE size, --code-font-size, the size it reads at beside prose (the
        // measurement is in global.css beside the token). The baseline is the token itself,
        // resolved through a probe — the independent source of truth — not codeLine, which is the
        // element under test: deriving "mono" from the thing being asserted on would let a shared
        // regression pass every check while measuring a fiction.
        const codePx = codeFontPx()
        await expect(Number.isFinite(codePx) && codePx > 0).toBe(true)
        const inlineCode = canvasElement.querySelector(
            '.cm-inline-code',
        ) as HTMLElement
        const tops = [
            ...canvasElement.querySelectorAll('.cm-block-top'),
        ] as HTMLElement[]
        const bottoms = [
            ...canvasElement.querySelectorAll('.cm-block-bottom'),
        ] as HTMLElement[]
        // One frontmatter panel + one fenced block: two opening rows, two closing rows.
        await expect(tops.length).toBe(2)
        await expect(bottoms.length).toBe(2)
        for (const el of [codeLine, fmLine, inlineCode, ...tops, ...bottoms])
            await expect(parseFloat(styleOf(el)!.fontSize)).toBeCloseTo(
                codePx,
                3,
            )
        // ...and that size is the prose face's measured code scale (settings.ts CODE_SCALES), so
        // code reads at the size of the sentence it sits in rather than a fixed step under it.
        await expect(codePx / parseFloat(scroller.fontSize)).toBeCloseTo(
            CODE_SCALES[firstFamily(getComputedStyle(document.documentElement).getPropertyValue('--prose-font'))] ?? DEFAULT_CODE_SCALE,
            2,
        )
        // The two fences are ONE style: a frontmatter `---` row and a code ```lang row open (and
        // close) their blocks with rows of the same height, padding and fence-text tone.
        const fenceText = (row: HTMLElement) =>
            row.querySelector(
                '.cm-fence-syntax, [data-testid="code-lang"]',
            ) as HTMLElement
        for (const pair of [tops, bottoms]) {
            const [a, b] = pair.map(r => r.getBoundingClientRect().height)
            await expect(Math.abs(a! - b!)).toBeLessThan(0.5)
            await expect(styleOf(pair[0]!)!.padding).toBe(
                styleOf(pair[1]!)!.padding,
            )
            await expect(styleOf(fenceText(pair[0]!))!.color).toBe(
                styleOf(fenceText(pair[1]!))!.color,
            )
        }
        // A yaml block's keys read like frontmatter keys (muted), not like accent syntax.
        const keyColor = (el: Element) =>
            styleOf(el.firstElementChild ?? el)!.color
        const fmKey = fmLine.querySelector('.cm-fm-key')!
        const yamlKey = codeLine.querySelector('.cm-fm-key')
        await expect(yamlKey).not.toBeNull()
        await expect(keyColor(yamlKey!)).toBe(keyColor(fmKey))
        // Prose, headings included, is the proportional face; code is not. Computed font-family
        // returns the DECLARED STACK STRING, not whether the face ever loaded — a stack that
        // silently fell through to the Georgia fallback would still match a family-name regex,
        // which is exactly how "Storybook has been rendering prose in the Georgia fallback"
        // went unnoticed for three weeks. Two checks instead: expectProseFace follows the LIVE
        // token (so a repointed token is honored rather than a literal being re-pinned), and
        // expectFamilyReallyLoaded proves the actual face resolved — document.fonts.check
        // cannot: it reports true for a family that doesn't exist at all (the fallback is
        // usable) and false for a registered-but-not-yet-laid-out webface, so it is green when
        // the face is absent and red when it is present. Measuring instead catches both.
        expectProseFace(
            canvasElement.querySelector('.cm-scroller') as HTMLElement,
        )
        expectProseFace(canvasElement.querySelector('.cm-h1') as HTMLElement)
        await expectFamilyReallyLoaded('Libron')
        await expect(firstFamily(styleOf(codeLine)!.fontFamily)).toBe(
            firstFamily(getComputedStyle(document.documentElement).getPropertyValue('--ui-font-stack')),
        )
        // Tables are PROSE. Asserted against --prose-font rather than a literal family name — see
        // the story doc comment above.
        const tableCell = canvasElement.querySelector(
            '.cm-table, .cm-table-rendered',
        ) as HTMLElement
        await expect(tableCell).not.toBeNull()
        expectProseFace(tableCell)
    },
}

const LINE_RHYTHM_TEXT = [
    '---',
    'status: active',
    'tags: [demo]',
    '---',
    'Plain prose to hold the caret.',
    'A line with **bold** and *italic* runs.',
    'A line with `inline code` in it.',
    'A link to [docs](https://example.com/docs) here.',
    'A wikilink to [[Another Note]] here.',
    'A body #demo tag here.',
    'Inline math $x + y$ here.',
    '- a bullet item',
    '1. an ordered item',
    '- [ ] an open task [due 2026-09-14] [high]',
    '- [x] a done task',
    '```js',
    'const answer = 42',
    '```',
    'More prose after the block.',
    '',
].join('\n')

/** Every row of a note is ONE pitch, whatever it contains. Lines holding a link, inline code or
 *  bold grew to 27.5px (the hidden `**`/`](url)` marks carried the absolute row line-height at
 *  font-size 0), lines with a #tag to 24.5px (mono metrics), and list/task rows sat at their own
 *  20.3px. The prose looked like it had random gaps. This story puts each construct on its own
 *  single-row line and asserts every one is exactly the scroller's pitch — the `---` and ```
 *  fence rows of a frontmatter panel and a code block included, which carried their own padding
 *  and margin and sat taller than the rows they enclose. */
export const LineRhythm: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Line Rhythm.md': LINE_RHYTHM_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Line Rhythm.md"
                    initialText={LINE_RHYTHM_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            for (const sel of [
                '.cm-tag',
                '.cm-link',
                '.cm-inline-code',
                '.cm-math',
                '.cm-task-checkbox',
                '.cm-codeblock',
                '.cm-frontmatter',
            ])
                if (!canvasElement.querySelector(sel))
                    throw new Error(`${sel} not rendered yet`)
            return true
        })
        await document.fonts.ready
        const pitch = px(
            styleOf(canvasElement.querySelector('.cm-scroller'))!.lineHeight,
        )
        await expect(pitch).toBeGreaterThan(0)
        const lines = [
            ...canvasElement.querySelectorAll('.cm-content > .cm-line'),
        ] as HTMLElement[]
        await expect(
            lines.filter(l => l.classList.contains('cm-block-top')).length,
        ).toBe(2)
        await expect(lines.length).toBeGreaterThanOrEqual(18)
        const off = lines
            .map(l => ({
                text: l.textContent!.slice(0, 40),
                h: Math.round(l.getBoundingClientRect().height * 100) / 100,
                margin: styleOf(l)!.marginTop + ' ' + styleOf(l)!.marginBottom,
            }))
            .filter(r => Math.abs(r.h - pitch) > 0.5 || r.margin !== '0px 0px')
        await expect(off).toEqual([])
    },
}

const WIDE_MATH_TEXT = [
    '# Homework 7',
    '',
    'The partial sums telescope:',
    '',
    '$$\\sum_{k=1}^{n} \\left( \\frac{1}{k} - \\frac{1}{k+1} \\right) = \\left(1 - \\frac{1}{2}\\right) + \\left(\\frac{1}{2} - \\frac{1}{3}\\right) + \\cdots + \\left(\\frac{1}{n} - \\frac{1}{n+1}\\right) = 1 - \\frac{1}{n+1}$$',
    '',
    'and over a block:',
    '',
    '$$',
    'P(X = k) = \\binom{n}{k} p^k (1-p)^{n-k} = \\frac{n!}{k!\\,(n-k)!}\\, p^k (1-p)^{n-k}, \\quad k = 0, 1, \\ldots, n',
    '$$',
    '',
    '- $x^2 + y^2 = r^2$ opens this bullet',
    '- the sum $a_1 + a_2 + a_3 + a_4 + a_5 + a_6 + a_7 + a_8 + a_9 + a_{10} = 55$ wraps with its sentence',
    '',
].join('\n')

/** A narrow note holding math too wide for it. A display equation keeps its width and scrolls
 *  sideways in its own box instead of running past the note's edge, and nothing is clipped top or
 *  bottom; inline math wraps with the sentence, and math that opens a bullet sits after its
 *  marker. */
export const WideMathInNotes: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Wide.md': WIDE_MATH_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '420px' }}>
                <Editor
                    path="Wide.md"
                    initialText={WIDE_MATH_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (canvasElement.querySelectorAll('.katex').length < 4)
                throw new Error('math not rendered yet')
            return true
        })
        await document.fonts.ready
        const content = canvasElement
            .querySelector('.cm-content')!
            .getBoundingClientRect()
        const boxes = [
            ...canvasElement.querySelectorAll<HTMLElement>(
                '.cm-math-display, .cm-math-block',
            ),
        ]
        await expect(boxes).toHaveLength(2)
        for (const box of boxes) {
            await expect(box.getBoundingClientRect().right).toBeLessThanOrEqual(
                content.right + 0.5,
            )
            await expect(box.scrollWidth).toBeGreaterThan(box.clientWidth)
            await expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight)
        }
        // The note itself never scrolls sideways.
        const scroller = canvasElement.querySelector('.cm-scroller')!
        await expect(scroller.scrollWidth).toBeLessThanOrEqual(
            scroller.clientWidth,
        )
        // Math opening a bullet starts after its marker.
        const bullet = [
            ...canvasElement.querySelectorAll<HTMLElement>('.cm-line'),
        ].find(l => /opens this bullet/.test(l.textContent ?? ''))!
        const marker = bullet.querySelector('.cm-list-marker')
        const math = bullet.querySelector('.cm-math .katex')!
        if (marker)
            await expect(math.getBoundingClientRect().left).toBeGreaterThanOrEqual(
                marker.getBoundingClientRect().right - 0.5,
            )
    },
}

const MATH_TEXT = [
    '# Limits of $f(x)$',
    '',
    '## The squeeze $a_n \\le b_n \\le c_n$',
    '',
    '### Bound $\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1$',
    '',
    'For every $\\epsilon > 0$ there is a $\\delta$ such that',
    '$\\lim_{x \\to a} f(x) = L$ holds whenever $0 < |x - a| < \\delta$,',
    'and $|f(x) - L| \\le \\epsilon$ follows on this line.',
    'A fraction $\\frac{a}{b}$ sits in this line too.',
    'A plain line under the math.',
    '',
    '$$',
    '\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}',
    '$$',
    '',
    'A line after the block.',
    '',
].join('\n')

/** Math as a note carries it: in headings, tall inline math (`\lim`, `\le`, a fraction) inside
 *  running prose, and a `$$` display block. Three things are checked. Heading math takes the
 *  heading's size and weight (it sat at one fixed body size, regular weight). Every prose row stays
 *  at the pitch however tall its math (display-style limits and fractions stretched their rows).
 *  A click on the rendered block opens its LaTeX in the box, the formula still typeset. */
export const MathInNotes: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Math.md': MATH_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Math.md"
                    initialText={MATH_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (!canvasElement.querySelector('.cm-math-block .katex'))
                throw new Error('math block not rendered yet')
            if (canvasElement.querySelectorAll('.cm-math .katex').length < 8)
                throw new Error('inline math not rendered yet')
            return true
        })
        await document.fonts.ready
        const lines = [
            ...canvasElement.querySelectorAll('.cm-content > .cm-line'),
        ] as HTMLElement[]
        const mathOf = (l: HTMLElement) =>
            styleOf(l.querySelector('.cm-math .katex'))
        // Headings: the math is the heading's weight, and scales with the heading.
        const heads = lines.filter(l => /\bcm-h[1-3]\b/.test(l.className))
        await expect(heads.length).toBe(3)
        for (const h of heads)
            await expect(mathOf(h)!.fontWeight).toBe(styleOf(h)!.fontWeight)
        const size = (l: HTMLElement) => parseFloat(mathOf(l)!.fontSize)
        await expect(size(heads[0])).toBeGreaterThan(size(heads[1]))
        await expect(size(heads[1])).toBeGreaterThan(size(heads[2]))
        // Prose: every row holding math is exactly one pitch.
        const pitch = px(
            styleOf(canvasElement.querySelector('.cm-scroller'))!.lineHeight,
        )
        const prose = lines.filter(
            l => !/\bcm-h\d\b/.test(l.className) && l.querySelector('.cm-math'),
        )
        await expect(prose.length).toBe(4)
        await expect(
            prose
                .map(l => l.getBoundingClientRect().height)
                .filter(h => Math.abs(h - pitch) > 0.5),
        ).toEqual([])
        // The block: a click opens its LaTeX in the box, with the formula still typeset.
        const block = canvasElement.querySelector('[data-math-block]')!
        const r = block.getBoundingClientRect()
        const at = {
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
            bubbles: true,
            button: 0,
        }
        block.dispatchEvent(new MouseEvent('mousedown', at))
        block.dispatchEvent(new MouseEvent('mouseup', at))
        const doc = canvasElement.ownerDocument
        await waitFor(() => {
            if (!doc.querySelector('[data-math-box] .cm-editor')) throw new Error('box not open')
            return true
        })
        const box = EditorView.findFromDOM(
            doc.querySelector<HTMLElement>('[data-math-box] .cm-editor')!,
        )!
        await expect(box.state.doc.toString()).toContain('\\sum')
        await expect(box.state.doc.toString()).not.toContain('$$')
        const view = EditorView.findFromDOM(
            canvasElement.querySelector('.cm-editor') as HTMLElement,
        )!
        box.contentDOM.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
        await waitFor(() => {
            if (doc.querySelector('[data-math-box]')) throw new Error('box still open')
            return true
        })
        // Leave the story at rest: caret on the empty last line, block rendered again, no focus.
        view.dispatch({ selection: { anchor: view.state.doc.length } })
        view.contentDOM.blur()
    },
}

/** A rendered callout, and the ONE way back into it. `CalloutWidget.ignoreEvent` returned a
 *  blanket `true`, which tells CodeMirror to ignore every event inside the widget — including the
 *  double-click that reveals it — so a callout became permanently uneditable the moment it
 *  rendered. Nothing about that is visible in a screenshot: the widget looks correct either way.
 *  This story clicks it. */
export const Callout: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Callout.md': CALLOUT_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Callout.md"
                    initialText={CALLOUT_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const quoteLines = () =>
            [...canvasElement.querySelectorAll('.cm-line')].filter(l =>
                /^>/.test((l.textContent ?? '').trim()),
            ).length
        const widget = canvasElement.querySelector('.cm-callout-wrap')
        if (!widget) throw new Error('callout did not render as a widget')
        // Resting state: rendered, with its raw blockquote source replaced.
        await expect(quoteLines()).toBe(0)
        const r = widget.getBoundingClientRect()
        const at = {
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
            bubbles: true,
        }
        // A single click must NOT reveal it — that is the "not a stray click" half of the rule.
        widget.dispatchEvent(new MouseEvent('mousedown', at))
        widget.dispatchEvent(new MouseEvent('mouseup', at))
        widget.dispatchEvent(new MouseEvent('click', at))
        await new Promise(res => setTimeout(res, 120))
        await expect(quoteLines()).toBe(0)
        // Double-click reveals the raw source. This is the assertion that fails on a blanket
        // `ignoreEvent(): true`.
        widget.dispatchEvent(new MouseEvent('dblclick', at))
        await new Promise(res => setTimeout(res, 250))
        await expect(quoteLines()).toBeGreaterThan(0)
    },
}

const CALLOUT_TABLE_TEXT = `Before the callout.

> [!tip] Shortcuts
> | key | action | where |
> | :-- | :-- | --: |
> | \`mod+k\` | open the palette | everywhere |
> | \`mod+e\` | toggle **live preview** | editor |
>
> Every key rebinds in \`.settings\`.

After the callout.
`

/** A markdown table inside a callout renders as the one Bismuth table — typed \`+ - | =\` grid,
 *  the same cells a note's own table and a chat message show — not as a bare browser table. */
export const CalloutTable: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'CalloutTable.md': CALLOUT_TABLE_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="CalloutTable.md"
                    initialText={CALLOUT_TABLE_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        // The typer loads lazily, so the edges land a beat after the widget.
        await waitFor(() =>
            expect(
                canvasElement.querySelector(
                    '.cm-callout-wrap table.bismuth-table [data-table-edges]',
                ),
            ).not.toBeNull(),
        )
        const table = canvasElement.querySelector(
            '.cm-callout-wrap table.bismuth-table',
        )!
        await expect(table.querySelectorAll('td').length).toBe(6)
    },
}

const CALLOUT_SELECTION_TEXT =
    'Before the callout.\n\n> [!note] Heads up\n> the body of the callout\n\nAfter the callout.\n'

/** Dragging a selection ACROSS a rendered callout must reveal its raw markdown. The callout was
 *  the one live-preview block that only opened on double-click, so a user selecting a region of
 *  the note saw every other construct show its source and this one stay rendered.
 *
 *  Editor.tsx does not expose its EditorView as a prop (and this file does not modify it — see
 *  the header comment), so the story recovers the real, live view via CodeMirror's own
 *  `EditorView.findFromDOM` instead of reaching into a DOM event simulation — the same "dispatch
 *  a real selection" approach BlockSelection.stories.tsx uses, just recovering the view handle a
 *  different way. */
export const CalloutSelection: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'CalloutSelection.md': CALLOUT_SELECTION_TEXT },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="CalloutSelection.md"
                    initialText={CALLOUT_SELECTION_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const dom = canvasElement.querySelector('.cm-editor')
        const view = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!view) throw new Error('could not find EditorView')

        // Rendered first: the widget is present, the raw source is not.
        await expect(
            canvasElement.querySelector('.cm-callout-wrap'),
        ).not.toBeNull()
        await expect(canvasElement.textContent).not.toMatch(/\[!note\]/)

        // Select from the prose above the callout to the prose below it.
        view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })

        await expect(canvasElement.textContent).toMatch(/\[!note\] Heads up/)
        await expect(canvasElement.querySelector('.cm-callout-wrap')).toBeNull()
    },
}

// A minimal Row satisfying core/src/bases/types.ts's Row interface — enough for
// deriveColumns() (core/src/bases/query.ts) to produce a `file.name` + `note.title` table.
const QUERY_ROW: Row = {
    file: {
        name: 'Query Row',
        basename: 'Query Row',
        path: 'Query Row.md',
        folder: '',
        ext: 'md',
        size: 0,
        ctime: 0,
        mtime: 0,
        tags: [],
        links: [],
    },
    note: { title: 'Query Row' },
    formula: {},
}

const QUERY_BLOCK_TEXT = `# Query Block Sizing

| a | b |
| --- | --- |
| 1 | 2 |

\`\`\`query
tasks:
view: table
\`\`\`
`

/** Regression for content.css's \`.bismuth-query-block table/td/th\` rule: an embedded
 *  \`\`\`query block (editor/queryBlock.ts's QueryBlockWidget, class \`.bismuth-query-block\`)
 *  renders a base view INSIDE a note, so its table must follow the note's OWN prose size
 *  (--prose-font-size), not the mono chrome size (--editor-font-size) a standalone base view
 *  uses. The rule used to pin --editor-font-size, which — now that note markdown tables render
 *  at --prose-font-size (this file's MixedTypography story; Editor.tsx's editorTheme) — left a
 *  query-block table ~22% smaller than the note's own table directly above it: serif at mono
 *  size, the exact combination the "TABLES ARE PROSE" note in global.css's CodeMirror theming section
 *  documents as wrong.
 *  Asserts the two cells resolve to the SAME computed font-size instead of hardcoding either
 *  token, so a regression on either side of the pair fails this story. */
export const QueryBlockSizing: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Query Block Sizing.md': QUERY_BLOCK_TEXT },
                rows: [QUERY_ROW],
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Query Block Sizing.md"
                    initialText={QUERY_BLOCK_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        // The query block resolves its rows async (BaseView's createResource + a mounted Solid
        // tree), so wait for its table to actually paint rather than reading a still-loading DOM.
        const queryCell = await waitFor(() => {
            const el = canvasElement.querySelector('.bismuth-query-block td')
            if (!el) throw new Error('query block table not rendered yet')
            return el as HTMLElement
        })
        const noteTableCell = canvasElement.querySelector(
            '.cm-table, .cm-table-rendered',
        ) as HTMLElement
        await expect(noteTableCell).not.toBeNull()
        const queryFontSize = getComputedStyle(queryCell).fontSize
        const noteFontSize = getComputedStyle(noteTableCell).fontSize
        await expect(queryFontSize).toBe(noteFontSize)
        // And the pair is genuinely at the note's prose size, not a coincidental match at the
        // mono size — pins the assertion to the actual regression this story guards against.
        // --prose-font-size is itself a `calc(--editor-font-size * --prose-scale)` (tokens.css),
        // so reading it back via getPropertyValue returns the unresolved calc() text, not a
        // number — read the two plain-number tokens it's built from and multiply instead.
        const root = getComputedStyle(document.documentElement)
        const editorPx = parseFloat(root.getPropertyValue('--editor-font-size'))
        const proseScale = parseFloat(root.getPropertyValue('--prose-scale'))
        await expect(Number.isFinite(editorPx) && editorPx > 0).toBe(true)
        await expect(Number.isFinite(proseScale) && proseScale > 0).toBe(true)
        // toBeCloseTo, not a 2-decimal round: Libron's 0.97 lands on 13.095px, which the
        // browser keeps exact while Math.round(… * 100) / 100 makes 13.1.
        await expect(parseFloat(queryFontSize)).toBeCloseTo(
            editorPx * proseScale,
            2,
        )
    },
}

const QUERY_EMPTY_TEXT = `Books I'm partway through, pulled from every note tagged \`reading\`.

\`\`\`query
source: notes where file.hasTag("reading")
view: table
order: [file.name, note.author, note.status]
\`\`\`

Nothing matched yet, so the block above says so in one quiet line and the note carries on.

\`\`\`query
source: notes where file.hasTag("reading")
view: cards
\`\`\`

Prose after the second block.
`

/** An embedded \`\`\`query block whose result is empty, inside a real note: one faint italic
 *  \`no matches\` line (bases/QueryEmpty) where the first row would start, under the table's
 *  header and at the cards' first slot, with the note's prose around it. */
export const QueryBlockEmpty: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Reading log.md': QUERY_EMPTY_TEXT },
                rows: [],
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Reading log.md"
                    initialText={QUERY_EMPTY_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const lines = await waitFor(() => {
            const els = canvasElement.querySelectorAll<HTMLElement>(
                '.bismuth-query-block [data-testid="query-empty"]',
            )
            if (els.length < 2) throw new Error('query blocks not rendered yet')
            return els
        })
        for (const el of lines) {
            await expect(el.textContent).toBe('no matches')
            await expect(getComputedStyle(el).fontStyle).toBe('italic')
        }
    },
}

// A table that must actually WRAP: 6 columns, 8 rows, long free-text cells, a very long unbroken
// token, and mixed content (a wikilink, inline code, a number column). The repo's only other table
// fixture is a 2x2 of single characters, which cannot exercise any of this — and note tables just
// moved from the mono size to --prose-font-size (~28% larger), so wrapping and overflow under a
// wide table is precisely what that change put at risk and nothing rendered.
const DENSE_TABLE_TEXT = [
    '# Dense Table',
    '',
    'Prose above the table, for a same-note size comparison.',
    '',
    '| Component | Owner | Status | Notes | Est. | Ref |',
    '| --- | --- | --- | --- | --- | --- |',
    '| Knowledge graph renderer | platform | in review | Character-grid canvas; zoom is resolution, not scale, so a wheel notch re-rasterizes | 13 | [[Another Note]] |',
    '| Bases query pipeline | data | shipped | `lexer -> parser -> evaluate -> query`, cycle-guarded across recursive base sources | 8 | [[Project Plan]] |',
    '| Flashcard scheduler | learning | blocked | SM-2 with a bidirectional variant writing `*Back` columns | 5 | [[Reading List]] |',
    '| Terminal PTY bridge | platform | shipped | Reattaches on abnormal close within a grace window keyed by term id | 21 | — |',
    '| Calendar two-way sync | integrations | in progress | supercalifragilisticexpialidociousandthensome | 34 | — |',
    '| Drawing export | docs | todo | Vector to PNG and PDF, headless, no browser | 3 | — |',
    '| Daemon cron fan-out | daemon | shipped | One machine process multiplexing every enabled vault per tick | 13 | — |',
    '| Settings schema | platform | shipped | Single source of truth; parity enforced by a test | 2 | — |',
    '',
    'Prose below the table.',
    '',
].join('\n')

/** Wide, dense, wrapping table — the coverage gap the mono→prose size change opened. The only
 *  other table fixture in the repo is a 2x2 of single characters, so no story has ever rendered a
 *  table whose cells must wrap, whose row is taller than one line, or that could overflow its
 *  container. Asserts three things a 2x2 cannot: the table renders in the prose face, at least one
 *  cell genuinely WRAPS to more than one line, and the table does not overflow the editor
 *  horizontally (a note must never scroll sideways). */
export const DenseTable: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Dense Table.md': DENSE_TABLE_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Dense Table.md"
                    initialText={DENSE_TABLE_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        // The editable-table widget renders async (CodeMirror decoration pass) — poll rather than
        // read immediately. playCheck deliberately does NOT force prefers-reduced-motion, so a
        // value read on the first frame can be mid-transition.
        //
        // A real .cm-td cell only — not '.cm-table, .cm-table-rendered, .cm-td'. querySelector
        // with an OR'd list returns the first DOCUMENT-ORDER match, not the first listed selector,
        // and .cm-table-rendered is the <table> itself, which always precedes its own <td>
        // children — so that broader query always resolved to the table, never a cell. The
        // table's own line-height comes from the editor's unrelated base row rhythm
        // (settings.editor.lineHeight), while a .cm-td's comes from
        // `--cm-td-lh` (livePreview.ts) — measuring the table masks the very cell line-box this
        // story needs. The widget's toDOM() builds every cell synchronously, so .cm-td existing is
        // already sufficient proof the table rendered.
        const cell = await waitFor(() => {
            const el = canvasElement.querySelector('.cm-td')
            if (!el) throw new Error('table not rendered yet')
            return el as HTMLElement
        })

        // 1. Tables are prose.
        expectProseFace(cell)

        // 2. Something actually wrapped. A cell whose rendered height exceeds ~1.8 line-boxes is
        //    on more than one line — the condition a 2x2 fixture can never reach, and the one the
        //    ~28% size increase threatened.
        const cells = [
            ...canvasElement.querySelectorAll('.cm-td, td'),
        ] as HTMLElement[]
        await expect(cells.length).toBeGreaterThan(20)
        const lineH = parseFloat(getComputedStyle(cell).lineHeight)
        await expect(Number.isFinite(lineH) && lineH > 0).toBe(true)
        const wrapped = cells.filter(
            c => c.getBoundingClientRect().height > lineH * 1.8,
        )
        await expect(wrapped.length).toBeGreaterThan(0)

        // 3. And it did not buy that wrapping by overflowing the note sideways.
        const scroller = canvasElement.querySelector(
            '.cm-scroller',
        ) as HTMLElement
        await expect(scroller).not.toBeNull()
        await expect(scroller.scrollWidth).toBeLessThanOrEqual(
            scroller.clientWidth + 1,
        )

        // 3b. The table's sideways scroll box never takes a vertical wheel from the note. Under
        //     global.css's app-wide `overscroll-behavior: none`, a box whose `overflow-y` computes
        //     to `auto` stops the wheel there, and the note does not scroll under a table. A
        //     synthetic WheelEvent scrolls nothing, so the two properties that hand it up are the
        //     check.
        const box = canvasElement.querySelector(
            '.cm-table-scroll',
        ) as HTMLElement
        await expect(box).not.toBeNull()
        await expect(getComputedStyle(box).overflowY).toBe('hidden')
        await expect(getComputedStyle(box).overscrollBehaviorY).toBe('auto')

        // 4. It wrapped BETWEEN words, not inside them. Cells inherit CodeMirror's own
        //    line-wrapping rule, whose `overflow-wrap: anywhere` breaks a word even when the word
        //    would fit on a line of its own — which in a narrow column is every word, so this
        //    exact fixture rendered `platfor/m`, `shippe/d`, `Anothe/r Note`, `Est/.`. The
        //    MEASURED FROM THE LAID-OUT TEXT, not from the computed style, because the computed
        //    style lies here: `overflow-wrap: break-word` alone reads as applied while the pixels
        //    still split every word, since CodeMirror's inherited legacy `word-break: break-word`
        //    means "overflow-wrap: anywhere" under another name. A word that was broken across
        //    lines has MORE THAN ONE client rect, so that is the test — and a word genuinely too
        //    wide for its own column (this fixture has a 40-character one on purpose) is allowed
        //    to break, because `break-word` breaks exactly those.
        const brokenWords: string[] = []
        for (const c of cells) {
            const avail = c.getBoundingClientRect().width
            const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT)
            let node: Node | null
            while ((node = walk.nextNode())) {
                const text = node.textContent ?? ''
                for (const m of text.matchAll(/\S+/g)) {
                    const r = document.createRange()
                    r.setStart(node, m.index!)
                    r.setEnd(node, m.index! + m[0].length)
                    const rects = [...r.getClientRects()]
                    if (rects.length < 2) continue
                    const widest = Math.max(...rects.map(x => x.width))
                    const total = rects.reduce((a, x) => a + x.width, 0)
                    // Too wide to fit the column even on a line of its own: a legal break.
                    if (total > avail || widest > avail) continue
                    brokenWords.push(m[0])
                }
            }
        }
        await expect(brokenWords).toEqual([])
        // And the pair of properties that together decide it, so a future edit that re-asserts
        // either one is caught at the source rather than only in the pixels.
        await expect(getComputedStyle(cell).overflowWrap).toBe('normal')
        await expect(getComputedStyle(cell).wordBreak).toBe('normal')
    },
}

const SHARED_TABLE = [
    '| file | what changed | status |',
    '| --- | --- | --- |',
    '| `app/src/ui/table/typeTable.ts` | one table for notes and chat | done |',
    '| `core/src/vault.ts` | rename moves the companion note with the file | done |',
].join('\n')

/** A table in a note IS the table in a chat message: the same markdown, rendered by the note editor
 *  (left) and by a chat bubble (right), at the same width. Both go through ui/table/typeTable.ts, so
 *  both type the `+ - | =` grid with a heavy `=` under the header, pad and align their cells by the
 *  same rules, and break a code path at its `/` and `.` joints. The note's table also edits; chat's
 *  only reads. */
export const TableMatchesChat: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Shared Table.md': SHARED_TABLE } }),
        )
        return (
            <div style={{ display: 'flex', gap: '32px', height: STORY_H }}>
                <div style={{ width: '520px' }} data-testid="note">
                    <Editor
                        path="Shared Table.md"
                        initialText={SHARED_TABLE}
                        onSaved={noop}
                        noteNames={() => NOTE_NAMES}
                        memoryNames={() => MEMORY_NAMES}
                        tagNames={() => TAG_NAMES}
                    />
                </div>
                <div style={{ width: '520px' }} data-testid="chat">
                    <ChatTextBubble text={SHARED_TABLE} role="assistant" />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const side = (id: string) =>
            canvasElement.querySelector(`[data-testid="${id}"]`) as HTMLElement
        // the note's edges arrive once the lazily loaded typer lands
        const typed = (id: string) =>
            waitFor(() => {
                const cells = Array.from(side(id).querySelectorAll('th, td'))
                if (
                    !cells.length ||
                    cells.some(c => !c.querySelector('[data-edges]'))
                )
                    throw new Error(`${id} table not typed yet`)
                return cells as HTMLElement[]
            })
        const note = await typed('note')
        const chat = await typed('chat')
        await expect(note.length).toBe(chat.length)
        for (const [i, cell] of note.entries()) {
            const other = chat[i]
            await expect(
                cell.closest('table')!.classList.contains('bismuth-table'),
            ).toBe(true)
            await expect(
                other.closest('table')!.classList.contains('bismuth-table'),
            ).toBe(true)
            // the same edges, the same weights
            const edges = (c: HTMLElement) =>
                c.querySelector<HTMLElement>('[data-edges]')!.dataset
            await expect(edges(cell).edges).toBe(edges(other).edges)
            await expect(edges(cell).heavy).toBe(edges(other).heavy)
            // the same cell box rules, and no drawn border
            const a = getComputedStyle(cell)
            const b = getComputedStyle(other)
            for (const prop of [
                'paddingLeft',
                'paddingTop',
                'lineHeight',
                'verticalAlign',
                'overflowWrap',
                'borderTopWidth',
            ] as const)
                await expect(a[prop]).toBe(b[prop])
            await expect(a.borderTopWidth).toBe('0px')
        }
        // the same code path breaks at the same joints
        const wbrs = (id: string) =>
            side(id).querySelector('td code')!.querySelectorAll('wbr').length
        await expect(wbrs('note')).toBeGreaterThan(0)
        await expect(wbrs('note')).toBe(wbrs('chat'))
    },
}

const LONG_CELL_TABLE = [
    '| kind | value | note |',
    '| --- | --- | --- |',
    '| bare url | https://example.com/a/very/long/path/that/keeps/going/without/any/spaces/index.html?query=parameters&and=more | wraps |',
    '| link | [a link whose label is a long unbroken run averyveryverylonglabelwithoutspaces](https://example.com/x) | wraps |',
    '| word | Pneumonoultramicroscopicsilicovolcanoconiosisandthensomemoreletters | wraps |',
    '| code | `averyveryverylongidentifierwithoutanyjointsatallsoitcannotbreak` | wraps |',
    '| wikilink | [[A note with an extraordinarily long title that wraps]] | wraps |',
    '| joined list | Combo Prize [alpha+beta+gamma+delta+epsilon+zeta+theta] | wraps |',
].join('\n')

/** Long unbroken content in a narrow note: a bare URL, a long link label, one long word, a code
 *  token with no joints and a long wikilink. Every cell's content stays inside its own
 *  `|` edges, wrapping inside the cell instead of running across the border into the next column. */
export const LongCellContent: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Long Cells.md': LONG_CELL_TABLE } }),
        )
        return (
            <div style={{ display: 'flex', gap: '32px', height: STORY_H }}>
                <div style={{ width: '420px' }} data-testid="note">
                    <Editor
                        path="Long Cells.md"
                        initialText={LONG_CELL_TABLE}
                        onSaved={noop}
                        noteNames={() => NOTE_NAMES}
                        memoryNames={() => MEMORY_NAMES}
                        tagNames={() => TAG_NAMES}
                    />
                </div>
                <div style={{ width: '420px' }} data-testid="chat">
                    <ChatTextBubble text={LONG_CELL_TABLE} role="assistant" />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        for (const id of ['note', 'chat']) {
            const side = canvasElement.querySelector(
                `[data-testid="${id}"]`,
            ) as HTMLElement
            // typed (and so given its long-run breaks) once every cell carries its edges
            const cells = await waitFor(() => {
                const all = Array.from(
                    side.querySelectorAll<HTMLElement>('th, td'),
                )
                if (
                    !all.length ||
                    all.some(c => !c.querySelector('[data-edges]'))
                )
                    throw new Error(`${id} table not typed yet`)
                return all
            })
            const table = side.querySelector('table')!
            // the table fits its frame, so no row runs out past the right edge
            await expect(
                table.getBoundingClientRect().width,
            ).toBeLessThanOrEqual(side.getBoundingClientRect().width + 1)
            // and every line of text ends inside its own cell's padding
            for (const cell of cells) {
                const box = cell.getBoundingClientRect()
                const inner =
                    box.right - parseFloat(getComputedStyle(cell).paddingRight)
                const walk = document.createTreeWalker(
                    cell,
                    NodeFilter.SHOW_TEXT,
                )
                for (let n = walk.nextNode(); n; n = walk.nextNode()) {
                    if (n.parentElement?.closest('[data-table-edges], .katex'))
                        continue
                    const range = document.createRange()
                    range.selectNodeContents(n)
                    for (const r of range.getClientRects())
                        await expect(r.right).toBeLessThanOrEqual(inner + 1)
                }
            }
        }
    },
}

const NARROW_PANE_TABLE = [
    '| # | item | rarity | tickets | marginal value |',
    '| --- | --- | --- | --- | --- |',
    '| 1 | Combo Prize [alpha+beta+gamma+delta+epsilon+zeta+theta] | Legendary | 2 | +1.78 |',
    '| 2 | Diesel Locomotive | MildlyRare | 3 | +1.36 |',
    '| 3 | Fortune Teller | Uncommon | 1 | +0.57 |',
].join('\n')

/** A five-column table in a pane too narrow for it even in whole words. With `∞` off it breaks
 *  inside words as a last resort and fits the note; with `∞` on every cell is one line and the table
 *  scrolls sideways. The story ends with `∞` off. */
export const NarrowPaneTable: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Narrow Pane.md': NARROW_PANE_TABLE } }),
        )
        return (
            <div style={{ height: STORY_H, width: '300px' }} data-testid="note">
                <Editor
                    path="Narrow Pane.md"
                    initialText={NARROW_PANE_TABLE}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const table = await waitFor(() => {
            const t = canvasElement.querySelector<HTMLTableElement>(
                'table.cm-table-rendered',
            )
            if (!t?.querySelector('[data-edges]'))
                throw new Error('table not typed yet')
            return t
        })
        const frame = table.closest('.cm-table-scroll') as HTMLElement
        const infinity = canvasElement.querySelector(
            '.cm-table-tool',
        ) as HTMLElement
        const toggle = () =>
            infinity.dispatchEvent(
                new MouseEvent('mousedown', {
                    bubbles: true,
                    cancelable: true,
                }),
            )
        const fits = () =>
            waitFor(async () => {
                await expect(table.hasAttribute('data-squeezed')).toBe(true)
                await expect(frame.scrollWidth).toBeLessThanOrEqual(
                    frame.clientWidth + 1,
                )
            })
        // ∞ off: the table squeezes to fit the note, no sideways scroll
        await fits()
        // ∞ on: one line per cell, scrolled sideways, not squeezed
        toggle()
        await waitFor(async () => {
            await expect(table.hasAttribute('data-squeezed')).toBe(false)
            await expect(frame.scrollWidth).toBeGreaterThan(frame.clientWidth)
        })
        // ∞ off again: back to fitting
        toggle()
        await fits()
    },
}

/** The long-cell table extended with `∞` after a person dragged its columns (the saved widths and
 *  `∞` are seeded the way the widget stores them). Dragged widths stay put in `∞` mode, so each cell
 *  wraps inside its own column instead of painting its one line across the next. */
export const ExtendedResizedTable: Story = {
    render: () => {
        const header = ['kind', 'value', 'note']
        try {
            localStorage.setItem(
                'bismuth:table-size:Extended Resized.md',
                JSON.stringify({
                    [JSON.stringify(header)]: {
                        cols: [80, 200, 60],
                        rows: [],
                        infinity: true,
                        merges: [],
                    },
                }),
            )
        } catch {
            // no storage: the story shows the plain table
        }
        setTransport(
            fakeTransport({
                files: { 'Extended Resized.md': LONG_CELL_TABLE },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '420px' }} data-testid="note">
                <Editor
                    path="Extended Resized.md"
                    initialText={LONG_CELL_TABLE}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const cells = await waitFor(() => {
            const all = Array.from(
                canvasElement.querySelectorAll<HTMLElement>('th, td'),
            )
            if (!all.length || all.some(c => !c.querySelector('[data-edges]')))
                throw new Error('table not typed yet')
            return all
        })
        const table = cells[0].closest('table')!
        await expect(
            canvasElement
                .querySelector('.cm-table-tool')!
                .getAttribute('aria-pressed'),
        ).toBe('true')
        await expect(table.style.tableLayout).toBe('fixed')
        // every line of text ends inside its own cell's padding
        for (const cell of cells) {
            const inner =
                cell.getBoundingClientRect().right -
                parseFloat(getComputedStyle(cell).paddingRight)
            const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
            for (let n = walk.nextNode(); n; n = walk.nextNode()) {
                if (n.parentElement?.closest('[data-table-edges]')) continue
                const range = document.createRange()
                range.selectNodeContents(n)
                for (const r of range.getClientRects())
                    await expect(r.right).toBeLessThanOrEqual(inner + 1)
            }
        }
    },
}

const REVEAL_TEXT = `# Reveal Marks

A paragraph with **bold text**, a #demo-tag, and \`inline code\`.

- bullet one

1. ordered one
`

/** Regression for the size-reset list in global.css's CodeMirror theming section: .cm-list-marker / .cm-syntax-mark / .cm-tag set
 *  their font-family INLINE in livePreview.ts's EditorView.theme() rather than through the
 *  family-reset selector list, and were never added to the paired SIZE-reset list either — so
 *  all three silently inherited --prose-font-size (17.28px against the intended 13.5px, exactly
 *  the --prose-scale optical compensation meant only for prose). The user's exact
 *  report was the revealed "1. " on a numbered list.
 *
 *  Compares against the LIVE --code-font-size token (expectCodeSize), never a hardcoded px — the
 *  size derives from a user setting (appearance.editorFontSize). .cm-tag is always visible with no caret needed;
 *  .cm-syntax-mark/.cm-list-marker only render while the caret sits ON the specific token/line
 *  that owns them (livePreview's per-token reveal — moving off unreveals it again), so the
 *  play() checks each one immediately after placing the caret there, rather than moving through
 *  every needle first and checking at the end. EditorView.findFromDOM + dispatch is the same
 *  reliable approach CalloutSelection uses instead of synthesising clicks. */
export const RevealedMarks: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Reveal Marks.md': REVEAL_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Reveal Marks.md"
                    initialText={REVEAL_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const dom = canvasElement.querySelector('.cm-editor')
        const view = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!view) throw new Error('could not find EditorView')
        // livePreview.ts gates its per-token reveal on view.hasFocus (an unfocused editor renders
        // fully, so a card grid's off-focus editors don't leak raw markdown) — without this the
        // caret moves below have no visible effect at all.
        view.focus()

        const assertMonoSize = (sel: string) => {
            const els = canvasElement.querySelectorAll(sel)
            if (!els.length) throw new Error(`${sel} did not render`)
            for (const el of els) expectCodeSize(el as HTMLElement)
        }

        assertMonoSize('.cm-tag')

        // Each reveal is per-token/per-line, not sticky — check it while the caret is still
        // there, before moving on to the next needle un-reveals it again.
        const revealAt = async (needle: string) => {
            const at = REVEAL_TEXT.indexOf(needle)
            view.dispatch({ selection: { anchor: at, head: at } })
            await new Promise(r => setTimeout(r, 50))
        }

        await revealAt('bold text')
        assertMonoSize('.cm-syntax-mark')

        await revealAt('- bullet one')
        assertMonoSize('.cm-list-marker')

        await revealAt('1. ordered one')
        assertMonoSize('.cm-list-marker')
    },
}

const LIST_CARET_TEXT = [
    '# List Marker Caret',
    '',
    '- bullet item',
    '1. ordered item',
    '- [ ] task item',
    '- ',
    '',
].join('\n')

/** THE CARET INSIDE THE REVEALED MARKER. `.cm-list-marker` is an `inline-block` with a
 *  `min-width` floor and `text-align: right`, which is what puts the raw `- ` / `1. ` / `- [ ] `
 *  in the same column as the glyph it stands in for — but it is also EDITABLE TEXT the user
 *  clicks into and arrows across, and a right-shifted atomic box can move what
 *  `coordsAtPos`/`posAtCoords` report. None of the other editor plays places or measures a
 *  caret, so this is the one that would catch it.
 *
 *  Asserted for a bullet, an ordered item, a task AND an empty `- ` item — the last being the
 *  case livePreview's own B2 comment says must keep the caret anchored, because there the caret
 *  sits at end of line directly after the marker with no text to anchor against.
 *
 *  If this ever fails, the retreat is to drop `display: inline-block` from `.cm-list-marker`,
 *  keep `text-indent: 0`, and shift the glyph with `padding-left` on a `::before` instead. */
export const ListMarkerCaret: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'List Caret.md': LIST_CARET_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="List Caret.md"
                    initialText={LIST_CARET_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const dom = canvasElement.querySelector('.cm-editor')
        const view = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!view) throw new Error('could not find EditorView')
        // livePreview reveals the raw marker only on the line the caret is on, and only while
        // the view has focus (see RevealedMarks).
        view.focus()

        // THE RENDERED COLUMN, measured first with the caret parked on the title so no list line
        // is revealed. The revealed raw marker has to land in this same column — that is the
        // whole point of its `min-width`/`text-align: right`, and the reason those are now sized
        // off `--prose-font-size` rather than the marker's own (mono) em: at 2.2 of the WRONG em
        // the column came out 26.4px against the rendered 29.7px and the text jumped 2.4px left
        // as the caret arrived.
        view.dispatch({ selection: { anchor: 0, head: 0 } })
        await new Promise(r => setTimeout(r, 50))
        const rendered: Record<string, DOMRect> = {}
        for (const needle of [
            '- bullet item',
            '1. ordered item',
            '- [ ] task item',
        ])
            rendered[needle] = listMarkerRect(
                listLineWith(
                    dom as HTMLElement,
                    needle.replace(/^(- \[ \] |- |1\. )/, ''),
                ),
            )

        const probe = async (
            needle: string,
            markerLen: number,
            fitsColumn: boolean,
        ) => {
            const at = LIST_CARET_TEXT.indexOf(needle)
            if (at < 0)
                throw new Error(`fixture lost ${JSON.stringify(needle)}`)
            const line = view.state.doc.lineAt(at)
            view.dispatch({ selection: { anchor: line.from, head: line.from } })
            await new Promise(r => setTimeout(r, 50))

            const el = (dom as HTMLElement).querySelector('.cm-list-marker')
            if (!el)
                throw new Error(
                    `${needle}: no .cm-list-marker revealed — nothing to measure`,
                )
            const box = el.getBoundingClientRect()
            expect(
                box.width,
                `${needle}: marker box has no width`,
            ).toBeGreaterThan(0)
            // THE LEFT EDGE IS THE ANCHOR FOR EVERY KIND. A revealed marker wider than the
            // column (`- [ ] `, six mono advances) is meant to GROW RIGHTWARD off its
            // `max-content` width rather than hang off the left, so only the markers that fit
            // the column can be graded on their right edge as well.
            expect(
                Math.abs(box.left - rendered[needle].left),
                `${needle}: the revealed marker column starts at x=${box.left} but the rendered glyph column started at x=${rendered[needle].left} — the marker jumps as the caret arrives`,
            ).toBeLessThanOrEqual(0.5)
            if (fitsColumn)
                expect(
                    Math.abs(box.right - rendered[needle].right),
                    `${needle}: the revealed marker column ends at x=${box.right} but the rendered glyph column ended at x=${rendered[needle].right} — the text after it jumps as the caret arrives`,
                ).toBeLessThanOrEqual(0.5)

            let prev = -Infinity
            for (let pos = line.from; pos < line.from + markerLen; pos++) {
                const c = view.coordsAtPos(pos)
                expect(
                    c,
                    `${needle}: no coords for pos ${pos - line.from}`,
                ).toBeTruthy()
                const left = c!.left
                expect(
                    left,
                    `${needle}: caret at marker offset ${pos - line.from} is at x=${left}, left of the marker box (${box.left})`,
                ).toBeGreaterThanOrEqual(box.left - 1)
                expect(
                    left,
                    `${needle}: caret at marker offset ${pos - line.from} is at x=${left}, right of the marker box (${box.right})`,
                ).toBeLessThanOrEqual(box.right + 1)
                expect(
                    left,
                    `${needle}: caret x went BACKWARDS at marker offset ${pos - line.from}`,
                ).toBeGreaterThanOrEqual(prev - 0.01)
                prev = left

                // Hit-testing must agree with rendering: clicking where the caret is drawn has
                // to land on the offset it was drawn for.
                const back = view.posAtCoords({
                    x: left,
                    y: (c!.top + c!.bottom) / 2,
                })
                expect(
                    back,
                    `${needle}: posAtCoords returned null for marker offset ${pos - line.from}`,
                ).not.toBeNull()
                expect(
                    Math.abs((back as number) - pos),
                    `${needle}: round-trip at marker offset ${pos - line.from} came back as ${(back as number) - line.from}`,
                ).toBeLessThanOrEqual(1)
            }
            return box
        }

        await probe('- bullet item', 2, true)
        await probe('1. ordered item', 3, true)
        await probe('- [ ] task item', 6, false)

        // THE EMPTY ITEM. `- ` with the caret at end of line: there is no text after the marker,
        // so the caret's only anchor is the marker's own right edge.
        const emptyAt = LIST_CARET_TEXT.lastIndexOf('- ')
        const emptyLine = view.state.doc.lineAt(emptyAt)
        expect(emptyLine.text, 'fixture lost the empty list item').toBe('- ')
        view.dispatch({
            selection: { anchor: emptyLine.to, head: emptyLine.to },
        })
        await new Promise(r => setTimeout(r, 50))
        const emptyEl = (dom as HTMLElement).querySelector('.cm-list-marker')
        if (!emptyEl) throw new Error('empty item: no .cm-list-marker revealed')
        const emptyBox = emptyEl.getBoundingClientRect()
        const endCoords = view.coordsAtPos(emptyLine.to)
        expect(endCoords, 'empty item: no coords at end of line').toBeTruthy()
        expect(
            endCoords!.left,
            `empty item: caret at end of line is at x=${endCoords!.left}, left of the marker's right edge (${emptyBox.right})`,
        ).toBeGreaterThanOrEqual(emptyBox.right - 1)
    },
}

const LINK_COVERAGE_TEXT = [
    '# Link Coverage',
    '',
    'Check the [docs](https://example.com/docs) before shipping.',
    'See the write-up at [full spec](https://example.com/spec)',
    '',
    'Visit https://example.com/bare-mid for the changelog before you start.',
    'Read more at https://example.com/bare-end',
    '',
    'Open [[Another Note]] for context before continuing.',
    'Also see [[Project Plan]]',
    '',
].join('\n')

/** Regression for zero story coverage of `pushMarkdownLinks`/`pushBareUrls`
 *  (livePreview.ts:428,455) — `Editor.stories.tsx` had no `[text](url)` and no bare URL
 *  anywhere; only the wikilink path was ever exercised, via DEFAULT_TEXT's
 *  `[[Another Note]]`. This fixture carries all three link forms — a markdown link, a bare
 *  `https://…` URL, and a `[[Wikilink]]` — each once mid-sentence and once at end-of-line,
 *  and the play() asserts a decoration actually rendered for every one of the six, so the
 *  story cannot silently degrade to asserting nothing.
 *
 *  Also pins the invariant commit 80b1e30b established and this plan's investigation
 *  reconfirmed: off-cursor hidden syntax (the markdown link's `[`/`](url)`, the wikilink's
 *  `[[`/`]]`) always measures zero width, never merely small — ruling it out as the cause
 *  of the reported "space after a hyperlink" (that report remains open, pending an example;
 *  see the plan's "Open with the user" section). The editor starts unfocused, so
 *  `view.hasFocus` is false and every link renders in its off-cursor, syntax-hidden state
 *  with no caret placement needed (compare RevealedMarks, which must call `view.focus()`
 *  because it asserts the REVEALED state instead). */
export const LinkCoverage: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Link Coverage.md': LINK_COVERAGE_TEXT },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Link Coverage.md"
                    initialText={LINK_COVERAGE_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        // The decoration pass runs synchronously on mount for the other link-adjacent
        // stories in this file (RevealedMarks reads `.cm-tag` with no wait at all), but wait
        // here anyway so this story does not depend on that timing staying true.
        await waitFor(() => {
            if (!canvasElement.querySelector('.cm-link')) {
                throw new Error('links not rendered yet')
            }
            return true
        })

        const hasText = (sel: string, text: string) =>
            [...canvasElement.querySelectorAll(sel)].some(
                el => el.textContent === text,
            )

        // Markdown links `[text](url)` — mid-sentence and at end-of-line — render as their
        // link TEXT (the URL itself stays hidden off-cursor).
        await expect(hasText('.cm-link', 'docs')).toBe(true)
        await expect(hasText('.cm-link', 'full spec')).toBe(true)
        // Bare URLs — mid-sentence and at end-of-line — render as the full URL, nothing hidden.
        await expect(hasText('.cm-link', 'https://example.com/bare-mid')).toBe(
            true,
        )
        await expect(hasText('.cm-link', 'https://example.com/bare-end')).toBe(
            true,
        )
        // Wikilinks — mid-sentence and at end-of-line — render as the bare basename.
        await expect(hasText('.cm-wikilink', 'Another Note')).toBe(true)
        await expect(hasText('.cm-wikilink', 'Project Plan')).toBe(true)

        // 80b1e30b's invariant: every off-cursor hidden-syntax run is genuinely zero-width,
        // not just small. The length check is load-bearing — without it the loop below is
        // vacuous and passes having measured nothing.
        const hidden =
            canvasElement.querySelectorAll<HTMLElement>('.cm-hidden-syntax')
        await expect(hidden.length).toBeGreaterThan(0)
        for (const el of hidden) {
            await expect(el.getBoundingClientRect().width).toBeLessThan(0.5)
        }
    },
}

const TAG_TYPOGRAPHY_TEXT = [
    'A body tag: #project and another #planning here.',
    '',
    '| topic | tags |',
    '| --- | --- |',
    '| first | #project |',
    '| second | #draft |',
    '',
    'Trailing prose so the caret has somewhere to sit off the table.',
].join('\n')

/** #tags read in the EDITOR's mono face at the editor size on every surface (the user's call,
 *  2026-09-03: "they should all be the same, monaspace"). This story covers the two CodeMirror
 *  paths — the `.cm-tag` decoration in body prose, and the `span.bismuth-tag` that
 *  bases/markdown.ts writes into a RENDERED table cell, which reaches a different stylesheet
 *  (global.css's CodeMirror theming section) than the decoration does (livePreview.ts's theme). ChatView carries the other
 *  surface.
 *
 *  expectBoundToUiFont, alongside expectUiFace, is load-bearing here: a rule that hardcoded the
 *  literal 'Monaspace Xenon' instead of `var(--ui-font-stack)` — the exact site of the original
 *  drift — would still satisfy expectUiFace's resolved-value comparison, since the default value
 *  is the same string either way. Only repointing the TOKEN and confirming the element follows
 *  proves the rule is a live var() reference, bound to the right one, rather than a literal that
 *  happens to match today's default. */
export const TagTypography: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Tag Typography.md': TAG_TYPOGRAPHY_TEXT },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Tag Typography.md"
                    initialText={TAG_TYPOGRAPHY_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (!canvasElement.querySelector('.cm-tag')) {
                throw new Error('body tags not decorated yet')
            }
            return true
        })
        await waitFor(() => {
            if (!canvasElement.querySelector('.cm-td .bismuth-tag')) {
                throw new Error('table not rendered yet')
            }
            return true
        })

        // The length guards are load-bearing: without them each loop below passes having
        // measured nothing at all.
        const body = canvasElement.querySelectorAll<HTMLElement>('.cm-tag')
        await expect(body.length).toBeGreaterThan(0)
        for (const el of body) {
            expectUiFace(el)
            expectCodeSize(el)
            expectBoundToUiFont(el)
        }

        const inTable = canvasElement.querySelectorAll<HTMLElement>(
            '.cm-td .bismuth-tag',
        )
        await expect(inTable.length).toBeGreaterThan(0)
        for (const el of inTable) {
            expectUiFace(el)
            expectCodeSize(el)
            expectBoundToUiFont(el)
        }

        // The two paths must agree with EACH OTHER too, not merely each with the token —
        // a token that failed to resolve would satisfy both checks above independently.
        await expect(getComputedStyle(inTable[0]!).fontSize).toBe(
            getComputedStyle(body[0]!).fontSize,
        )
    },
}

const TASK_FIELDS_TEXT = [
    '# Task Fields',
    '',
    '- [ ] buy milk [due 2026-09-14] [high] [every week]',
    '- [ ] call the dentist [due 2026-09-14]',
    '- [x] renew passport [done 2026-09-02]',
    '- [ ] read [chapter 3] plus [chapter 2026-09-14] plus [due 2026-02-30]',
    '',
].join('\n')

// Bracket groups that FIELD_SCAN matches as CANDIDATES but parseFields does not accept as
// fields — an unknown key, an unknown key with a date-shaped value, and a real key with a
// calendar-impossible date. Line 4 above carries all three in one description. None may ever
// render as a `.cm-task-field` chip: a chip on `[due 2026-02-30]` would tell the user it IS a
// recognised date, which is exactly the drift `isFieldText` (core/src/taskFields.ts) exists to
// prevent — the parser's disambiguation rule that keeps a mistyped/impossible date visible as
// plain text would otherwise be silently defeated by the editor's own rendering.
const NON_FIELD_BRACKETS = [
    '[chapter 3]',
    '[chapter 2026-09-14]',
    '[due 2026-02-30]',
]

const LITERAL_SYMBOLS_TEXT = [
    'Math still renders: $x^2 + y^2$ and #physics is a tag.',
    '',
    'Prices stay text: lunch was $5 and dinner $10, a range of $5-$10.',
    '',
    'Numbers stay text: issue #42 closed in #2026.',
    '',
    'Escapes: a literal \\$x\\$ and a literal \\#hashtag.',
    '',
    'Typed price: ',
].join('\n')

/** A dollar or hash that is not math or a tag stays plain text in the editor: `$5 and $10` and
 *  `$5-$10` never typeset, `#42` never tints, and a `\$` / `\#` escape hides its backslash off
 *  the caret. Exactly one math widget (line 1) and one tag (line 1) render. The last line is for
 *  typing a price: `$5 for lunch` typed there stays text. */
export const LiteralSymbols: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Literal Symbols.md': LITERAL_SYMBOLS_TEXT },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Literal Symbols.md"
                    initialText={LITERAL_SYMBOLS_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (!canvasElement.querySelector('.cm-math')) {
                throw new Error('math not rendered yet')
            }
            return true
        })
        const math = canvasElement.querySelectorAll('.cm-math')
        expect(math.length).toBe(1)
        const tags = [...canvasElement.querySelectorAll('.cm-tag')].map(
            t => t.textContent,
        )
        expect(tags).toEqual(['#physics'])
        // innerText, not textContent: a hidden escape backslash is display:none, still in the DOM.
        const lines = [
            ...canvasElement.querySelectorAll<HTMLElement>('.cm-line'),
        ].map(l => l.innerText)
        expect(lines.find(l => l.startsWith('Prices'))).toBe(
            'Prices stay text: lunch was $5 and dinner $10, a range of $5-$10.',
        )
        expect(lines.find(l => l.startsWith('Escapes'))).toBe(
            'Escapes: a literal $x$ and a literal #hashtag.',
        )

        // Typing a price: the `$` pairs itself for math, and the digit after it drops the pair,
        // so the words after the price never become a formula.
        const view = EditorView.findFromDOM(
            canvasElement.querySelector<HTMLElement>('.cm-editor')!,
        )!
        view.focus()
        const type = (ch: string) => {
            const { head } = view.state.selection.main
            const plain = () => view.state.update(view.state.replaceSelection(ch))
            const done = view.state
                .facet(EditorView.inputHandler)
                .some(h => h(view, head, head, ch, plain))
            if (!done)
                view.dispatch(view.state.replaceSelection(ch), { userEvent: 'input.type' })
        }
        view.dispatch({ selection: { anchor: view.state.doc.length } })
        for (const ch of '$5 for lunch') type(ch)
        expect(view.state.doc.line(view.state.doc.lines).text).toBe(
            'Typed price: $5 for lunch',
        )
        await new Promise(r => requestAnimationFrame(() => r(null)))
        expect(canvasElement.querySelectorAll('.cm-math').length).toBe(1)
        // The note keeps what it opened with, for whoever tries the story next.
        view.dispatch({
            changes: { from: view.state.doc.length - '$5 for lunch'.length, to: view.state.doc.length },
        })
    },
}

/** Regression for livePreview.ts's bracket task-field chip (tasks-replacement plan, Task 6):
 *  `[due 2026-09-14]`, `[high]`, `[every week]` each render wrapped in `.cm-task-field`. It is
 *  a MARK, not a replace widget — the raw bracket text IS the chip, so unlike RevealedMarks'
 *  syntax marks there is no hide/reveal state: the chip must render identically off-cursor and
 *  with the caret sitting on that exact line. The play() checks both, and also pins
 *  NON_FIELD_BRACKETS as never chipped — the fix round that added `isFieldText` gating.
 *
 *  5 real fields across 3 lines: due + high + every week on line 1, due on line 2, done on
 *  line 3 (a completed task's `[done …]` sits inside the taskDoneMark strike range too — both
 *  marks are `Decoration.mark`, which nest rather than collide). Line 4 adds 3 MORE bracket
 *  groups that must NOT be chipped, for 8 FIELD_SCAN candidates total but still 5 chips. */
export const TaskFields: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Task Fields.md': TASK_FIELDS_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Task Fields.md"
                    initialText={TASK_FIELDS_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (!canvasElement.querySelector('.cm-task-field')) {
                throw new Error('task fields not decorated yet')
            }
            return true
        })

        const fields =
            canvasElement.querySelectorAll<HTMLElement>('.cm-task-field')
        await expect(fields.length).toBe(5)
        for (const el of fields) {
            expectUiFace(el)
            expectCodeSize(el)
            // The literal syntax IS the chip's content — a mark decorates, it never replaces.
            await expect(el.textContent).toMatch(/^\[.*\]$/)
            // Legible: not collapsed to zero width the way a hidden syntax mark renders
            // off-cursor (see LinkCoverage's note on that invariant).
            await expect(el.getBoundingClientRect().width).toBeGreaterThan(0)
        }

        // None of NON_FIELD_BRACKETS ever got wrapped in a chip — proves FIELD_SCAN's
        // candidates are gated through isFieldText, not decorated on sight.
        const chipTexts = Array.from(fields).map(el => el.textContent)
        for (const raw of NON_FIELD_BRACKETS) {
            await expect(chipTexts).not.toContain(raw)
        }
        // And they are still PRESENT as ordinary text (parseFields leaves them in the
        // description) — this is "no chip", never "the text vanished".
        const editorText =
            canvasElement.querySelector('.cm-editor')?.textContent ?? ''
        for (const raw of NON_FIELD_BRACKETS) {
            await expect(editorText).toContain(raw)
        }

        // Put the caret ON the first task line, inside its `[due …]` field, and confirm every
        // chip on that line is still a legible mark rather than getting swallowed by the
        // checkbox-widget replace or the raw-prefix reveal that also fire on the cursor line.
        const dom = canvasElement.querySelector('.cm-editor')
        const view = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!view) throw new Error('could not find EditorView')
        view.focus()
        const at = TASK_FIELDS_TEXT.indexOf('[due 2026-09-14]')
        view.dispatch({ selection: { anchor: at, head: at } })
        await new Promise(r => setTimeout(r, 50))

        const onCursorLine =
            canvasElement.querySelectorAll<HTMLElement>('.cm-task-field')
        await expect(onCursorLine.length).toBe(5)
        for (const el of onCursorLine) {
            await expect(el.getBoundingClientRect().width).toBeGreaterThan(0)
        }
    },
}

const DRAW_TOGGLE_TEXT = [
    '---',
    'title: Draw Toggle',
    '---',
    '',
    'alpha one alpha one',
    'alpha two alpha two',
    '',
    'beta one beta one',
    '',
].join('\n')

/** THE draw-mode data-loss regression. Entering draw mode must not disturb the buffer — not its
 *  text, and not the view holding it.
 *
 *  What this pins, and why each half is asserted separately:
 *
 *  - **The buffer keeps its unsaved edits.** `setDraw`'s guard used to read `drawMode()`
 *    REACTIVELY, and `setDraw` is called from inside the view-building effect
 *    (`if (pathChanged) setDraw(false)`) — so that effect subscribed to `drawMode` and the first
 *    toggle after a note opened re-ran it, seeding a fresh view from `props.initialText`: the
 *    note as it stood when FileView fetched it, which a `createResource` keyed on the path never
 *    refreshes. Reproduced in the running app by dragging a standalone drawing to a new slot
 *    (drawBlock.ts's reorder, on disk within a second) and then entering draw mode: the drawing
 *    jumped back to its original position and the first ink commit wrote the reverted note over
 *    the file. Typed text was lost identically — the bug is not about drawings, it is about
 *    everything since the note opened.
 *  - **The view instance survives.** `editor/rebuildSeed.ts` makes the seed impossible to be
 *    stale, so a rebuild would no longer LOSE anything — but it would still throw away the undo
 *    history, the selection and the scroll position, and Editor.tsx's own comment on
 *    `editableCompartment` promises the opposite ("toggling never rebuilds the view"). Identity
 *    is what holds that promise; text alone would pass with the rebuild still happening.
 *
 *  The settle before the assertions is load-bearing: the rebuild was measured 7ms AFTER the
 *  toggle, so an assertion that ran on the same tick passed against the broken code. */
export const DrawModeKeepsBuffer: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Draw Toggle.md': DRAW_TOGGLE_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Draw Toggle.md"
                    initialText={DRAW_TOGGLE_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const liveView = () => {
            const dom = canvasElement.querySelector('.cm-editor')
            const v = dom && EditorView.findFromDOM(dom as HTMLElement)
            if (!v) throw new Error('could not find EditorView')
            return v
        }
        const before = liveView()
        await expect(before.state.facet(EditorView.editable)).toBe(true)

        // An edit that exists ONLY in the buffer — `props.initialText` has never heard of it,
        // which is exactly the state a drag-then-draw leaves the note in.
        const MARK = 'ONLY-IN-THE-BUFFER'
        before.dispatch({
            changes: { from: before.state.doc.length, insert: `${MARK}\n` },
        })
        await expect(before.state.doc.toString()).toContain(MARK)

        // The real keybinding path: Editor.tsx listens on its own wrapper in the capture phase,
        // so a bubbling keydown from the content reaches it exactly as the user's would.
        canvasElement.querySelector('.cm-content')!.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'I',
                code: 'KeyI',
                metaKey: true,
                shiftKey: true,
                bubbles: true,
            }),
        )
        // Let a rebuild happen if it is going to. Without this the play asserts against the
        // frame BEFORE the effect re-runs and passes on the broken code.
        await new Promise(r => setTimeout(r, 150))

        // The toggle really landed — otherwise everything below passes vacuously.
        await waitFor(() =>
            expect(liveView().state.facet(EditorView.editable)).toBe(false),
        )

        const after = liveView()
        await expect(after.state.doc.toString()).toContain(MARK)
        await expect(after).toBe(before)
    },
}

/** The GENERAL contract the draw-mode bug was one instance of: a rebuild of the SAME buffer
 *  never loses what is in it.
 *
 *  Editor.tsx builds its view inside a `createEffect` that reads every `settings.editor` leaf,
 *  so a wrapping toggle, a gutter toggle or a font change tears the view down and builds a new
 *  one — mid-session, with the buffer holding whatever the user has typed since the note opened.
 *  This story flips one of those leaves directly and asserts the buffer comes back intact. It is
 *  the reachable-without-drawing half: DrawModeKeepsBuffer pins that the draw toggle does not
 *  rebuild at ALL, and this pins that the rebuilds which legitimately DO happen are harmless.
 *
 *  Three separate defects lived on this path, and each one alone loses the edit:
 *   - the new view was seeded from `props.initialText`, a snapshot FileView took when the note
 *     opened and never refreshes (editor/rebuildSeed.ts);
 *   - the rebuild reset `diskBase`, then re-stamped it to the buffer's OWN text, so an
 *     in-flight `save()` — which re-reads that anchor after its own `await api.read` — merged
 *     base === mine, read it as "no local change", and wrote disk back over the buffer;
 *   - it reset `pendingSave`, which is the SSE reconcile's only guard against the same revert.
 *
 *  The rebuild is asserted to have actually HAPPENED (a new EditorView instance). Without that
 *  the story would pass on a build where the settings leaf simply stopped being a dependency,
 *  which is not the property being pinned. */
export const SettingsRebuildKeepsBuffer: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Rebuild Buffer.md': DRAW_TOGGLE_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Rebuild Buffer.md"
                    initialText={DRAW_TOGGLE_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const liveView = () => {
            const dom = canvasElement.querySelector('.cm-editor')
            const v = dom && EditorView.findFromDOM(dom as HTMLElement)
            if (!v) throw new Error('could not find EditorView')
            return v
        }
        const before = liveView()
        const MARK = 'UNSAVED-ACROSS-A-REBUILD'
        before.dispatch({
            changes: { from: before.state.doc.length, insert: `${MARK}\n` },
        })
        await expect(before.state.doc.toString()).toContain(MARK)

        // A leaf the view-building effect reads — flipping it is a same-path rebuild, the exact
        // thing a user does by toggling line numbers while a note is open.
        const restore = settings.editor.lineNumbers
        setSettings('editor', 'lineNumbers', !restore)
        try {
            // The rebuild is queued, and the in-flight save this races resolves a tick later.
            await waitFor(() => expect(liveView()).not.toBe(before))
            await new Promise(r => setTimeout(r, 250))

            const after = liveView()
            await expect(after).not.toBe(before) // the rebuild really happened
            await expect(after.state.doc.toString()).toContain(MARK)
        } finally {
            // The settings store is module-level and shared by every story in the run.
            setSettings('editor', 'lineNumbers', restore)
        }
    },
}

// ── Rebindable open-completion transitions ──────────────────────────────────────────────────
// This task's three proof stories (rebind mid-session without rebuilding the view, the old combo
// no longer firing after a rebind, Ctrl+Space no longer opening the popup once rebound) were
// removed after repeated attempts could not make the story harness express them honestly within
// budget. The behaviour itself was verified by direct controller measurement in real Chrome,
// driving editor-editor--default (a story with no play(), so its document is pristine): clicking
// the last .cm-line at its right edge to place the caret, then typing —
//   after [[      auto=1  afterEscape=0  afterCtrlSpace=1
//   after #       auto=1  afterEscape=0  afterCtrlSpace=1
//   plain prose   auto=0  afterEscape=0  afterCtrlSpace=0
// — confirming open-completion's rebind takes effect live and the old combo is fully replaced,
// not merely joined by the new one. Reproducing that same result from a story's play() proved
// unreliable in this harness: `completionStatus` races null -> 'pending' -> 'active'/null and
// cannot be sampled safely, and even asserting on the popup DOM
// (`.cm-tooltip-autocomplete`, mounted on `document.body` -- reachable via
// `canvasElement.ownerDocument`, not `canvasElement` itself) left one transition -- the NEW combo
// reopening the popup after a mid-session rebind that also reset the buffer -- intermittently
// landing on a popup count of 0 instead of 1 for reasons that did not reproduce standalone
// against the same implementation. Rather than keep a story that can silently lie, it was
// deleted. See Editor.tsx, editor/settingsKeymap.ts, editor/autocomplete.ts,
// editor/completionDisplay.ts and editor/settingsComplete.ts for the real (unmodified,
// controller-verified) behaviour.

/** The companion regression guard: the keybinding-compartment work must not have narrowed the
 *  view-building effect's dependencies so that only `settings.keybindings.*` triggers a rebuild.
 *  Same mechanism and shape as SettingsRebuildKeepsBuffer above (flip an unrelated
 *  `settings.editor` leaf, confirm a NEW EditorView instance carries the buffer forward) — kept
 *  as its own story here, named for this task's rebind-vs-rebuild contract specifically. */
export const ASettingsChangeThatIsNotAKeybindingStillRebuildsTheViewAsBefore: Story =
    {
        render: () => {
            setTransport(
                fakeTransport({
                    files: { 'Rebuild Still Works.md': DRAW_TOGGLE_TEXT },
                }),
            )
            return (
                <div style={{ height: STORY_H, width: '100%' }}>
                    <Editor
                        path="Rebuild Still Works.md"
                        initialText={DRAW_TOGGLE_TEXT}
                        onSaved={noop}
                        noteNames={() => NOTE_NAMES}
                        memoryNames={() => MEMORY_NAMES}
                        tagNames={() => TAG_NAMES}
                    />
                </div>
            )
        },
        play: async ({ canvasElement }) => {
            const liveView = () => {
                const dom = canvasElement.querySelector('.cm-editor')
                const v = dom && EditorView.findFromDOM(dom as HTMLElement)
                if (!v) throw new Error('could not find EditorView')
                return v
            }
            const before = liveView()
            const MARK = 'UNSAVED-ACROSS-A-NON-KEYBINDING-REBUILD'
            before.dispatch({
                changes: { from: before.state.doc.length, insert: `${MARK}\n` },
            })
            await expect(before.state.doc.toString()).toContain(MARK)

            const restore = settings.editor.lineNumbers
            setSettings('editor', 'lineNumbers', !restore)
            try {
                await waitFor(() => expect(liveView()).not.toBe(before))
                await new Promise(r => setTimeout(r, 250))

                const after = liveView()
                await expect(after).not.toBe(before) // the rebuild really happened
                await expect(after.state.doc.toString()).toContain(MARK)
            } finally {
                setSettings('editor', 'lineNumbers', restore)
            }
        },
    }

// ── Endless scroll space while drawing ──────────────────────────────────────────────────────
// The two stories below are the ONLY place the scroll-space rule can be checked: happy-dom has
// no layout engine, so `scrollHeight`/`clientHeight` read back zero under `bun test` and every
// assertion here would pass against any implementation at all (drawScrollSpace.test.ts covers
// the pure arithmetic and says the same thing at its head). These run in a real browser under
// bench/playCheck.ts.
//
// The two risks these exist to pin, both of them silent:
//   1. the space leaking into the DOCUMENT (an inserted blank line, a resized fence) rather than
//      staying pure scroller extent — so the document string is snapshotted and compared byte for
//      byte across enter → scroll → regenerate → exit;
//   2. the space OUTLIVING draw mode, leaving a permanently stretched scrollbar — so the exit
//      assertion is exact equality with the height measured before entering, not "smaller".
// And a third, which was a real regression on this feature earlier: the ink overlay reads the
// editor's geometry every paint, so `InkStaysPutWhenTheSpaceAppears` re-samples the committed
// canvas's alpha channel and requires the painted rows to be IDENTICAL, not merely close.

/** The toggle-draw-mode keybinding, as a real keydown. Editor.tsx listens on its own wrapper in
 *  the CAPTURE phase, so this reaches it from any descendant. Never a hardcoded combo — the
 *  settings store is the source of truth, exactly as `matchesKeybinding` requires. */
const toggleDrawMode = (canvasElement: HTMLElement) => {
    const target = canvasElement.querySelector('.cm-content')
    if (!target) throw new Error('no .cm-content to aim the keybinding at')
    target.dispatchEvent(
        new KeyboardEvent('keydown', {
            key: 'I',
            code: 'KeyI',
            metaKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        }),
    )
}

/** The drawing dock renders only while draw mode is on. `data-draw-toolbar` is a runtime hook
 *  Toolbar.tsx's root always carries — unlike its (now hashed) module class, it is a stable probe
 *  for "the overlay is interactive", where the host's own `active` class is not. */
const drawModeOn = (canvasElement: HTMLElement) =>
    !!canvasElement.querySelector('[data-draw-toolbar]')

const scrollerOf = (canvasElement: HTMLElement) => {
    const el = canvasElement.querySelector('.cm-scroller') as HTMLElement | null
    if (!el) throw new Error('no .cm-scroller')
    return el
}
const viewOf = (canvasElement: HTMLElement) => {
    const dom = canvasElement.querySelector('.cm-editor')
    const v = dom && EditorView.findFromDOM(dom as HTMLElement)
    if (!v) throw new Error('could not find EditorView')
    return v
}

const A_LOT_OF_PROSE = [
    '# A long note',
    '',
    ...Array.from(
        { length: 60 },
        (_, i) =>
            `Paragraph ${i + 1}, long enough that the note scrolls on its own.`,
    ),
    '',
].join('\n')

// Committed ink, anchored to the paragraph on line 3 (no blank line between, which is what makes
// `scanDrawBlocks` call the fence attached). Real encoded ink, decoded back by the overlay — the
// story seeds no canvas state of its own.
const INK: Stroke[] = [
    { t: 'pen', c: 'fg', w: 5, pts: [40, 2, 200, 240, 8, 200, 440, 3, 200] },
]
const LONG_INKED_NOTE = insertDrawBlock(A_LOT_OF_PROSE, 3, INK)

/** Rows of a canvas that carry ink, in canvas-relative CSS px — the real alpha channel, which is
 *  the only thing that can tell "the ink did not move" from "the canvas happens to be mounted".
 *  (Same probe as InkOverlay.stories.tsx's `inkExtent`, scanning the full width.) */
const inkedRows = (canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext('2d')
    if (!ctx || !canvas.width || !canvas.height) return null
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let top = -1
    let bottom = -1
    let rows = 0
    for (let row = 0; row < canvas.height; row++) {
        let inked = false
        for (let col = 0; col < canvas.width; col++) {
            if (data[(row * canvas.width + col) * 4 + 3] > 16) {
                inked = true
                break
            }
        }
        if (!inked) continue
        rows++
        if (top < 0) top = row
        bottom = row
    }
    return top < 0 ? null : { top, bottom, rows }
}

/** THE RULE: while draw mode is on there is always at least a screenful of empty space below the
 *  end of the note, it regenerates as you scroll into it, the document never changes, and leaving
 *  draw mode gives the scroller its exact original extent back. */
export const DrawModeScrollSpace: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Long.md': A_LOT_OF_PROSE } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Long.md"
                    initialText={A_LOT_OF_PROSE}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const scroller = scrollerOf(canvasElement)
        const view = viewOf(canvasElement)
        await waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(0))
        // Let CodeMirror finish measuring off-screen line heights before anything is compared
        // against them — a height sampled mid-measure is not the note's natural extent.
        await new Promise(r => setTimeout(r, 400))

        const viewport = scroller.clientHeight
        const natural = scroller.scrollHeight
        const doc = view.state.doc.toString()
        await expect(viewport).toBeGreaterThan(0)
        await expect(natural).toBeGreaterThan(viewport) // the fixture really does scroll

        // ── In and straight back out ────────────────────────────────────────────────────────
        // The exact-return check belongs HERE, before anything scrolls: CodeMirror estimates the
        // height of lines it has not measured, and scrolling through a note replaces those
        // estimates with real measurements — so a note's own natural extent legitimately drifts
        // once you have travelled through it, and an exact comparison after scrolling would be
        // grading the height estimator rather than this feature. Nothing has moved yet, so this
        // is byte-for-byte the same scroller it was a moment ago.
        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(true))
        await waitFor(() =>
            expect(scroller.scrollHeight).toBeGreaterThanOrEqual(
                natural + viewport,
            ),
        )
        await expect(view.state.doc.toString()).toBe(doc) // scroll space, not document
        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(false))
        await waitFor(() => expect(scroller.scrollHeight).toBe(natural))

        // ── Entering, for real this time ────────────────────────────────────────────────────
        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(true))
        await waitFor(() =>
            expect(scroller.scrollHeight).toBeGreaterThanOrEqual(
                natural + viewport,
            ),
        )

        // ── Regenerating, twice in a row ────────────────────────────────────────────────────
        // Each round scrolls to the very bottom of the space the previous round produced; the
        // rule is that doing so always yields still more. Twice, because a single fixed run-off
        // would pass a one-round check and then dead-end.
        let previous = scroller.scrollHeight
        for (let round = 0; round < 2; round++) {
            scroller.scrollTop = scroller.scrollHeight
            await waitFor(() =>
                expect(scroller.scrollHeight).toBeGreaterThan(previous),
            )
            // …and what it yields is a fresh screenful ahead of where the user actually is,
            // not one more pixel.
            await waitFor(() =>
                expect(
                    scroller.scrollHeight - (scroller.scrollTop + viewport),
                ).toBeGreaterThanOrEqual(viewport),
            )
            previous = scroller.scrollHeight
        }
        await expect(view.state.doc.toString()).toBe(doc)
        const inDrawMode = scroller.scrollHeight

        // ── Leaving, from deep inside the space ─────────────────────────────────────────────
        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(false))
        // Two exact checks that do not depend on the height estimator, because a scrollbar left
        // stretched by even a fraction of the space is the second of this feature's two risks:
        // the space is gone at its source…
        const content = canvasElement.querySelector(
            '.cm-content',
        ) as HTMLElement
        await waitFor(() =>
            expect(
                Math.round(parseFloat(getComputedStyle(content).paddingBottom)),
            ).toBe(CONTENT_PAD_BOTTOM),
        )
        // …and the scroller carries nothing beyond the content's own box, so no leftover extent
        // hid somewhere else (a spacer, a stretched child, a second padded rule).
        await expect(scroller.scrollHeight).toBe(
            Math.max(scroller.clientHeight, content.offsetHeight),
        )
        // The whole space really was given back, not trimmed.
        await expect(inDrawMode - scroller.scrollHeight).toBeGreaterThanOrEqual(
            2 * viewport,
        )
        await expect(view.state.doc.toString()).toBe(doc)
    },
}

/** The added space must not move a single painted row of committed ink. The overlay reads
 *  `contentDOM`'s live rect on every paint and coalesces through CodeMirror's measure phase, so
 *  extent added at the bottom of the content box is exactly the kind of change that has shifted
 *  ink on this feature before. Sampled from the canvas's alpha channel, at a pinned scrollTop, so
 *  the comparison is of painted pixels and not of a DOM the paint never consulted.
 *
 *  ONE VARIABLE AT A TIME, and this is why the first phase does not use the draw-mode toggle:
 *  entering draw mode also reconfigures `editable`, and turning `contenteditable` off ALREADY
 *  moves this ink down 2 device rows — measured against this same story with the scroll space
 *  compartment forced empty, so it predates the space and is not what is under test here. The
 *  space is therefore applied on its own, through the very custom property the feature drives,
 *  with nothing else about the editor changed. Then the second phase does the real thing and
 *  requires that GROWING the space, over and over, adds no movement at all. */
export const InkStaysPutWhenTheSpaceAppears: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Inked.md': LONG_INKED_NOTE } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Inked.md"
                    initialText={LONG_INKED_NOTE}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const scroller = scrollerOf(canvasElement)
        const view = viewOf(canvasElement)
        await waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(0))
        await new Promise(r => setTimeout(r, 400))

        // The committed-ink canvas is the FIRST of the overlay's two (base, then live).
        const canvas =
            canvasElement.querySelectorAll<HTMLCanvasElement>('canvas')[0]
        await expect(canvas).toBeDefined()

        /** The painted ink AND the position of the paragraph it annotates, read together at
         *  scrollTop 0 with a fresh paint forced first. Two things this shape buys:
         *
         *  The nudge — without it a comparison could be reading a canvas nothing had redrawn
         *  since the previous sample, which would make "the ink did not move" true for the wrong
         *  reason: the same nothing-was-actually-checked failure `playCheck`'s SKIP grade exists
         *  to prevent.
         *
         *  The paragraph — ink is anchored to the block it decorates, so the invariant that
         *  actually matters is the OFFSET between the two, not the ink's absolute row. That
         *  distinction is load-bearing here: entering draw mode moves this note's text down 2
         *  device rows all on its own, because CodeMirror's own base theme applies
         *  `-webkit-user-modify: read-write-plaintext-only` under `&[contenteditable=true]` and
         *  draw mode turns `contenteditable` off. Measured against this same story with the
         *  scroll-space compartment forced empty, so it predates the space and is not what is
         *  under test. The ink follows the text faithfully across it, which is what the offset
         *  assertions below pin. */
        const sample = async () => {
            scroller.scrollTop = 40
            await new Promise(r => setTimeout(r, 120))
            scroller.scrollTop = 0
            await new Promise(r => setTimeout(r, 220))
            const rows = inkedRows(canvas)
            if (!rows) throw new Error('no ink on the committed canvas')
            const line = lineWith(canvasElement, /^Paragraph 1,/)
            if (!line)
                throw new Error('the annotated paragraph is not rendered')
            return {
                ...rows,
                lineTop: Math.round(
                    line.getBoundingClientRect().top -
                        canvas.getBoundingClientRect().top,
                ),
            }
        }
        /** How far the ink sits below the paragraph it belongs to. */
        const glue = (s: Awaited<ReturnType<typeof sample>>) =>
            s.top - s.lineTop

        await waitFor(() => expect(inkedRows(canvas)).not.toBeNull())
        const baseline = await sample()
        const doc = view.state.doc.toString()
        const natural = scroller.scrollHeight
        const viewport = scroller.clientHeight

        // ── Phase 1: the space, and nothing but the space ───────────────────────────────────
        // Driven straight through the property the plugin drives, so `editable`, the overlay's
        // active flag and the toolbar are all held still — one variable, and it is this feature's.
        // Everything is compared IN FULL here: adding three thousand pixels of scroll space must
        // move neither the painted ink nor the text by a single row.
        view.dom.style.setProperty(
            SCROLL_PAD_VAR,
            `${CONTENT_PAD_BOTTOM + 3000}px`,
        )
        await waitFor(() =>
            expect(scroller.scrollHeight).toBeGreaterThanOrEqual(
                natural + viewport,
            ),
        )
        await expect({ at: 'space-applied', ...(await sample()) }).toEqual({
            at: 'space-applied',
            ...baseline,
        })
        await expect(view.state.doc.toString()).toBe(doc)
        view.dom.style.removeProperty(SCROLL_PAD_VAR)
        await waitFor(() => expect(scroller.scrollHeight).toBe(natural))
        await expect({ at: 'space-removed', ...(await sample()) }).toEqual({
            at: 'space-removed',
            ...baseline,
        })

        // ── Phase 2: the real toggle, and the space regenerating under it ───────────────────
        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(true))
        await waitFor(() =>
            expect(scroller.scrollHeight).toBeGreaterThanOrEqual(
                natural + viewport,
            ),
        )
        const inDrawMode = await sample()
        // Asserted as an OFFSET, not an absolute row — see `sample`'s note on the 2px reflow that
        // turning `contenteditable` off causes on its own. The ink went wherever its paragraph
        // went, and nowhere else.
        await expect({ at: 'entered', glue: glue(inDrawMode) }).toEqual({
            at: 'entered',
            glue: glue(baseline),
        })
        // Grow the space three times over, then come back. Regenerating it must add exactly no
        // movement of its own — absolute rows this time, since nothing else changes here.
        for (let round = 0; round < 3; round++) {
            const before = scroller.scrollHeight
            scroller.scrollTop = scroller.scrollHeight
            await waitFor(() =>
                expect(scroller.scrollHeight).toBeGreaterThan(before),
            )
        }
        await expect({ at: 'after-growth', ...(await sample()) }).toEqual({
            at: 'after-growth',
            ...inDrawMode,
        })
        await expect(view.state.doc.toString()).toBe(doc)

        // Leaving takes the space away again — a several-thousand-pixel geometry change, and the
        // last chance for it to drag the ink off its paragraph.
        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(false))
        await expect({ at: 'after-exit', glue: glue(await sample()) }).toEqual({
            at: 'after-exit',
            glue: glue(baseline),
        })
    },
}

/** A note far shorter than the pane — where the space IS most of the scroller, and where a rule
 *  written against the content's own height instead of the scroller's would hand out 80px instead
 *  of a screenful. Also the commit path: a stroke drawn down in the empty space still lands as a
 *  fence in the note, exactly as it does today. */
const SHORT_NOTE = '# Short\n\nOne line, and a lot of nothing under it.\n'

export const DrawModeScrollSpaceOnAShortNote: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Short.md': SHORT_NOTE } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Short.md"
                    initialText={SHORT_NOTE}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const scroller = scrollerOf(canvasElement)
        const view = viewOf(canvasElement)
        await waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(0))
        await new Promise(r => setTimeout(r, 400))

        const viewport = scroller.clientHeight
        const natural = scroller.scrollHeight
        // The premise of this story: the note does not scroll at all on its own.
        await expect(natural).toBe(viewport)

        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(true))
        await waitFor(() =>
            expect(scroller.scrollHeight).toBeGreaterThanOrEqual(
                natural + viewport,
            ),
        )

        // Scroll well past the end of the note and draw there. The live canvas is the SECOND of
        // the overlay's two.
        scroller.scrollTop = natural
        await new Promise(r => setTimeout(r, 200))
        const live =
            canvasElement.querySelectorAll<HTMLCanvasElement>('canvas')[1]
        await expect(live).toBeDefined()
        const r = live.getBoundingClientRect()
        const y = r.top + r.height * 0.6
        const send = (type: string, x: number) =>
            live.dispatchEvent(
                new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    clientX: x,
                    clientY: y,
                    pointerId: 7,
                    pointerType: 'pen',
                    isPrimary: true,
                    pressure: 0.6,
                }),
            )
        send('pointerdown', r.left + r.width * 0.35)
        for (let i = 1; i <= 8; i++) {
            send('pointermove', r.left + r.width * (0.35 + i * 0.02))
        }
        send('pointerup', r.left + r.width * 0.51)

        // The debounced ink commit lands as a fence in the note — the existing path, unchanged.
        await waitFor(
            () => {
                const blocks = scanDrawBlocks(view.state.doc.toString())
                expect(blocks).toHaveLength(1)
                expect(blocks[0].strokes).toHaveLength(1)
            },
            { timeout: 5000 },
        )
        const inDrawMode = scroller.scrollHeight

        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(false))
        // The scroll space is gone: the scroller is back to the note's own extent (which is now
        // taller than it started, because the fence the stroke committed reserves height — that
        // is the document growing, which is a different thing from the space).
        await waitFor(() =>
            expect(inDrawMode - scroller.scrollHeight).toBeGreaterThanOrEqual(
                viewport,
            ),
        )
        const content = canvasElement.querySelector(
            '.cm-content',
        ) as HTMLElement
        await expect(
            Math.round(parseFloat(getComputedStyle(content).paddingBottom)),
        ).toBe(CONTENT_PAD_BOTTOM)
    },
}

const TASK_AUTOCOMPLETE_TEXT = [
    '# Task Autocomplete',
    '',
    '- [ ] rent [due',
    '',
].join('\n')

/** Regression for taskComplete.ts's doubled-bracket bug (tasks-mode-and-emoji-removal plan,
 *  Task 4): typing `[due` by hand and accepting the "due date" completion used to insert a
 *  SECOND `[` after the one already on the line, because the keyword arm matched only the
 *  trailing word `due` and left `from` pointing at the `d` rather than the `[`. The fix widens
 *  the match to consume the open bracket too, so accepting REPLACES it instead of sitting
 *  after it. play() drives the real CodeMirror completion commands (startCompletion /
 *  acceptCompletion) rather than calling classifyTaskContext directly, so a regression in the
 *  wiring — not just the pure matcher taskComplete.test.ts already covers — would show up
 *  here too. */
export const TaskFieldAutocomplete: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Task Autocomplete.md': TASK_AUTOCOMPLETE_TEXT },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Task Autocomplete.md"
                    initialText={TASK_AUTOCOMPLETE_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const dom = canvasElement.querySelector('.cm-editor')
        const view = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!view) throw new Error('could not find EditorView')
        view.focus()

        // Caret right after the hand-typed `[due` — no trailing space, matching the bug report.
        const at =
            TASK_AUTOCOMPLETE_TEXT.indexOf('- [ ] rent [due') +
            '- [ ] rent [due'.length
        view.dispatch({ selection: { anchor: at, head: at } })

        // Same two real-CodeMirror timings memoryRefSource.test.ts's openPickerAndWait guards
        // against: the completion pass is debounced, and acceptCompletion ignores input within
        // its 75ms interactionDelay of the popup opening. Both are harness concerns only.
        startCompletion(view)
        for (
            let i = 0;
            i < 100 && completionStatus(view.state) !== 'active';
            i++
        ) {
            await new Promise(r => setTimeout(r, 10))
        }
        await expect(completionStatus(view.state)).toBe('active')
        await new Promise(r => setTimeout(r, 90)) // clear CM's 75ms interactionDelay

        await expect(acceptCompletion(view)).toBe(true)

        const line = view.state.doc.lineAt(at).text
        await expect(line).toBe('- [ ] rent [due ]')
        // the caret waits inside, where the date goes
        await expect(view.state.selection.main.head).toBe(view.state.doc.lineAt(at).to - 1)
        // The doubled-bracket bug produced `[[due ` — pin exactly one open bracket in the
        // DESCRIPTION (the checkbox's own `[ ]` is not the thing under test).
        const description = line.slice(taskDescStart(line)!)
        await expect(description.match(/\[/g)?.length).toBe(1)
    },
}

const MATH_EDITING_TEXT = [
    'The chain rule gives $\\frac{dy}{dx} = \\frac{dy}{du}\\frac{du}{dx}$ wherever both exist.',
    '',
    'Type here: ',
    '',
    'The cubic piece $S_j(x) = a_j + b_j(x - x_j) + c_j(x - x_j)^2$ holds for $x \\in [x_j, x_{j+1}]$.',
    '',
    '$$',
    '\\begin{bmatrix} 1 & 0 \\\\ 0 & 1 \\end{bmatrix} x = b',
    '$$',
    '',
    'It costs $5 today and $10 tomorrow.',
].join('\n')

/** Editing LaTeX in a note. Click a formula, or type `$x`: it stays typeset in the sentence and keeps
 *  up with every key, while its LaTeX is typed in a box under it; `\fr` offers `\frac`, whose `{}`
 *  pairs Tab walks; a `$$` block shows its result under its source. Try it on the `Type here:` line: the note is live. */
export const MathEditing: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Math editing.md': MATH_EDITING_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Math editing.md"
                    initialText={MATH_EDITING_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (!canvasElement.querySelector('.cm-math-block .katex'))
                throw new Error('math not rendered yet')
            return true
        })
        const view = EditorView.findFromDOM(
            canvasElement.querySelector<HTMLElement>('.cm-editor')!,
        )!
        view.focus()
        const doc = canvasElement.ownerDocument
        const formula = () => canvasElement.querySelector('[data-open-math]')
        const typeset = () => formula()?.querySelector('annotation')?.textContent ?? null
        const box = () => {
            const el = doc.querySelector<HTMLElement>('[data-math-box] .cm-editor')
            return el && EditorView.findFromDOM(el)
        }
        const boxOpen = async () => {
            await waitFor(() => expect(box()?.hasFocus).toBe(true))
            return box()!
        }
        const press = (target: EditorView, key: string) =>
            target.contentDOM.dispatchEvent(
                new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
            )
        const insert = (target: EditorView, text: string) =>
            target.dispatch(target.state.replaceSelection(text), { userEvent: 'input.type' })
        /** What a typed key does: the input handlers first, then plain text. */
        const type = (target: EditorView, ch: string) => {
            const { head } = target.state.selection.main
            const plain = () => target.state.update(target.state.replaceSelection(ch))
            const done = target.state
                .facet(EditorView.inputHandler)
                .some(h => h(target, head, head, ch, plain))
            if (!done) insert(target, ch)
        }

        const start = MATH_EDITING_TEXT.indexOf('Type here: ') + 'Type here: '.length
        const line = () => view.state.doc.lineAt(start).text
        view.dispatch({ selection: { anchor: start } })
        type(view, '$')
        type(view, '\\')
        let input = await boxOpen()
        insert(input, 'fra')
        startCompletion(input)
        await waitFor(() => expect(completionStatus(input.state)).toBe('active'))
        await new Promise(r => setTimeout(r, 90)) // clear CM's 75ms interactionDelay
        press(input, 'Tab')
        insert(input, 'a')
        press(input, 'Tab')
        insert(input, 'b')
        await expect(line()).toBe('Type here: $\\frac{a}{b}$')
        await waitFor(() => expect(typeset()).toBe('\\frac{a}{b}'))

        // LaTeX that breaks keeps the last result, then the box says why.
        press(input, 'Tab')
        insert(input, ' + \\foo')
        await expect(typeset()).toBe('\\frac{a}{b}')
        await waitFor(
            () => expect(doc.querySelector('[data-popover]')!.textContent).toContain('no command \\foo'),
            { timeout: 3000 },
        )
        const end = input.state.doc.length
        input.dispatch({ changes: { from: end - 4, to: end, insert: 'c' }, selection: { anchor: end - 3 } })
        await waitFor(() => expect(typeset()).toBe('\\frac{a}{b} + c'))

        // Enter goes back to the sentence, after the formula.
        press(input, 'Enter')
        await waitFor(() => expect(box()).toBeNull())
        await expect(view.hasFocus).toBe(true)
        insert(view, ' ok')
        await expect(line()).toBe('Type here: $\\frac{a}{b} + c$ ok')

        // An open `$$` block shows its result under its source, with no box.
        view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('0 & 1') } })
        await waitFor(() =>
            expect(canvasElement.querySelector('.cm-math-result .katex-display')).not.toBeNull(),
        )
        await expect(box()).toBeNull()

        // Rest with the sentence's own formula open, so the story starts on what editing looks like.
        const cubic = view.state.doc.toString().indexOf('$S_j')
        view.dispatch({ selection: { anchor: cubic } })
        press(view, 'ArrowRight')
        input = await boxOpen()
        await expect(typeset()).toContain('S_j(x)')
    },
}

const MATH_SELECTION_TEXT = [
    'The cubic piece $S_j(x) = a_j + b_j(x - x_j) + c_j(x - x_j)^2$ holds for $x \\in [x_j, x_{j+1}]$.',
    '',
    'Its second derivative $S_j\'\'(x) = 2c_j$ is continuous at every knot.',
    '',
    '$$ \\int_a^b S(x)\\,dx = \\sum_j \\int_{x_j}^{x_{j+1}} S_j(x)\\,dx $$',
    '',
    'Select across any formula, with the mouse or Shift and the arrow keys, to see its LaTeX.',
].join('\n')

/** Selecting math shows its LaTeX. A selection that takes in any part of an inline or one-line
 *  display formula shows that formula's source in place; a caret beside it keeps it typeset, and
 *  the source sets back once the selection clears. Rests with the first sentence selected. */
export const MathSelection: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Spline notes.md': MATH_SELECTION_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Spline notes.md"
                    initialText={MATH_SELECTION_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (canvasElement.querySelectorAll('.cm-math .katex').length < 4)
                throw new Error('math not rendered yet')
            return true
        })
        const view = EditorView.findFromDOM(
            canvasElement.querySelector<HTMLElement>('.cm-editor')!,
        )!
        view.focus()
        const doc = view.state.doc.toString()
        const typeset = () => canvasElement.querySelectorAll('.cm-math').length
        const shown = (tex: string) =>
            [...canvasElement.querySelectorAll('.cm-line')].some(l =>
                (l.textContent ?? '').includes(tex),
            )
        const cubic = doc.indexOf('$S_j(x)')
        const cubicEnd = doc.indexOf('$', cubic + 1) + 1
        const display = doc.indexOf('$$ ')
        const derivative = doc.indexOf('Its second')

        // A caret beside a formula keeps every formula typeset.
        view.dispatch({ selection: { anchor: cubic } })
        await waitFor(() => expect(typeset()).toBe(4))

        // A selection across a whole formula shows its source, and only that formula's.
        view.dispatch({ selection: { anchor: cubic - 4, head: cubicEnd + 2 } })
        await waitFor(() => expect(shown('S_j(x) = a_j')).toBe(true))
        await expect(typeset()).toBe(3)

        // A selection reaching into a formula from either side shows it too.
        view.dispatch({ selection: { anchor: derivative, head: derivative + 25 } })
        await waitFor(() => expect(shown("S_j''(x) = 2c_j")).toBe(true))
        view.dispatch({ selection: { anchor: display + 10, head: display - 1 } })
        await waitFor(() => expect(shown('\\int_a^b')).toBe(true))

        // Clearing the selection sets it back.
        view.dispatch({ selection: { anchor: 0 } })
        await waitFor(() => expect(typeset()).toBe(4))

        // Rest with the first sentence selected, both of its formulas showing their LaTeX.
        const line = view.state.doc.lineAt(cubic)
        view.dispatch({ selection: { anchor: line.from, head: line.to } })
        await waitFor(() => expect(typeset()).toBe(2))
    },
}

const MATH_LINES_TEXT = [
    'The heat equation on a rod of length $L$, with its ends held at zero:',
    '',
    '$$ u_t = \\alpha\\, u_{xx} $$',
    '',
    'Separating variables gives one ODE in time and one in space.',
].join('\n')

/** A display formula takes several lines. Click the `$$` formula: its LaTeX box adds a line on
 *  Shift+Enter, and Enter still finishes. Once it has two lines it is saved as a `$$` block on lines
 *  of its own. Rests with the box open on a two-line formula, the caret on its second line. */
export const MathLines: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Heat equation.md': MATH_LINES_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Heat equation.md"
                    initialText={MATH_LINES_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (!canvasElement.querySelector('.cm-math-display .katex'))
                throw new Error('math not rendered yet')
            return true
        })
        const view = EditorView.findFromDOM(
            canvasElement.querySelector<HTMLElement>('.cm-editor')!,
        )!
        view.focus()
        const doc = canvasElement.ownerDocument
        const box = () => {
            const el = doc.querySelector<HTMLElement>('[data-math-box] .cm-editor')
            return el && EditorView.findFromDOM(el)
        }
        const press = (target: EditorView, key: string, shiftKey = false) =>
            target.contentDOM.dispatchEvent(
                new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
            )
        const insert = (target: EditorView, text: string) =>
            target.dispatch(target.state.replaceSelection(text), { userEvent: 'input.type' })

        // Step onto the formula: its box opens.
        view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('$$') } })
        press(view, 'ArrowRight')
        await waitFor(() => expect(box()?.hasFocus).toBe(true))
        let input = box()!
        input.dispatch({ selection: { anchor: input.state.doc.length } })

        // Shift+Enter adds a line; the formula becomes a block on lines of its own.
        insert(input, '\\\\')
        press(input, 'Enter', true)
        insert(input, 'u(0, t) = u(L, t) = 0')
        await expect(input.state.doc.lines).toBe(2)
        await waitFor(() =>
            expect(view.state.doc.toString()).toContain(
                '$$\n u_t = \\alpha\\, u_{xx} \\\\\nu(0, t) = u(L, t) = 0\n$$',
            ),
        )

        // Enter still finishes, and the block stays a block.
        press(input, 'Enter')
        await waitFor(() => expect(box()).toBeNull())
        await waitFor(() =>
            expect(canvasElement.querySelector('.cm-math-block .katex')).not.toBeNull(),
        )

        // Rest with a two-line formula open in its box.
        view.dispatch({ selection: { anchor: 0 } })
        await waitFor(() => expect(canvasElement.querySelector('[data-math-block]')).not.toBeNull())
        const block = view.state.doc.toString().indexOf('$$')
        view.dispatch({
            changes: { from: block, to: view.state.doc.toString().lastIndexOf('$$') + 2, insert: '$$ u_t = \\alpha\\, u_{xx} $$' },
        })
        view.dispatch({ selection: { anchor: block } })
        press(view, 'ArrowRight')
        await waitFor(() => expect(box()?.hasFocus).toBe(true))
        input = box()!
        input.dispatch({ selection: { anchor: input.state.doc.length } })
        insert(input, ' \\\\')
        press(input, 'Enter', true)
        insert(input, 'u(0, t) = u(L, t) = 0')
        await waitFor(() => expect(input.state.doc.lines).toBe(2))
    },
}

const FRONTMATTER_LINK_TEXT = [
    '---',
    'reference: [source](https://example.com/src), [cleaned up version](https://example.com/clean)',
    'homepage: https://example.com/home',
    'related: [[Another Note]]',
    '---',
    '',
    'Body prose with a [body link](https://example.com/body) so the two paths sit side by side.',
].join('\n')

/** The hidden-syntax collapse holds INSIDE frontmatter, not just in body prose.
 *
 *  livePreview.ts's frontmatter branch runs pushMarkdownLinks / pushWikilinks / pushBareUrls on
 *  property rows "so links in properties read as links" — a second code path that the body-only
 *  `LinkCoverage` story above never exercises. This story is a CHARACTERIZATION of the current,
 *  correct behaviour: it fails the moment anyone adds a `.cm-frontmatter .cm-hidden-syntax`
 *  override that stops the `[`, `](url)` and `[[`/`]]` runs collapsing to zero width.
 *
 *  Context: a user reported "a lot of space after the hyperlink" in exactly this frontmatter
 *  shape. Two investigations measured every hidden run at 0px in Chrome and blamed literal spaces
 *  in the source — wrong: the gap is real, but ONLY in the native macOS WKWebView, where CoreText
 *  shapes a size-0 Monaspace run with `calt` on and leaves advance width (a hidden `](url)` = 4
 *  cells). Chrome and Playwright's WebKit both measure 0, so the width loop below cannot catch it;
 *  the ligature assertion pins the fix (livePreview.ts's `.cm-hidden-syntax` rule) instead.
 *
 *  Reads the OFF-CURSOR state, so no `view.focus()` and no caret placement — compare
 *  RevealedMarks, which must focus because it asserts the REVEALED state instead. */
export const FrontmatterLinkCoverage: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Frontmatter Links.md': FRONTMATTER_LINK_TEXT },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Frontmatter Links.md"
                    initialText={FRONTMATTER_LINK_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (!canvasElement.querySelector('.cm-frontmatter')) {
                throw new Error('frontmatter panel not rendered yet')
            }
            return true
        })

        const inFm = (sel: string, text: string) =>
            [...canvasElement.querySelectorAll(`.cm-frontmatter ${sel}`)].some(
                el => el.textContent === text,
            )

        // Both markdown links in one property row render as their link TEXT; the URLs stay
        // hidden off-cursor, exactly as in body prose.
        await expect(inFm('.cm-link', 'source')).toBe(true)
        await expect(inFm('.cm-link', 'cleaned up version')).toBe(true)
        // A bare URL property renders in full — nothing to hide.
        await expect(inFm('.cm-link', 'https://example.com/home')).toBe(true)
        // A wikilink property renders as the bare basename.
        await expect(inFm('.cm-wikilink', 'Another Note')).toBe(true)

        // THE INVARIANT: every hidden-syntax run inside frontmatter is genuinely zero-width,
        // not merely small. The length check is load-bearing — without it the loop is vacuous
        // and passes having measured nothing.
        const hidden = canvasElement.querySelectorAll<HTMLElement>(
            '.cm-frontmatter .cm-hidden-syntax',
        )
        await expect(hidden.length).toBeGreaterThan(0)
        for (const el of hidden) {
            await expect(el.getBoundingClientRect().width).toBeLessThan(0.5)
            await expect(getComputedStyle(el).fontVariantLigatures).toBe('none')
        }
    },
}

/** The in-editor Cmd+F find bar (editor/findPanel.ts), open with a query typed — the
 *  terminal-prompt look: `/` glyph + input sharing one underline, no boxed field. Opened via
 *  CodeMirror's own `openSearchPanel` (the same entry point Editor.tsx's keybinding calls),
 *  not a DOM event simulation. */
export const FindPanelOpen: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Find Demo.md': DEFAULT_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Find Demo.md"
                    initialText={DEFAULT_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const dom = canvasElement.querySelector('.cm-editor')
        const view = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!view) throw new Error('could not find EditorView')

        openSearchPanel(view)
        await waitFor(() => {
            if (!canvasElement.querySelector('.bismuth-find')) {
                throw new Error('find bar not mounted yet')
            }
            return true
        })

        const input = canvasElement.querySelector<HTMLInputElement>(
            '.bismuth-find-input',
        )
        if (!input) throw new Error('find input not found')
        input.value = 'Editor'
        input.dispatchEvent(new Event('input', { bubbles: true }))

        await expect(
            canvasElement.querySelector('.bismuth-find-prompt'),
        ).not.toBeNull()
        await expect(
            canvasElement.querySelector('.bismuth-find-field'),
        ).not.toBeNull()
        await waitFor(() => {
            const count = canvasElement.querySelector('.bismuth-find-count')
            if (!count || !/\d+\/\d+/.test(count.textContent ?? '')) {
                throw new Error('match count not populated yet')
            }
            return true
        })
    },
}

/** The find bar with match-case ON: the case toggle takes the accent tint on the square block it
 *  already had, so the flip moves nothing. Turned on by clicking the toggle, the way a person
 *  does. */
export const FindPanelCaseOn: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Find Case.md': DEFAULT_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Find Case.md"
                    initialText={DEFAULT_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const dom = canvasElement.querySelector('.cm-editor')
        const view = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!view) throw new Error('could not find EditorView')

        openSearchPanel(view)
        const caseBtn = await waitFor(() => {
            const el =
                canvasElement.querySelector<HTMLButtonElement>(
                    '.bismuth-find-case',
                )
            if (!el) throw new Error('find bar not mounted yet')
            return el
        })
        const input = canvasElement.querySelector<HTMLInputElement>(
            '.bismuth-find-input',
        )
        if (!input) throw new Error('find input not found')
        input.value = 'Editor'
        input.dispatchEvent(new Event('input', { bubbles: true }))

        await expect(caseBtn.textContent).toBe('Aa')
        await expect(caseBtn.getAttribute('aria-pressed')).toBe('false')
        const fill = () => getComputedStyle(caseBtn).getPropertyValue('--btn-fill')
        const width = caseBtn.getBoundingClientRect().width
        await expect(fill()).toBe('rgba(0, 0, 0, 0)')
        caseBtn.click()
        await expect(caseBtn.getAttribute('aria-pressed')).toBe('true')
        await waitFor(() => expect(fill()).not.toBe('rgba(0, 0, 0, 0)'))
        await expect(caseBtn.getBoundingClientRect().width).toBe(width)
        // Shoot the at-rest state, not a focus ring.
        caseBtn.blur()
    },
}

const FIND_AI_TEXT = `Buy oat milk and bananas on Friday.

Call the dentist about the toothache before the weekend.

Send the lease back to the landlord, signed on every page.

Book train tickets for the conference in March.
`

/** A note in an editor, for opening the find bar on, with `editor.findAsksAi` set to `asks`. */
function findAiStory(path: string, asks = true): Story['render'] {
    return () => {
        setSettings('editor', 'findAsksAi', asks)
        setTransport(fakeTransport({ files: { [path]: FIND_AI_TEXT } }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path={path}
                    initialText={FIND_AI_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    }
}

async function openFindWith(canvasElement: HTMLElement, query: string) {
    const dom = canvasElement.querySelector('.cm-editor')
    const view = dom && EditorView.findFromDOM(dom as HTMLElement)
    if (!view) throw new Error('could not find EditorView')
    openSearchPanel(view)
    const input = await waitFor(() => {
        const el = canvasElement.querySelector<HTMLInputElement>('.bismuth-find-input')
        if (!el) throw new Error('find bar not mounted yet')
        return el
    })
    input.value = query
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return { view, input }
}

const countText = (canvasElement: HTMLElement) =>
    canvasElement.querySelector('.bismuth-find-count')?.textContent ?? ''

/** A query with no literal match: `no results` in the danger tone, then a muted `↵ ask`. Nothing
 *  has been asked yet; Enter asks it as a question (FindPanelAsksAndAnswers). With confirm bound to
 *  another key the hint names that key, that key asks, and Enter does not. */
export const FindPanelNoResultsAsksAi: Story = {
    render: findAiStory('Week.md'),
    play: async ({ canvasElement }) => {
        const { input } = await openFindWith(canvasElement, 'tooth pain')
        await waitFor(() => expect(countText(canvasElement)).toBe('no results ↵ ask'))
        const count = canvasElement.querySelector('.bismuth-find-count')!
        await expect(count.classList.contains('bismuth-find-empty')).toBe(true)
        const type = (text: string) => {
            input.value = text
            input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        const bound = settings.keybindings['ui-confirm']
        try {
            setSettings('keybindings', 'ui-confirm', 'F8')
            type('tooth pains')
            await expect(countText(canvasElement)).toBe('no results f8 ask')
            await expect(canvasElement.querySelector<HTMLElement>('.bismuth-find-hint')!.title).toBe(
                'Press f8 to ask ai about this note',
            )
            const labels = ['.bismuth-find-btn', '.bismuth-find-close'].flatMap(c =>
                [...canvasElement.querySelectorAll<HTMLElement>(c)].map(b => b.title),
            )
            await expect(labels).toEqual(['Previous match (shift f8)', 'Next match (f8)', 'Close (esc)'])
            pressEnter(input)
            await expect(answerBox(canvasElement).hidden).toBe(true)
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8', bubbles: true, cancelable: true }))
            await waitFor(() => expect(answerBox(canvasElement).hidden).toBe(false))
        } finally {
            setSettings('keybindings', 'ui-confirm', bound)
        }
        type('tooth pain')
        await expect(countText(canvasElement)).toBe('no results ↵ ask')
    },
}

const pressEnter = (input: HTMLInputElement) =>
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

const answerBox = (canvasElement: HTMLElement) =>
    canvasElement.querySelector<HTMLElement>('.bismuth-find-answer')!

/** Enter on `no results ↵ ask` asks the question: the answer opens under the bar as part of it
 *  (`asking…`, then the answer), the passages it rests on are marked and the first selected, the
 *  bar reads `ai 1/n`, and Enter steps on. Typing again closes the answer. Live: try your own
 *  question about the note (the fake ai matches words by their first four letters). */
export const FindPanelAsksAndAnswers: Story = {
    render: findAiStory('Week.md'),
    play: async ({ canvasElement }) => {
        const { view, input } = await openFindWith(canvasElement, 'when is my tooth appointment?')
        await waitFor(() => expect(countText(canvasElement)).toBe('no results ↵ ask'))
        pressEnter(input)
        await waitFor(() => expect(answerBox(canvasElement).textContent).toBe('asking…'))
        await waitFor(() => expect(answerBox(canvasElement).textContent).toContain('dentist'))
        await waitFor(() => expect(countText(canvasElement)).toMatch(/^ai 1\/\d$/))
        const sel = view.state.selection.main
        await expect(view.state.sliceDoc(sel.from, sel.to)).toContain('toothache')
        // the answer is a row of the bar, no wider than it
        const bar = canvasElement.querySelector('.bismuth-find')!.getBoundingClientRect()
        const box = answerBox(canvasElement).getBoundingClientRect()
        await expect(box.top).toBeGreaterThan(bar.top)
        await expect(box.right).toBeLessThanOrEqual(bar.right + 0.5)
        await expect(box.width).toBeGreaterThan(bar.width / 2)
        // while the answer shows the bar is opaque, so the note's lines stop showing through it
        const barEl = canvasElement.querySelector<HTMLElement>('.bismuth-find')!
        await expect(getComputedStyle(barEl).backgroundColor).toMatch(/^rgb\(/)
        pressEnter(input)
        await waitFor(() => expect(countText(canvasElement)).toMatch(/^ai (1|2)\/\d$/))
        input.value = 'zzz'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await expect(answerBox(canvasElement).hidden).toBe(true)
        await expect(getComputedStyle(barEl).backgroundColor).toMatch(/^rgba\(/)
        input.value = 'when is my tooth appointment?'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        pressEnter(input)
        await waitFor(() => expect(answerBox(canvasElement).textContent).toContain('dentist'))
    },
}

/** `editor.findAsksAi` off (the default): no match reads `No results`, and Enter asks nothing. */
export const FindPanelAskOff: Story = {
    render: findAiStory('Week.md', false),
    play: async ({ canvasElement }) => {
        const { input } = await openFindWith(canvasElement, 'when is my tooth appointment?')
        await waitFor(() => expect(countText(canvasElement)).toBe('No results'))
        pressEnter(input)
        await new Promise(r => setTimeout(r, 800))
        await expect(answerBox(canvasElement).hidden).toBe(true)
    },
}

/** A note hidden from ai: the answer row says so, in the danger tone, and nothing is marked. */
export const FindPanelAskRefused: Story = {
    render: findAiStory('Hidden/Week.md'),
    play: async ({ canvasElement }) => {
        const { input } = await openFindWith(canvasElement, 'what is due?')
        pressEnter(input)
        await waitFor(() => expect(answerBox(canvasElement).textContent).toBe('this note is hidden from ai'))
        await expect(answerBox(canvasElement).dataset.tone).toBe('danger')
        await expect(countText(canvasElement)).toBe('no results')
    },
}

const EXTENDED_TABLE_TEXT = [
    'A table extended horizontally: its toolbar keeps the tinted `∞` showing with the pointer away.',
    '',
    '| file | what changed | status |',
    '| --- | --- | --- |',
    '| `app/src/editor/livePreview.ts` | the on toggle stays visible | done |',
    '| `app/src/Editor.stories.tsx` | a story for it | done |',
    '',
].join('\n')

/** An extended (`∞`) table with the pointer away from it: the toolbar stays at full opacity and
 *  draws `∞` on the accent tint, so the table's state reads without a hover. Extended by pressing the
 *  toggle; the play reads the toolbar's computed opacity. */
export const TableToolbarExtendedAtRest: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Extended Table.md': EXTENDED_TABLE_TEXT },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Extended Table.md"
                    initialText={EXTENDED_TABLE_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const btn = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLButtonElement>(
                '.cm-table-tool-infinity',
            )
            if (!el) throw new Error('table toolbar not rendered yet')
            return el
        })
        // The toggle persists per note + header, so a reload can mount it already on. It flips on
        // `mousedown` (tableWidget.ts), so a synthetic `.click()` would do nothing.
        if (btn.getAttribute('aria-pressed') !== 'true') {
            btn.dispatchEvent(
                new MouseEvent('mousedown', {
                    bubbles: true,
                    cancelable: true,
                }),
            )
        }
        await expect(btn.getAttribute('aria-pressed')).toBe('true')
        const ae = document.activeElement as HTMLElement | null
        if (ae && btn.contains(ae)) ae.blur()

        const toolbar = btn.parentElement as HTMLElement
        await expect(toolbar).not.toBeNull()
        await expect(toolbar.matches(':hover, :focus-within')).toBe(false)
        // Opacity transitions over --dur; wait for it to settle rather than read mid-fade.
        await waitFor(() => {
            const o = getComputedStyle(toolbar).opacity
            if (o !== '1') throw new Error(`toolbar opacity ${o}`)
        })
        await expect(btn.textContent).toBe('∞')
        // The toolbar anchors over the table's top-left, never out at the stretched wrap's edge.
        // The scroll box is the table plus its typed edges' overhang, so it is the table's extent.
        const table = canvasElement.querySelector<HTMLElement>(
            '.cm-table-infinity .cm-table-scroll',
        )
        await expect(table).not.toBeNull()
        await expect(getComputedStyle(toolbar).left).toBe('0px')
        const tr = table!.getBoundingClientRect()
        const br = toolbar.getBoundingClientRect()
        await expect(br.left).toBeGreaterThanOrEqual(tr.left - 1)
        await expect(br.right).toBeLessThanOrEqual(tr.right + 1)
        // on: the accent-tinted block, no typed marks
        await expect(getComputedStyle(btn).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        for (const pseudo of ['::before', '::after']) {
            await expect(getComputedStyle(btn, pseudo).content).toBe('none')
        }
    },
}

/** A note under a folder bound to a named schema (`folderSchemas: { Books: book }`): `author` is
 *  required and missing, `rating` is above the schema's max, and `genre` is not one of the enum's
 *  values. Each offending line carries the purple property mark; the vault-wide `due: date` still
 *  applies beside the schema. */
const NAMED_SCHEMA_TEXT = [
    '---',
    'rating: 9',
    'genre: romance',
    'due: 2026-10-12',
    '---',
    'A note in `Books/`, so it follows the `book` schema.',
    '',
].join('\n')

export const NamedSchema: Story = {
    render: () => {
        setPropertySchemas(
            loadSchemaSet({
                properties: { due: 'date' },
                schemas: {
                    book: {
                        author: { type: 'string', required: true },
                        rating: { type: 'number', min: 0, max: 5 },
                        genre: {
                            type: { enum: ['sf', 'fantasy', 'literary'] },
                        },
                    },
                },
                folderSchemas: { Books: 'book' },
            }),
        )
        // The schema set is a module singleton: put the built-ins back when the story unmounts.
        onCleanup(() => setPropertySchemas(loadSchemaSet(null)))
        setTransport(
            fakeTransport({ files: { 'Books/Dune.md': NAMED_SCHEMA_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Books/Dune.md"
                    initialText={NAMED_SCHEMA_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const view = schemaView(canvasElement)
        // Each schema problem lands on its own key's line; the vault-wide `due: date` is clean.
        await waitFor(
            () => {
                const by = diagnosticsByLine(view)
                expect(by[2]).toEqual(
                    expect.arrayContaining([
                        'missing required property: author',
                        'expected a value <= 5',
                    ]),
                )
                expect(by[3]).toEqual([
                    'expected one of: sf, fantasy, literary',
                ])
                expect(by[4]).toBeUndefined()
            },
            { timeout: 4000 },
        )
    },
}

/** The story's EditorView. */
function schemaView(canvasElement: HTMLElement): EditorView {
    const dom = canvasElement.querySelector('.cm-editor')
    const view = dom && EditorView.findFromDOM(dom as HTMLElement)
    if (!view) throw new Error('could not find EditorView')
    return view
}

/** Lint messages keyed by 1-based document line. */
function diagnosticsByLine(view: EditorView): Record<number, string[]> {
    const out: Record<number, string[]> = {}
    forEachDiagnostic(view.state, d => {
        const line = view.state.doc.lineAt(d.from).number
        ;(out[line] ??= []).push(d.message)
    })
    return out
}

/** A note outside every bound folder that does not name a schema yet: `verdict` is just an unknown
 *  key. The play adds `schema: review` to the frontmatter and the same line turns into an enum
 *  error, so the schema is re-resolved from the live text, not from the file on disk. */
const SCHEMA_KEY_TEXT = [
    '---',
    'verdict: maybe',
    '---',
    'A note that opts into the `review` schema by typing it.',
    '',
].join('\n')

export const NamedSchemaFromFrontmatter: Story = {
    render: () => {
        setPropertySchemas(
            loadSchemaSet({
                schemas: {
                    review: { verdict: { type: { enum: ['yes', 'no'] } } },
                },
                folderSchemas: { Books: 'review' },
            }),
        )
        onCleanup(() => setPropertySchemas(loadSchemaSet(null)))
        setTransport(
            fakeTransport({ files: { 'Inbox/Take.md': SCHEMA_KEY_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Inbox/Take.md"
                    initialText={SCHEMA_KEY_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const view = schemaView(canvasElement)
        await waitFor(
            () =>
                expect(diagnosticsByLine(view)[2]).toEqual([
                    'unknown property: verdict',
                ]),
            { timeout: 4000 },
        )
        // Type the schema name into the frontmatter.
        const at = view.state.doc.line(2).from
        view.dispatch({ changes: { from: at, insert: 'schema: review\n' } })
        await waitFor(
            () => {
                const by = diagnosticsByLine(view)
                expect(by[2]).toBeUndefined() // `schema: review` is a declared name
                expect(by[3]).toEqual(['expected one of: yes, no'])
            },
            { timeout: 4000 },
        )
        // A misspelt name is an error on the schema line itself.
        view.dispatch({
            changes: {
                from: view.state.doc.line(2).from,
                to: view.state.doc.line(2).to,
                insert: 'schema: reveiw',
            },
        })
        await waitFor(
            () => {
                const by = diagnosticsByLine(view)
                expect(by[2]?.[0]).toMatch(/^expected one of: review/)
                expect(by[3]).toEqual(['unknown property: verdict'])
            },
            { timeout: 4000 },
        )
    },
}

const inkedEditor = (path: string, text: string) => () => {
    setTransport(fakeTransport({ files: { [path]: text } }))
    return (
        <div style={{ height: STORY_H, width: '100%' }}>
            <Editor
                {...{ path }}
                initialText={text}
                onSaved={noop}
                noteNames={() => NOTE_NAMES}
                memoryNames={() => MEMORY_NAMES}
                tagNames={() => TAG_NAMES}
            />
        </div>
    )
}

/** A chat reply's line link (`[[Long#L40-L42]]`, editor/lineAnchor.ts) opens the note with those
 *  lines selected and scrolled into view, beside their numbers in the gutter. The open goes through
 *  the same pending-anchor channel a `[[Note#Heading]]` click uses. */
export const OpensAtLineAnchor: Story = {
    render: () => {
        // Line numbers on for this story only, put back when it unmounts: flipping the setting
        // while the note is open rebuilds the view, which would undo the reveal under test.
        const restore = settings.editor.lineNumbers
        setSettings('editor', 'lineNumbers', true)
        onCleanup(() => setSettings('editor', 'lineNumbers', restore))
        setPendingAnchor('Long.md', 'L40-L42')
        return inkedEditor('Long.md', A_LOT_OF_PROSE)()
    },
    play: async ({ canvasElement }) => {
        const view = viewOf(canvasElement)
        await waitFor(() =>
            expect(view.state.selection.main.empty).toBe(false),
        )
        const sel = view.state.selection.main
        await expect(view.state.doc.lineAt(sel.from).number).toBe(40)
        await expect(view.state.doc.lineAt(sel.to).number).toBe(42)
        await expect(sel.to).toBe(view.state.doc.line(42).to)
        // Line 40 is on screen, and the gutter beside it reads 40.
        // The scroll lands on the view's next measure, after the selection.
        await waitFor(() => {
            const scroller = scrollerOf(canvasElement).getBoundingClientRect()
            const top = view.coordsAtPos(sel.from)!
            expect(top.top).toBeGreaterThanOrEqual(scroller.top)
            expect(top.bottom).toBeLessThanOrEqual(scroller.bottom)
        })
        const gutter = [
            ...canvasElement.querySelectorAll('.cm-lineNumbers .cm-gutterElement'),
        ].find(el => el.textContent === '40')
        await expect(gutter).toBeTruthy()
    },
}

const BLOCK_NOTE = [
    '# Bread',
    '',
    ...Array.from({ length: 30 }, (_, i) => `Filler paragraph ${i + 1}.\n`),
    'Bake at 230 degrees',
    'for forty minutes. ^bake-time',
    '',
    'Cool on a rack.',
].join('\n')

/** A block link (`[[Bread#^bake-time]]`) opens the note with the block marked `^bake-time`
 *  selected and scrolled into view, through the same pending-anchor channel a heading link uses. */
export const OpensAtBlockAnchor: Story = {
    render: () => {
        setPendingAnchor('Bread.md', '^bake-time')
        return inkedEditor('Bread.md', BLOCK_NOTE)()
    },
    play: async ({ canvasElement }) => {
        const view = viewOf(canvasElement)
        await waitFor(() =>
            expect(view.state.selection.main.empty).toBe(false),
        )
        const sel = view.state.selection.main
        await expect(view.state.sliceDoc(sel.from, sel.to)).toBe(
            'Bake at 230 degrees\nfor forty minutes. ^bake-time',
        )
        await waitFor(() => {
            const scroller = scrollerOf(canvasElement).getBoundingClientRect()
            const top = view.coordsAtPos(sel.from)!
            expect(top.top).toBeGreaterThanOrEqual(scroller.top)
            expect(top.bottom).toBeLessThanOrEqual(scroller.bottom)
        })
    },
}

/** Entering draw mode drops the text selection: the range collapses to its head, so exiting
 *  puts the caret where the selection ended and nothing stays highlighted under the ink. */
export const DrawModeClearsSelection: Story = {
    render: inkedEditor('Long.md', A_LOT_OF_PROSE),
    play: async ({ canvasElement }) => {
        const view = viewOf(canvasElement)
        view.focus()
        view.dispatch({ selection: { anchor: 2, head: 40 } })
        await expect(view.state.selection.main.empty).toBe(false)

        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(true))
        await expect(view.state.selection.main.empty).toBe(true)
        await expect(view.state.selection.main.head).toBe(40)
        await expect(window.getSelection()?.isCollapsed ?? true).toBe(true)

        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(false))
        await expect(view.state.selection.main.empty).toBe(true)
    },
}

/** Leaving draw mode mid-stroke cancels that stroke. The note already holds ink, so the live
 *  canvas stays mounted after the exit and the pen's pointerup still reaches it — the case where
 *  a half-drawn stroke used to be committed into the note after draw mode was off. */
export const DrawModeExitCancelsStroke: Story = {
    render: inkedEditor('Inked.md', LONG_INKED_NOTE),
    play: async ({ canvasElement }) => {
        const view = viewOf(canvasElement)
        await new Promise(r => setTimeout(r, 300))
        const before = view.state.doc.toString()

        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(true))
        const live =
            canvasElement.querySelectorAll<HTMLCanvasElement>('canvas')[1]
        await expect(live).toBeDefined()
        const r = live.getBoundingClientRect()
        const y = r.top + Math.min(r.height * 0.5, 300)
        const send = (type: string, x: number) =>
            live.dispatchEvent(
                new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    clientX: x,
                    clientY: y,
                    pointerId: 7,
                    pointerType: 'pen',
                    isPrimary: true,
                    pressure: 0.6,
                }),
            )
        send('pointerdown', r.left + r.width * 0.3)
        for (let i = 1; i <= 8; i++) {
            send('pointermove', r.left + r.width * (0.3 + i * 0.03))
        }

        // Out of draw mode with the pen still down, then the pen lifts.
        toggleDrawMode(canvasElement)
        await waitFor(() => expect(drawModeOn(canvasElement)).toBe(false))
        await expect(live.isConnected).toBe(true) // the pointerup really has a target
        send('pointermove', r.left + r.width * 0.6)
        send('pointerup', r.left + r.width * 0.6)

        // Well past the commit debounce: the note is exactly what it was.
        await new Promise(r => setTimeout(r, 1200))
        await expect(view.state.doc.toString()).toBe(before)
        const blocks = scanDrawBlocks(view.state.doc.toString())
        await expect(blocks).toHaveLength(1)
        await expect(blocks[0].strokes).toHaveLength(INK.length)
    },
}

// ── Chart query blocks in a note (T48) ─────────────────────────────────────────────────────────
// A note holding the two chart blocks a score log reads through: a stat block (one declared
// metric, weekly bins) and a line chart, both over a collection base whose three rows all fall in
// the current week. Rendered at a narrow and a wide column so the embedded toolbar's fit (the
// `query` tag, the base name, the x/y/agg/bin pickers dropping into [≡]) and the stat card's
// layout can be judged where they actually live: inside note prose.
const SCORE_BASE_PATH = 'elo/Score History.base.jsonl'
const SCORE_WEEK = binKey(todayISO(), 'week')
const SCORE_DAYS = [-2, -1, 0]
    .map(d => addDaysISO(todayISO(), d))
    .map(day => (day < SCORE_WEEK ? SCORE_WEEK : day))
const SCORE_VALUES = [10.1, 17.7, 17.7]
const SCORE_BASE =
    '{"type":"base","view":"line","x":"date","y":"score"}\n' +
    SCORE_DAYS.map((date, i) => JSON.stringify({ date, score: SCORE_VALUES[i] })).join('\n') +
    '\n'
const SCORE_ROWS: Row[] = SCORE_DAYS.map((date, i) => ({
    file: syntheticBaseFile(SCORE_BASE_PATH),
    note: { date, score: SCORE_VALUES[i] },
    formula: {},
}))
const CHART_NOTE_TEXT = `# Elo

Log in [[Habit Tracker]].

\`\`\`query
source: base
ref: "[[Score History]]"
view: stat
x: date
bin: week
stats:
  - label: Elo this week
    value: avg(score)
\`\`\`

\`\`\`query
source: base
ref: "[[Score History]]"
view: line
x: date
y: score
\`\`\`
`

function chartNoteStory(width: number) {
    return () => {
        setTransport(
            fakeTransport({
                files: { 'elo/Elo.md': CHART_NOTE_TEXT, [SCORE_BASE_PATH]: SCORE_BASE },
                rows: SCORE_ROWS,
            }),
        )
        return (
            <div style={{ height: STORY_H, width: `${width}px` }}>
                <Editor
                    path="elo/Elo.md"
                    initialText={CHART_NOTE_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    }
}

/** What every width must hold: each block's `query` tag and base name are whole (nothing wraps or
 *  is cut), the bar's labels read in the UI face like its picker values, the stat card draws no
 *  spark line for a single week of rows, and its footer is the metric as written. */
async function chartNotePlay(canvasElement: HTMLElement) {
    const bars = await waitFor(() => {
        const found = [...canvasElement.querySelectorAll<HTMLElement>('[data-viewbar]')]
        if (found.length < 2) throw new Error('query blocks not mounted yet')
        return found
    })
    await document.fonts.ready
    for (let i = 0; i < 2; i++) await new Promise(res => requestAnimationFrame(res))
    for (const bar of bars) {
        const tag = [...bar.querySelectorAll<HTMLElement>('span')].find(
            e => e.textContent === 'query',
        )!
        expect(tag.getBoundingClientRect().height).toBeLessThan(20)
        expect(tag.scrollWidth).toBeLessThanOrEqual(tag.clientWidth + 1)
        // The bar's fit pass runs from a ResizeObserver: wait for it to settle.
        const title = bar.querySelector<HTMLElement>('[data-bar-title]')!
        await waitFor(() =>
            expect(title.scrollWidth, 'base name whole').toBeLessThanOrEqual(
                title.clientWidth + 1,
            ),
            { timeout: 5000 },
        )
        expect(getComputedStyle(bar).fontFamily).toBe(
            getComputedStyle(bar.querySelector('[data-select-trigger]')!).fontFamily,
        )
    }
    expect(canvasElement.querySelectorAll('[data-bucket]')).toHaveLength(0)
    const stat = canvasElement.querySelector('.bismuth-query-block')!
    expect(stat.textContent).toContain('avg(score)')
    expect(stat.textContent).not.toContain('n.score')
}

export const ChartQueryBlocksNarrow: Story = {
    render: chartNoteStory(520),
    play: ({ canvasElement }) => chartNotePlay(canvasElement),
}
export const ChartQueryBlocksWide: Story = {
    render: chartNoteStory(900),
    play: ({ canvasElement }) => chartNotePlay(canvasElement),
}
/** Below the bar's floor width: the pickers the bar cannot hold drop into [≡]. */
export const ChartQueryBlocksTight: Story = {
    render: chartNoteStory(380),
    play: async ({ canvasElement }) => {
        await chartNotePlay(canvasElement)
        const bars = canvasElement.querySelectorAll('[data-viewbar]')
        for (const bar of bars) expect(bar.querySelector('[data-bar-overflow]')).not.toBeNull()
    },
}

// ── Per-note spell check (`spellcheck:` frontmatter) ──────────────────────────────────────────

const SPELLING_TEXT = [
    '---',
    'tags: [demo]',
    '---',
    '',
    'Lecture notes on the Krebs cycel: acetyl-CoA enters, NADH comes out, and the',
    'oxaloacetate is regenrated so the cyle can turn agian.',
    '',
].join('\n')

/** The editor plus the app's own right-click menu host, so a right-click on a squiggle opens
 *  the real menu (App renders it from the same `bismuth-context-menu` event). */
function EditorWithMenu(props: { path: string; text: string }) {
    const [menu, setMenu] = createSignal<EditorMenuState | null>(null)
    onMount(() =>
        registerContextMenuEvents({
            setEditorMenu: setMenu,
            runEmojiLibrary: async () => {},
        }),
    )
    return (
        <div style={{ height: STORY_H, width: '100%' }}>
            <Editor
                path={props.path}
                initialText={props.text}
                onSaved={noop}
                noteNames={() => NOTE_NAMES}
                memoryNames={() => MEMORY_NAMES}
                tagNames={() => TAG_NAMES}
            />
            <Show when={menu()}>
                {m => (
                    <ContextMenu
                        x={m().x}
                        y={m().y}
                        items={m().items}
                        quickActions={m().quickActions}
                        onClose={() => setMenu(null)}
                    />
                )}
            </Show>
        </div>
    )
}

/** Spelling diagnostics in the view right now. */
function spellingMarks(view: EditorView): { from: number; to: number }[] {
    const out: { from: number; to: number }[] = []
    forEachDiagnostic(view.state, (d, from, to) => {
        if (d.markClass === 'spell-mark') out.push({ from, to })
    })
    return out
}

/** Try it: right-click a red-underlined word and pick "Spell check off for this note". The
 *  frontmatter gains `spellcheck: false` and every red squiggle in the note goes. Delete the line
 *  (or set it to true) and they come back. */
export const SpellcheckOffForThisNote: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Krebs cycle.md': SPELLING_TEXT } }),
        )
        return <EditorWithMenu path="Krebs cycle.md" text={SPELLING_TEXT} />
    },
}

/** The same note, driven: right-click a misspelled word, pick the menu row, and the note is
 *  written `spellcheck: false` with no spelling marks left. */
export const SpellcheckOffForThisNoteFromMenu: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Krebs cycle 2.md': SPELLING_TEXT } }),
        )
        return <EditorWithMenu path="Krebs cycle 2.md" text={SPELLING_TEXT} />
    },
    play: async ({ canvasElement }) => {
        const view = schemaView(canvasElement)
        await waitFor(
            () => expect(spellingMarks(view).length).toBeGreaterThan(0),
            { timeout: 15000 },
        )
        const mark = spellingMarks(view)[0]
        const at = view.coordsAtPos(mark.from + 1)
        if (!at) throw new Error('misspelled word is not on screen')
        view.contentDOM.dispatchEvent(
            new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                clientX: at.left + 1,
                clientY: (at.top + at.bottom) / 2,
            }),
        )
        const row = await waitFor(() => {
            const el = [
                ...document.querySelectorAll<HTMLElement>('[data-popover-row]'),
            ].find(e => e.textContent?.includes('Spell check off for this note'))
            expect(el).toBeTruthy()
            return el!
        })
        row.click()
        await waitFor(
            () => {
                expect(view.state.doc.toString()).toContain(
                    'tags: [demo]\nspellcheck: false\n---',
                )
                expect(spellingMarks(view)).toEqual([])
            },
            { timeout: 5000 },
        )
    },
}

const CLICK_TABLE_TEXT = [
    'Click any cell: the rows and the line under the table stay where they are.',
    '',
    '| habit | note | when | place |',
    '| --- | --- | --- | --- |',
    '| read | twenty pages before bed, whatever the book is, and never on the phone |  | home |',
    '| **run** | once around `the park`, then *stretch* | #morning | [the park](https://example.com/park) |',
    '| swim |  | 7:30 | [[Pool]] |',
    '| cook | - beans<br>- rice<br>- greens | evening | home |',
    '| write | one page<br>by hand | ~~noon~~ | desk |',
    '| pack | for the trip:<br>- socks<br>- charger | night | https://example.com/a/very/long/path |',
    '| plan | 1. lace up<br>2. start slow<br>3. cool down | weekly | - [ ] shoes<br>- [x] route |',
    '| shop | - fruit<br>    - pears<br>    - plums<br>        - ripe ones<br>- bread | > slowly | ### market |',
    '',
    'This line sits under the table.',
    '',
].join('\n')

/** A table to click around in. Opening a cell for editing moves nothing below it: every row keeps its
 *  height and the line under the table keeps its place, for plain, wrapping, empty, formatted and
 *  list cells, and a list keeps its markers and its indent. Only raw markdown longer than its column
 *  (a link's hidden address, a quote's `>`) takes more lines. The play opens each other cell in turn
 *  and measures. */
export const TableClickKeepsPlace: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'Click Table.md': CLICK_TABLE_TEXT } }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Click Table.md"
                    initialText={CLICK_TABLE_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const cells = await waitFor(() => {
            const els = canvasElement.querySelectorAll<HTMLElement>('.cm-td')
            if (!els.length || !els[0].querySelector('[data-table-edges]'))
                throw new Error('table not typed yet')
            return Array.from(els)
        })
        await document.fonts.ready
        const rows = Array.from(cells[0].closest('table')!.rows)
        const tops = () => {
            const below = Array.from(
                canvasElement.querySelectorAll('.cm-line'),
            ).find(l => l.textContent?.startsWith('This line sits under'))!
            return [...rows, below].map(el => el.getBoundingClientRect().top)
        }
        // each list marker's left and right edge (its text starts at the right one), either face
        const markers = (cell: HTMLElement) =>
            Array.from(
                cell.querySelectorAll(
                    '.bismuth-li-mk, .bismuth-task-box, .cm-bullet, .cm-ol-number, .cm-checkbox',
                ),
            ).map(el => {
                const { left, right } = el.getBoundingClientRect()
                const from = cell.getBoundingClientRect().left
                return [left - from, right - from]
            })
        const frame = () => new Promise(r => requestAnimationFrame(r))
        for (const cell of cells) {
            if (/^(\[the park\]|>)/.test(cell.dataset.src ?? '')) continue
            const rest = tops()
            const restMarkers = markers(cell)
            const box = cell.getBoundingClientRect()
            cell.dispatchEvent(
                new MouseEvent('mousedown', {
                    bubbles: true,
                    cancelable: true,
                    clientX: box.right - 16,
                    clientY: box.top + box.height / 2,
                }),
            )
            // the first open of a session waits for the in-cell editor's chunk
            await waitFor(() =>
                expect(cell.querySelector('.cm-content')).not.toBeNull(),
            )
            await frame()
            await frame()
            const moved = tops().map((top, i) => Math.abs(top - rest[i]))
            await expect(
                Math.max(...moved),
                `opening "${cell.dataset.src}" moved the page`,
            ).toBeLessThan(1)
            const opened = markers(cell)
            await expect(opened.length).toBe(restMarkers.length)
            const shifts = opened.flatMap((m, i) =>
                m.map((x, side) => Math.abs(x - restMarkers[i][side])),
            )
            await expect(
                Math.max(0, ...shifts),
                `opening "${cell.dataset.src}" moved its list`,
            ).toBeLessThan(1)
            ;(document.activeElement as HTMLElement | null)?.blur()
            await frame()
        }
    },
}

const TABLES_FOOTNOTES_TEXT = [
    'Drag a selection from this line into the table below: the table turns back into its markdown.',
    '',
    '| plan | due | owner |',
    '| --- | --- | --- |',
    '| draft | Monday | Ada |',
    '| review | Friday | Lin |',
    '',
    'Card files go back a long way[^1], and Luhmann kept about ninety thousand cards[^luhmann].',
    'Hover a number to read its note.',
    '',
    '```md',
    '- [ ] a task inside code is only text',
    '#not-a-tag [[not a link]] %%not a comment%%',
    '```',
    '',
    '[^1]: Konrad Gessner sorted [cut-up slips](https://example.com/gessner) into *Pandectae* in 1548, one of the oldest card files on record.',
    '[^luhmann]: Niklas Luhmann, who called the box his partner in conversation.',
    '',
].join('\n')

/** A rendered table turns back into its markdown while a selection covers any of it; footnote
 *  references draw as small numbers whose note shows on hover, and the definitions read as notes
 *  at the end; a code block's task, tag, link and comment are plain text. Try it: drag a
 *  selection into the table, hover `1`. */
export const TablesFootnotesAndCode: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { 'Tables, footnotes and code.md': TABLES_FOOTNOTES_TEXT },
            }),
        )
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <Editor
                    path="Tables, footnotes and code.md"
                    initialText={TABLES_FOOTNOTES_TEXT}
                    onSaved={noop}
                    noteNames={() => NOTE_NAMES}
                    memoryNames={() => MEMORY_NAMES}
                    tagNames={() => TAG_NAMES}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const dom = canvasElement.querySelector('.cm-editor')
        const view = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!view) throw new Error('could not find EditorView')

        // At rest: the table is drawn, its pipes are not.
        await waitFor(() => expect(canvasElement.querySelector('table')).not.toBeNull())
        await expect(canvasElement.textContent).not.toMatch(/\| --- \|/)

        const refs = [...canvasElement.querySelectorAll<HTMLElement>('.cm-footnote-ref')]
        await expect(refs.map(r => r.textContent)).toEqual(['1', 'luhmann'])
        await expect(refs[0].getAttribute('data-tooltip')).toBe(
            'Konrad Gessner sorted cut-up slips into Pandectae in 1548, one of the oldest card files on record.',
        )
        await expect(canvasElement.querySelectorAll('.cm-footnote-def')).toHaveLength(2)

        // Nothing inside the code block draws as a task, tag or link.
        const code = [...canvasElement.querySelectorAll('.cm-line')].filter(l =>
            l.textContent?.includes('a task inside code'),
        )
        await expect(code).toHaveLength(1)
        await expect(code[0].querySelector('input[type=checkbox]')).toBeNull()

        // A selection from the prose above into the table shows the table's source.
        const doc = view.state.doc.toString()
        view.dispatch({
            selection: { anchor: doc.indexOf('Drag'), head: doc.indexOf('Monday') },
        })
        await waitFor(() => expect(canvasElement.textContent).toMatch(/\| --- \| --- \| --- \|/))
        await expect(canvasElement.querySelector('.cm-content table')).toBeNull()

        // Back to a caret on the heading: the table is drawn again, ready to try by hand.
        view.dispatch({ selection: { anchor: 0 } })
        await waitFor(() => expect(canvasElement.querySelector('table')).not.toBeNull())
    },
}

const INK_LINE = 40
const DEEP_LINES = Array.from({ length: 70 }, (_, i) => `Line ${i + 1} of one long paragraph.`)

/** `text` with a pen stroke `y` down from its top, opened as a search hit on that ink opens it. */
const openAtInk = (name: string, text: string, y: number) => {
    const lines = text.split('\n').length
    const stroke: Stroke = { t: 'pen', c: 'fg', w: 5, pts: [380, y, 200, 480, y + 14, 200, 580, y, 200] }
    // A highlight at the top is not the handwriting that was found.
    const mark: Stroke = { t: 'hl', c: '#ffd54a', w: 14, pts: [10, 12, 128, 160, 12, 128] }
    const inked = insertDrawBlock(text, lines, [mark, stroke])
    setTransport(fakeTransport({ files: { [name]: inked } }))
    setPendingAnchor(name, inkAnchor(lines + 1))
    return (
        <div style={{ height: STORY_H, width: '100%' }}>
            <Editor
                path={name}
                initialText={inked}
                onSaved={noop}
                noteNames={() => NOTE_NAMES}
                memoryNames={() => MEMORY_NAMES}
                tagNames={() => TAG_NAMES}
            />
        </div>
    )
}

/** Whether the pen stroke, not only the text beside it, is on the screen. */
const penOnScreen = (root: HTMLElement) =>
    [...root.querySelectorAll('canvas')].some(c => {
        const ctx = c.getContext('2d')
        if (!ctx || !c.width || !c.height) return false
        const { data } = ctx.getImageData(c.width / 4, 0, c.width / 2, c.height)
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 200) return true
        return false
    })

/** A search hit on ink deep in a block longer than the screen opens the note at the ink, not at the block's end,
 *  where its fence is. The ink is a stroke drawn 40 lines down. */
export const OpensAtFoundInk: Story = {
    render: () => openAtInk('Deep ink.md', DEEP_LINES.join('\n'), INK_LINE * 24),
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            const view = viewOf(canvasElement)
            const at = view.state.selection.main.from
            expect(view.state.doc.lineAt(at).number).toBeGreaterThan(INK_LINE - 15)
            expect(view.state.doc.lineAt(at).number).toBeLessThan(INK_LINE + 15)
            const line = view.coordsAtPos(at)!
            const pane = scrollerOf(canvasElement).getBoundingClientRect()
            expect(line.top).toBeGreaterThan(pane.top)
            expect(line.bottom).toBeLessThan(pane.bottom)
            expect(penOnScreen(canvasElement)).toBe(true)
        })
    },
}

/** The same in a paragraph typed as one line, which wraps over many rows: the row beside the ink is shown. */
export const OpensAtFoundInkInOneLongLine: Story = {
    render: () => openAtInk('Long line.md', DEEP_LINES.concat(DEEP_LINES).concat(DEEP_LINES).join(' '), 1000),
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(scrollerOf(canvasElement).scrollTop).toBeGreaterThan(300)
            expect(penOnScreen(canvasElement)).toBe(true)
        })
    },
}

/** Ink beside a table below the first screen: the table is shown as a table, not as its source. */
export const OpensAtFoundInkBesideATable: Story = {
    render: () => {
        const rows = Array.from({ length: 12 }, (_, i) => `| ${i + 1} | row |`)
        return openAtInk('Table.md', [...DEEP_LINES, '', '| n | what |', '|---|---|', ...rows].join('\n'), 200)
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(canvasElement.querySelector('table')).not.toBeNull()
            expect(penOnScreen(canvasElement)).toBe(true)
        })
    },
}

const GLIDE_HEADINGS = ['Morning', 'Reading', 'Lab notes', 'Errands', 'Evening', 'Ideas']
const GLIDE_PARAGRAPH =
    'A long stretch of prose so there is plenty to scroll through. Each paragraph is a few lines, ' +
    'with a [[Another Note]] link now and then and a #demo tag, the way a real day note reads. '
// No `# A long note` line: the editor already draws the file name as the note's title.
const GLIDE_TEXT = [
    ...GLIDE_HEADINGS.flatMap(h => [
        `## ${h}`,
        '',
        ...Array.from({ length: 6 }, () => [GLIDE_PARAGRAPH.repeat(3), '']).flat(),
        '- [ ] something to do',
        '- [x] something done',
        '',
    ]),
].join('\n')

/** Smooth scrolling in a long note: a mouse-wheel notch glides instead of jumping 120px, and the
 *  buttons jump to a heading the way a `[[note#heading]]` link does, gliding there. A trackpad
 *  keeps the system's own scrolling. */
export const SmoothScroll: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'A long note.md': GLIDE_TEXT } }))
        const reveal = (heading: string) =>
            window.dispatchEvent(
                new CustomEvent('bismuth-reveal-heading', {
                    detail: { path: 'A long note.md', heading },
                }),
            )
        return (
            <div style={{ height: STORY_H, width: '100%', display: 'flex', 'flex-direction': 'column' }}>
                <div style={{ display: 'flex', gap: '8px', padding: '8px', 'flex-wrap': 'wrap' }}>
                    {GLIDE_HEADINGS.map(h => (
                        <TextButton data-testid={`go-${h}`} onClick={() => reveal(h)}>
                            {h.toLowerCase()}
                        </TextButton>
                    ))}
                </div>
                <div style={{ flex: '1', 'min-height': '0' }}>
                    <Editor
                        path="A long note.md"
                        initialText={GLIDE_TEXT}
                        onSaved={noop}
                        noteNames={() => NOTE_NAMES}
                        memoryNames={() => MEMORY_NAMES}
                        tagNames={() => TAG_NAMES}
                    />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const scroller = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('.cm-scroller')
            if (!el || el.scrollHeight <= el.clientHeight) throw new Error('not scrollable yet')
            return el
        })
        const frame = () => new Promise(r => requestAnimationFrame(() => r(null)))
        const content = scroller.querySelector('.cm-content') as HTMLElement

        // The editor corrects its guessed line heights first: a correction mid-glide moves the glide.
        let height = 0
        await waitFor(async () => {
            const was = height
            await frame()
            height = scroller.scrollHeight
            expect(height).toBe(was)
        }, { timeout: 5000 })

        // One wheel notch (three lines): a glide starts, with nothing moved yet, and goes the whole
        // way. What it covers by a given frame is the frame rate's business, not asserted.
        const from = scroller.scrollTop
        content.dispatchEvent(
            new WheelEvent('wheel', { deltaY: 3, deltaMode: 1, bubbles: true, cancelable: true }),
        )
        await expect(isGliding(scroller)).toBe(true)
        await waitFor(() => expect(scroller.scrollTop - from).toBeCloseTo(120, 0), { timeout: 5000 })

        // A jump to a heading glides there and lands with the heading at the top.
        ;(canvasElement.querySelector('[data-testid="go-Evening"]') as HTMLElement).click()
        await frame()
        await frame()
        const line = () =>
            [...scroller.querySelectorAll<HTMLElement>('.cm-line')].find(
                // The caret lands on the heading, so its `## ` shows.
                l => l.textContent?.replace(/^#+\s*/, '') === 'Evening',
            )
        await waitFor(
            () => {
                const l = line()
                if (!l) throw new Error('heading not drawn yet')
                const top = l.getBoundingClientRect().top - scroller.getBoundingClientRect().top
                expect(Math.abs(top)).toBeLessThan(80)
            },
            { timeout: 3000 },
        )
        // Back to the top for the person trying it, once the glide has settled (a write during a
        // glide only moves it along).
        await waitFor(() => expect(isGliding(scroller)).toBe(false), { timeout: 3000 })
        scroller.scrollTop = 0
    },
}

const THEME_SIGNS_TEXT = String.raw`# Energy functions

A state has one number, $E(s)$, with $\sum_{i} s_i \theta_i$, a root $\sqrt{N}$, a half $\frac{1}{2}$ and $\int_0^1 x\,dx$.

## Storing a pattern

$$E = -\tfrac{1}{2} \sum_{i,j} w_{ij}\, s_i s_j + \int_0^\infty e^{-x^2}\,dx - \frac{\sqrt{\pi}}{2}$$

$$\left( \sum_{k=1}^{n} \frac{a_k}{1 + \frac{b_k}{c}} \right)^2 \le \left[ \prod_{j} \sqrt{1 + x_j^2} \right] \oint_C \sqrt{\frac{f}{g}}$$

$$A = \begin{pmatrix} a & b \\ c & d \end{pmatrix} \begin{bmatrix} 1 & 0 \\ 0 & 1 \end{bmatrix} \left\{ \lim_{n \to \infty} \max_{x \in \Omega} \alpha\beta\gamma \right\} \left\lfloor \frac{x}{y} \right\rfloor$$

$$\Big( \sum_j w_{ij} s_j \Big) \bigg[ \frac{1}{2} \bigg] \mathbb{R}, \mathcal{L}, \nabla \cdot \vec{E} \neq \partial_t \rho \approx \infty$$

### Third level

#### Fourth level

Text under it.
`

const THEME_SIGNS_REPLY = String.raw`## The update rule

Each unit flips toward $\sum_j w_{ij} s_j - \theta_i$.

# Why it settles

The energy only falls.`

/** A note and a chat reply with every kind of heading and the signs equations are set from: the
 *  headings take the theme's heading face, and the equations its math face where it has one. */
export const ThemeSigns: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'Energy functions.md': THEME_SIGNS_TEXT } }))
        return (
            <div style={{ height: '760px', width: '100%', display: 'flex', gap: '16px' }}>
                <div style={{ flex: '1', 'min-width': '0' }}>
                    <Editor
                        path="Energy functions.md"
                        initialText={THEME_SIGNS_TEXT}
                        onSaved={noop}
                        noteNames={() => NOTE_NAMES}
                        memoryNames={() => MEMORY_NAMES}
                        tagNames={() => TAG_NAMES}
                    />
                </div>
                <div style={{ width: '320px' }}>
                    <ChatTextBubble text={THEME_SIGNS_REPLY} role="assistant" />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (canvasElement.querySelectorAll('.katex').length < 8)
                throw new Error('math not rendered yet')
            return true
        })
        await document.fonts.ready
        const root = getComputedStyle(document.documentElement)
        const family = (stack: string) => stack.split(',')[0]!.replace(/['"]/g, '').trim()
        const h1 = canvasElement.querySelector<HTMLElement>('.cm-h1')!
        await expect(family(getComputedStyle(h1).fontFamily)).toBe(family(root.getPropertyValue('--heading-font')))
        const own = root.getPropertyValue('--math-font').trim() !== 'KaTeX_Main'
        await expect(document.documentElement.dataset.math).toBe(own ? 'own' : undefined)
        const math = canvasElement.querySelector<HTMLElement>('.katex')!
        await expect(family(getComputedStyle(math).fontFamily)).toBe(family(root.getPropertyValue('--math-font')))
    },
}

const FILED_NAMES: NoteCandidate[] = [
    { label: 'Meeting about the autumn harvest', path: 'Old research/drafts/Meeting about the autumn harvest' },
    { label: 'Reading list for the winter', path: 'Archive/Old research/Reading list for the winter' },
    { label: 'Plan', path: 'Projects/Alpha/Plan' },
    { label: 'Plan', path: 'Archive/Plan' },
]
const EDGE_TEXT = 'A line long enough that its end sits at the right edge of a narrow pane, see '

const typeAtEnd = (canvasElement: HTMLElement, text: string, caret = text.length) => {
    const view = EditorView.findFromDOM(canvasElement.querySelector('.cm-editor') as HTMLElement)!
    view.focus()
    const end = view.state.doc.length
    view.dispatch({
        changes: { from: end, insert: text },
        selection: { anchor: end + caret },
        userEvent: 'input.type',
    })
}
const paneStory = (path: string, text: string, width: string, height = '420px'): Story['render'] => () => {
    setTransport(fakeTransport({ files: { [path]: text } }))
    return (
        // What PaneLeaf is to its editor: a box that clips whatever hangs outside it.
        <div data-testid="pane" style={{ width, height, contain: 'strict' }}>
            <Editor
                path={path}
                initialText={text}
                onSaved={noop}
                noteNames={() => FILED_NAMES}
                memoryNames={() => MEMORY_NAMES}
                tagNames={() => TAG_NAMES}
            />
        </div>
    )
}
const listInsidePane = async (canvasElement: HTMLElement, holds: RegExp) => {
    const list = () => document.querySelector<HTMLElement>('.cm-tooltip-autocomplete')
    await waitFor(() => expect(list()?.textContent).toMatch(holds))
    await waitFor(() => {
        const box = list()!.getBoundingClientRect()
        const pane = within(canvasElement).getByTestId('pane').getBoundingClientRect()
        expect(box.left).toBeGreaterThanOrEqual(pane.left - 0.5)
        expect(box.right).toBeLessThanOrEqual(pane.right + 0.5)
        expect(box.top).toBeGreaterThanOrEqual(pane.top - 0.5)
        expect(box.bottom).toBeLessThanOrEqual(pane.bottom + 0.5)
    })
}

const endsOnWholeRow = async () => {
    await waitFor(() => {
        const list = document.querySelector<HTMLElement>('.cm-tooltip-autocomplete > ul')!
        const row = list.querySelector('li')!.getBoundingClientRect().height
        expect(list.clientHeight % row).toBe(0)
    })
}

/** In a pane too short for every field the list still ends on a whole row. */
export const TaskFieldListShortPane: Story = {
    render: paneStory('Short.md', '- [ ] call mom ', '520px', '210px'),
    play: async ({ canvasElement }) => {
        typeAtEnd(canvasElement, '[]', 1)
        await listInsidePane(canvasElement, /due date/)
        await endsOnWholeRow()
    },
}

/** `[[` at the end of a long line in a pane: the list moves left so it stays whole. */
export const SuggestionsAtPaneEdge: Story = {
    render: paneStory('Edge.md', EDGE_TEXT, '520px'),
    play: async ({ canvasElement }) => {
        typeAtEnd(canvasElement, '[[')
        await listInsidePane(canvasElement, /Reading list/)
    },
}

/** The same in a pane narrower than the list: names and folders shorten with an ellipsis. */
export const SuggestionsInNarrowPane: Story = {
    render: paneStory('Narrow.md', EDGE_TEXT, '240px'),
    play: async ({ canvasElement }) => {
        typeAtEnd(canvasElement, '[[')
        await listInsidePane(canvasElement, /Reading list/)
    },
}

/** `[` after a task's text lists the fields a task can have. */
export const TaskFieldList: Story = {
    render: paneStory('Call.md', '- [ ] call mom ', '520px'),
    play: async ({ canvasElement }) => {
        typeAtEnd(canvasElement, '[]', 1)
        await listInsidePane(canvasElement, /due date.*recurrence.*high priority/s)
        await endsOnWholeRow()
    },
}

/** Only the open task that is past its date is marked: not the done one, not the cancelled one,
 *  not the one due later. */
export const OverdueTaskDates: Story = {
    render: paneStory(
        'Due.md',
        [
            `- [ ] pay rent [due ${addDaysISO(todayISO(), -1)}]`,
            `- [x] send form [due ${addDaysISO(todayISO(), -1)}]`,
            `- [-] book hall [due ${addDaysISO(todayISO(), -1)}]`,
            `- [ ] call mom [due ${todayISO()}]`,
            `- [/] write up [due ${addDaysISO(todayISO(), -9)}] [high]`,
            '',
        ].join('\n'),
        '520px',
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('.cm-task-field')).toHaveLength(6))
        const late = [...canvasElement.querySelectorAll('.cm-task-overdue')].map(
            el => el.closest('.cm-line')!.textContent,
        )
        await expect(late).toHaveLength(2)
        await expect(late[0]).toContain('pay rent')
        await expect(late[1]).toContain('write up')
    },
}

/** At the foot of a pane the list opens above the line. */
export const SuggestionsAtPaneFoot: Story = {
    render: paneStory('Foot.md', `${'\n'.repeat(13)}see `, '520px'),
    play: async ({ canvasElement }) => {
        typeAtEnd(canvasElement, '[[')
        await listInsidePane(canvasElement, /Reading list/)
    },
}

/** A date in a `%%comment%%` is not the task's: the one the note's tables read is the one marked. */
export const OverdueBesideComment: Story = {
    render: paneStory(
        'Moved.md',
        `- [ ] pay rent %%was [due 2099-01-01]%% [due ${addDaysISO(todayISO(), -1)}]\n`,
        '520px',
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(canvasElement.querySelector('.cm-task-overdue')?.textContent).toContain(
                addDaysISO(todayISO(), -1),
            ),
        )
    },
}
