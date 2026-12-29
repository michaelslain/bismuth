import { afterEach, describe, expect, test } from 'bun:test'
import { api } from './api'
import { setCustomThemesFeed } from './customThemes'
import { fileOfContent, moveFileThemes, pickFileTheme, themeOfFile } from './fileTheme'
import { fileThemeChoices } from './fileThemeChoices'
import { settings, showFileThemes } from './settings'
import { ANNOTATE_PREFIX, EXPORT_PREFIX, GRAPH_TAB } from './tabIds'
import { refreshVaultTree } from './treeStore'

const original = { ...api }
const tree = (entries: Record<string, string | undefined>) => {
    api.tree = async () => Object.entries(entries).map(([path, theme]) => ({ path, kind: 'file' as const, theme }))
    return refreshVaultTree()
}
afterEach(async () => {
    await tree({})
    Object.assign(api, original)
    showFileThemes(Object.fromEntries(Object.keys(settings.fileThemes ?? {}).map(p => [p, undefined])))
    setCustomThemesFeed({ themes: [], invalid: [] })
})

const current = (path: string) => fileThemeChoices(path).filter(c => c.current).map(c => c.label)

describe('the theme of a file', () => {
    test('a page with no file has none, and the export page is not a file', () => {
        expect(fileOfContent('a/b.md')).toBe('a/b.md')
        expect(fileOfContent(`${ANNOTATE_PREFIX}scan.pdf`)).toBe('scan.pdf')
        for (const page of ['', GRAPH_TAB, `${EXPORT_PREFIX}a.md`]) expect(fileOfContent(page)).toBeNull()
    })

    test('a note has its property and a sheet its entry; a name no theme has shows the app theme', async () => {
        await tree({ 'a.md': 'gone', 'b.md': 'riso', 's.sheet': 'ink' })
        showFileThemes({ 's.sheet': 'paper', 'b.md': 'ink' })
        expect(themeOfFile('a.md')).toBeNull()
        expect(current('a.md')).toEqual(['Same as the app'])
        expect(current('b.md')).toEqual(['Riso'])
        expect(current('s.sheet')).toEqual(['Paper'])
    })

    test('a move takes the theme of a file, and of every file in a folder, before the tree is read again', async () => {
        await tree({ 'in/a.md': 'riso', 'inner.md': 'paper' })
        showFileThemes({ 'in/s.sheet': 'ink' })
        moveFileThemes('in', 'out')
        expect(['out/a.md', 'inner.md', 'out/s.sheet', 'in/s.sheet'].map(themeOfFile)).toEqual(['riso', 'paper', 'ink', null])
        // a second move before the tree is read keeps the first one's
        await tree({ 'in/a.md': 'riso', 'x.md': 'ink' })
        moveFileThemes('in/a.md', 'a.md')
        moveFileThemes('x.md', 'y.md')
        expect(['a.md', 'y.md'].map(themeOfFile)).toEqual(['riso', 'ink'])
        // a file with no theme that takes the place of one that moved on
        moveFileThemes('y.md', 'w.md')
        moveFileThemes('plain.md', 'y.md')
        expect(['w.md', 'y.md'].map(themeOfFile)).toEqual(['ink', null])
        // what the tree says by then wins over what a move brought
        await tree({ 'y.md': 'paper' })
        moveFileThemes('y.md', 'z.md')
        expect(themeOfFile('z.md')).toBe('paper')
        await tree({ 'out/a.md': undefined })
        expect(themeOfFile('out/a.md')).toBeNull()
    })

    test('a pick shows at once, and is taken back when it cannot be saved', async () => {
        await tree({ 'a.md': 'riso' })
        showFileThemes({ 's.sheet': 'riso' })
        const fails = async () => {
            throw new Error('no disk')
        }
        api.setProperty = fails as unknown as typeof api.setProperty
        api.setFileTheme = fails as unknown as typeof api.setFileTheme
        for (const file of ['a.md', 's.sheet']) {
            const saving = pickFileTheme(file, 'paper')
            expect(themeOfFile(file)).toBe('paper')
            await saving
            expect(themeOfFile(file)).toBe('riso')
        }
    })

    test('null puts the file back on the app theme, and leaves a `theme` that names none', async () => {
        const sent: unknown[] = []
        api.deleteProperty = (async (...a: unknown[]) => {
            sent.push(a)
            await tree({ 'b.md': 'autumn' })
        }) as unknown as typeof api.deleteProperty
        api.setFileTheme = (async (...a: unknown[]) => void sent.push(a)) as unknown as typeof api.setFileTheme
        await tree({ 'a.md': 'riso', 'b.md': 'autumn' })
        showFileThemes({ 's.sheet': 'riso' })
        await pickFileTheme('a.md', null)
        await pickFileTheme('b.md', null)
        await pickFileTheme('s.sheet', null)
        expect(sent).toEqual([['a.md', 'theme'], ['s.sheet', null]])
        expect(['a.md', 's.sheet'].map(themeOfFile)).toEqual([null, null])
    })
})
