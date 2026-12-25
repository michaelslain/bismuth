// app/src/editor/settingsFind.tsx
// Find in `.settings` finds settings, set or not. The find bar (findPanel.ts) asks this guide first; what
// it finds shows in the file where it belongs, with arrows or a dropdown that change it, and the rest fades.
// A query no setting answers falls through to the bar's plain text search.
import { createSignal } from 'solid-js'
import { closeSearchPanel, searchPanelOpen } from '@codemirror/search'
import { StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from '@codemirror/view'
import type { JSX } from 'solid-js'
import FoundSetting from './FoundSetting'
import SettingChoice from './SettingChoice'
import UnsetSettings from './UnsetSettings'
import type { FindGuide } from './findPanel'
import { disposeSolid, mountSolid } from './solidWidget'
import { planFind, type FindPlan } from './settingsFindPlan'
import { themeTokenValue } from './themeTokenValue'
import { chooseEdit, isChoice, isLinked, isOwn, nudgeEdit, settingValue, toggleLinkEdit, writeEdit } from './settingsNudge'
import { findSettings, isToken, settingsIndex, TEXT_SIZE_ID, type Setting } from '../../../core/src/schema/settingsIndex'
import { locateSetting, parseSettingsText, type TextEdit } from '../../../core/src/schema/settingsText'
import type { Schema } from '../../../core/src/schema/types'

/** What a line drawn for a setting reads and does. The reads are reactive. */
export type SettingActions = {
    value: (s: Setting) => unknown
    linked: (s: Setting) => boolean
    /** The id of the setting the find bar is on. */
    current: () => string | null
    nudge: (s: Setting, dir: 1 | -1) => void
    /** Set a dropdown's setting to one of its values. */
    choose: (s: Setting, value: string) => void
    /** The id of the setting whose dropdown is open. */
    choosing: () => string | null
    setChoosing: (s: Setting, open: boolean) => void
    toggleLink: (s: Setting) => void
    /** Close the bar and go to the setting's value in the file. */
    open: (s: Setting) => void
}

type Found = { hits: Setting[]; current: string | null; plan: FindPlan; marks: DecorationSet }
const setFound = StateEffect.define<{ hits: Setting[]; current: string | null }>()

const currentLine = Decoration.line({ class: 'cm-setting-current' })
const oneLine = Decoration.line({ class: 'cm-setting-found' })
// the arrows keep still while the number between them changes length (UnsetSetting's `.number`)
const numberMark = Decoration.mark({ class: 'cm-setting-number' })
const restLine = Decoration.line({ class: 'cm-setting-rest' })

const theme = EditorView.theme({
    // a match keeps to one line, its description cut short, so the lines of the file stay lines
    '&.cm-settings-find .cm-content': { minWidth: '0', width: '0' },
    '.cm-setting-found': { whiteSpace: 'pre', overflow: 'hidden', textOverflow: 'ellipsis' },
    '.cm-setting-number': { display: 'inline-block', minWidth: '5ch', textAlign: 'center' },
    // the picked one says all of what it does
    '.cm-setting-found.cm-setting-current': {
        backgroundColor: 'var(--state-selected-bg)',
        whiteSpace: 'break-spaces',
    },
    '.cm-setting-rest': { opacity: '0.6' },
})

/** A Solid component inside a line, or as lines of its own. */
class SettingWidget extends WidgetType {
    constructor(
        readonly key: string,
        readonly block: boolean,
        readonly draw: (view: EditorView) => JSX.Element,
    ) {
        super()
    }
    override eq(other: SettingWidget): boolean {
        return other.key === this.key
    }
    override toDOM(view: EditorView): HTMLElement {
        const el = document.createElement(this.block ? 'div' : 'span')
        mountSolid(el, () => this.draw(view))
        return el
    }
    override destroy(el: HTMLElement): void {
        disposeSolid(el)
    }
    override ignoreEvent(): boolean {
        return true
    }
}

/** The find guide for one editor on `.settings`, the extension that draws what it finds, and whether the
 *  bar is open (reactive). */
export function settingsFind(getSchema: () => Schema): {
    extension: Extension
    guide: FindGuide
    searching: () => boolean
} {
    const [text, setText] = createSignal('')
    const [current, setCurrent] = createSignal<string | null>(null)
    const [choosing, setChoosing] = createSignal<string | null>(null)
    const [searching, setSearching] = createSignal(false)
    let index: Setting[] = []
    let query = ''
    // the last text that parsed: a line being typed must not blank every value on screen
    let last: { text: string; parsed: Record<string, unknown> } = { text: '', parsed: {} }
    const parsed = () => {
        const now = text()
        if (now !== last.text) last = { text: now, parsed: parseSettingsText(now) ?? last.parsed }
        return last.parsed
    }

    /** What `s` is worth in `file`, the parsed `source`. A token with no line has the current theme's value. */
    const worth = (source: string, file: Record<string, unknown>, s: Setting): unknown =>
        isToken(s) && !isOwn(file, s) ? themeTokenValue(source, s.key) : settingValue(file, s)

    const actionsFor = (view: EditorView): SettingActions => {
        const edit = (make: (text: string, shown: Setting[]) => TextEdit | null) => {
            if (view.state.readOnly) return
            const changes = make(view.state.doc.toString(), view.state.field(field).plan.order)
            if (changes) view.dispatch({ changes, userEvent: 'input.setting' })
        }
        return {
            value: s => {
                const file = parsed()
                return worth(last.text, file, s)
            },
            linked: s => isLinked(parsed(), s),
            current,
            nudge: (s, dir) => {
                goTo(view, s.id)
                edit((t, shown) => nudgeEdit(t, s, dir, index, shown))
            },
            choose: (s, value) => {
                // shut first: a first value moves the setting to a line of its own, drawn anew
                setChoosing(null)
                goTo(view, s.id)
                edit((t, shown) => chooseEdit(t, s, value, shown))
            },
            choosing,
            setChoosing: (s, open) => {
                if (open) goTo(view, s.id)
                setChoosing(open ? s.id : null)
            },
            toggleLink: s => {
                goTo(view, s.id)
                edit((t, shown) => toggleLinkEdit(t, s, shown))
            },
            open: s => open(view, s),
        }
    }

    const build = (state: EditorState, hits: Setting[], id: string | null): Found => {
        const doc = state.doc
        const plan = planFind(doc.toString(), hits)
        const marks: Range<Decoration>[] = []
        if (hits.length) for (const i of plan.rest) marks.push(restLine.range(doc.line(i + 1).from))
        for (const { line, setting, from, to } of plan.found) {
            const at = doc.line(line + 1)
            const add = (side: 'before' | 'after') =>
                Decoration.widget({
                    side: side === 'before' ? -1 : 1,
                    widget: new SettingWidget(`${side}:${setting.id}`, false, view => (
                        <FoundSetting {...{ setting, side }} actions={actionsFor(view)} />
                    )),
                })
            marks.push(oneLine.range(at.from))
            if (setting.id === id) marks.push(currentLine.range(at.from))
            if (setting.kind === 'number') {
                marks.push(add('before').range(from))
                if (to > from) marks.push(numberMark.range(from, to))
            }
            if (isChoice(setting)) {
                const widget = new SettingWidget(`choice:${setting.id}`, false, view => (
                    <SettingChoice {...{ setting }} actions={actionsFor(view)} />
                ))
                marks.push(to > from ? Decoration.replace({ widget }).range(from, to) : Decoration.widget({ widget, side: 1 }).range(from))
            }
            marks.push(add('after').range(at.to))
        }
        for (const { line, above, heads, indent, items } of plan.unset) {
            const at = line < 0 ? 0 : above ? doc.line(line + 1).from : doc.line(line + 1).to
            const key = `${heads.join('.')}:${indent}:${items.map(s => s.id).join()}`
            marks.push(
                Decoration.widget({
                    block: true,
                    side: above || line < 0 ? -1 : 2,
                    widget: new SettingWidget(key, true, view => (
                        <UnsetSettings {...{ heads, indent, items }} actions={actionsFor(view)} />
                    )),
                }).range(at),
            )
        }
        return { hits, current: id, plan, marks: Decoration.set(marks, true) }
    }

    const field = StateField.define<Found>({
        create: state => build(state, [], null),
        update(v, tr) {
            for (const e of tr.effects) if (e.is(setFound)) return build(tr.state, e.value.hits, e.value.current)
            if (!v.hits.length) return v
            if (searchPanelOpen(tr.startState) && !searchPanelOpen(tr.state)) return build(tr.state, [], null)
            return tr.docChanged ? build(tr.state, v.hits, v.current) : v
        },
        provide: f => [
            EditorView.decorations.from(f, v => v.marks),
            EditorView.editorAttributes.from(f, v => (v.hits.length ? { class: 'cm-settings-find' } : { class: '' })),
        ],
    })

    /** Bring the current setting on screen, whether it has a line or is drawn beside one. */
    const reveal = (view: EditorView) => {
        const { plan, current: id } = view.state.field(field)
        const found = plan.found.find(f => f.setting.id === id)
        const beside = plan.unset.find(u => u.items.some(s => s.id === id))
        const line = found?.line ?? beside?.line
        if (line === undefined) return
        const yMargin = view.defaultLineHeight * 6
        const at = view.state.doc.line(Math.max(0, line) + 1).from
        view.dispatch({ effects: EditorView.scrollIntoView(at, { y: 'nearest', yMargin }) })
        if (beside)
            requestAnimationFrame(() => {
                view.dom.querySelector('[data-setting][data-current]')?.scrollIntoView({ block: 'nearest' })
            })
    }

    const goTo = (view: EditorView, id: string) => {
        const { hits, current: now } = view.state.field(field)
        if (now === id) return
        setCurrent(id)
        view.dispatch({ effects: setFound.of({ hits, current: id }) })
    }

    const open = (view: EditorView, hit: Setting) => {
        const doc = view.state.doc.toString()
        const file = parseSettingsText(doc)
        // a size that follows textSize has no line of its own: its number is textSize's to give
        const s = (file && isLinked(file, hit) && index.find(x => x.id === TEXT_SIZE_ID)) || hit
        const { order } = view.state.field(field).plan
        const changes =
            file && !isOwn(file, s) && !view.state.readOnly ? writeEdit(doc, s, worth(doc, file, s), order) : null
        if (changes) view.dispatch({ changes, userEvent: 'input.setting' })
        closeSearchPanel(view)
        const spot = locateSetting(view.state.doc.toString(), s.path)
        if (spot?.found)
            view.dispatch({
                selection: { anchor: spot.valueFrom, head: spot.valueTo },
                effects: EditorView.scrollIntoView(spot.valueFrom, { y: 'center' }),
            })
        view.focus()
    }

    const picked = (view: EditorView) => {
        const { hits, current: id } = view.state.field(field)
        return hits.find(s => s.id === id)
    }

    const guide: FindGuide = {
        placeholder: 'find a setting',
        query: () => query,
        search(view, q) {
            // reopened on the same words: still on the setting it was on, or the next arrow changes another
            const stay = q === query ? current() : null
            query = q
            setChoosing(null)
            index = settingsIndex(getSchema())
            setText(view.state.doc.toString())
            const hits = findSettings(index, q)
            const id = (hits.find(s => s.id === stay) ?? hits[0])?.id ?? null
            setCurrent(id)
            view.dispatch({
                effects: setFound.of({ hits, current: id }),
                // the text search's selection on an earlier query is not a match of this one
                selection: id ? { anchor: view.state.selection.main.from } : undefined,
            })
            if (id) reveal(view)
        },
        count(state) {
            const { hits, current: id, plan } = state.field(field)
            return hits.length ? { total: hits.length, current: plan.order.findIndex(s => s.id === id) + 1 } : null
        },
        step(view, dir) {
            const { order } = view.state.field(field).plan
            const i = order.findIndex(s => s.id === view.state.field(field).current)
            goTo(view, order[(i + dir + order.length) % order.length]!.id)
            reveal(view)
        },
        nudge(view, dir) {
            const s = picked(view)
            if (!s) return
            if (!isChoice(s)) actionsFor(view).nudge(s, dir)
            else if (!view.state.readOnly) {
                reveal(view)
                // a list that went away open, with its line, leaves its id here: opening is always a change
                setChoosing(null)
                setChoosing(s.id)
            }
        },
        accept(view) {
            const s = picked(view)
            if (s) open(view, s)
        },
    }

    const follow = EditorView.updateListener.of(u => {
        if (u.docChanged && u.state.field(field).hits.length) setText(u.state.doc.toString())
    })
    const watch = ViewPlugin.define(view => {
        setSearching(searchPanelOpen(view.state))
        return { update: u => setSearching(searchPanelOpen(u.state)), destroy: () => setSearching(false) }
    })
    return { extension: [field, follow, watch, theme], guide, searching }
}
