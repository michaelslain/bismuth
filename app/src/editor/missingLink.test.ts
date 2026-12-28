import { afterEach, describe, expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import type { Range } from '@codemirror/state'
import type { Decoration } from '@codemirror/view'
import type { TreeEntry } from '../../../core/src/graph'
import {
    isAbsentNote,
    isMissingLink,
    linkTreeChanged,
    markMissingLinks,
    missingLinkAttrs,
    onLinkTreeChange,
    registerTreeEntries,
    treeFile,
} from './missingLink'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { pushWikilinks } from './livePreview/links'
import { linkTreeChangedIn, linkTreeEffect, watchLinkTree } from './linkTreeRefresh'
import { registerTreeFile, wikilinkOpenPath } from './wikilink'
import { renderInline } from '../bases/markdown'
import { renderEmbedHtml } from './inlineMarkdown'

const file = (path: string): TreeEntry => ({ path, kind: 'file' })
const dir = (path: string): TreeEntry => ({ path, kind: 'dir' })
const VAULT = [
    dir('projects'),
    file('projects/Plan.md'),
    file('Home.md'),
    file('projects/Board.base.jsonl'),
    file('art/cat.png'),
    file('sketch.draw'),
    dir('empty'),
]
let entries: TreeEntry[] = []
const load = (next: TreeEntry[] = VAULT) => {
    entries = next
    registerTreeEntries(() => entries)
}
afterEach(() => load([]))

describe('isMissingLink', () => {
    test('a link that leads somewhere is not missing', () => {
        load()
        for (const target of ['Home', 'Plan', 'projects/Plan', 'Board', 'cat.png', 'art/cat.png', 'Home.md', 'projects/', 'empty/'])
            expect([target, isMissingLink(target)]).toEqual([target, false])
    })

    test('a click opens the file that the tree has for a name', () => {
        load()
        registerTreeFile(treeFile)
        expect(isMissingLink('Plan.md')).toBe(false)
        expect(isMissingLink('sketch.draw')).toBe(false)
        expect(wikilinkOpenPath('sketch.draw', null, [])).toBe('sketch.draw')
        expect(wikilinkOpenPath('Plan.md', null, [])).toBe('projects/Plan.md')
        expect(wikilinkOpenPath('Nobody', null, [])).toBe('Nobody.md')
    })

    test('a link to nothing is missing', () => {
        load()
        for (const target of ['Nobody', 'old/Plan', 'gone.png', 'old/', 'projects', 'old/Board.base.jsonl'])
            expect([target, isMissingLink(target)]).toEqual([target, true])
    })

    test('targets the rule says nothing about', () => {
        load()
        for (const target of ['', '{{title}}', '.daemon/memory/x', 'projects/.hidden', 'scan.py'])
            expect([target, isMissingLink(target)]).toEqual([target, false])
    })

    test('a tree that is not loaded or is empty marks nothing', () => {
        load([])
        expect(isMissingLink('Nobody')).toBe(false)
    })

    test('the words on hover name a note or a folder', () => {
        load()
        expect(missingLinkAttrs('Nobody')?.['data-tooltip']).toBe('this note does not exist yet')
        expect(missingLinkAttrs('old/')?.['data-tooltip']).toBe('this folder does not exist')
        expect(missingLinkAttrs('Home')).toBeNull()
    })
})

test('listeners hear of the tree only when its files change', () => {
    let calls = 0
    const off = onLinkTreeChange(() => calls++)
    load()
    linkTreeChanged()
    entries = VAULT.map(e => ({ ...e, icon: 'Star' }))
    linkTreeChanged()
    expect(calls).toBe(1)
    entries = [...VAULT, file('Nobody.md')]
    linkTreeChanged()
    expect(calls).toBe(2)
    expect(isMissingLink('Nobody')).toBe(false)
    off()
})

describe('the drawn link', () => {
    // The mark over each link's shown words, for a line with an alias and an anchor.
    const marks = (text: string) => {
        const doc = EditorState.create({ doc: text }).doc
        const deco: Range<Decoration>[] = []
        pushWikilinks(deco, doc.toString(), 0, () => false)
        return deco
            .filter(r => r.value.spec.class === 'cm-wikilink')
            .map(r => [text.slice(r.from, r.to), 'data-missing-link' in (r.value.spec.attributes ?? {})])
    }

    test('live preview marks the link to nothing, by its target, not its alias or anchor', () => {
        load()
        expect(marks('[[Home|start]] [[Plan#goals]] [[old/Plan|Home]] [[#here]]')).toEqual([
            ['start', false],
            ['Plan', false],
            ['Home', true],
            ['[[#here]]', false],
        ])
    })

    test('rendered markdown (table cells, chat, cards) marks it too', () => {
        load()
        expect(renderInline('[[Home]]')).not.toContain('data-missing-link')
        expect(renderInline('[[Nobody]]')).toContain('data-missing-link')
        const chip = { type: 'embed' as const, wiki: true, target: 'Nobody', alt: null }
        expect(renderEmbedHtml(chip, t => t)).toContain('data-missing-link')
    })
})

describe('the absent page', () => {
    test('shows only for an empty note that is not on disk, once the tree is loaded', () => {
        load([])
        expect(isAbsentNote('Nobody.md', '', undefined)).toBe(false)
        load()
        expect(isAbsentNote('Nobody.md', '', undefined)).toBe(true)
        expect(isAbsentNote('Nobody.md', 'words', undefined)).toBe(false)
        expect(isAbsentNote('Home.md', '', undefined)).toBe(false)
        // Read from a file the tree has yet to list: a just-made note.
        expect(isAbsentNote('Untitled.md', '', '1:2')).toBe(false)
        expect(isAbsentNote('sketch2.draw', '', undefined)).toBe(false)
        expect(isAbsentNote('.daemon/memory/x.md', '', undefined)).toBe(false)
    })
})

test('a view is told of a tree change by an effect alone, after any composition', async () => {
    load()
    linkTreeChanged()
    const sent: Record<string, unknown>[] = []
    const view = { composing: true, dispatch: (spec: Record<string, unknown>) => sent.push(spec) }
    const stop = watchLinkTree(view as unknown as EditorView)
    load([...VAULT, file('Made.md')])
    linkTreeChanged()
    await Bun.sleep(20)
    expect(sent).toEqual([])
    view.composing = false
    await Bun.sleep(250)
    expect(sent.map(spec => Object.keys(spec))).toEqual([['effects']])
    const transaction = EditorState.create({}).update(sent[0]!)
    expect(linkTreeChangedIn({ transactions: [transaction] } as unknown as ViewUpdate)).toBe(true)
    expect(transaction.effects[0]!.is(linkTreeEffect)).toBe(true)
    stop()
    load([...VAULT, file('Other.md')])
    linkTreeChanged()
    await Bun.sleep(20)
    expect(sent.length).toBe(1)
})

test('a rendered table cell follows the tree without being drawn again', () => {
    const attrs = new Map<string, string>()
    const chip = {
        dataset: { href: 'Nobody.md' },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
        hasAttribute: (k: string) => attrs.has(k),
    }
    const root = { querySelectorAll: () => [chip] } as unknown as ParentNode
    load()
    markMissingLinks(root)
    expect([...attrs.keys()]).toEqual(['data-missing-link', 'data-tooltip'])
    load([...VAULT, file('Nobody.md')])
    markMissingLinks(root)
    expect(attrs.size).toBe(0)
})
