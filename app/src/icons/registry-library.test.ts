// app/src/icons/registry-library.test.ts
//
// The full Phosphor icon library (assets/icons/icon-library.json) layered under the 142 canonical
// names: every pickable icon resolves, legacy Obsidian `Li*` names land on real art, the picker's
// ranking finds icons by meaning ("library" -> Books), and a stored canonical name highlights the
// library icon it draws as.
import { test, expect } from 'bun:test'
import {
    resolveIcon,
    installIconLibrary,
    iconLibraryInstalled,
    isPendingIconName,
    libraryIconList,
    libraryNameFor,
    FALLBACK_ART,
    type IconLibraryJson,
} from './registry'
import { LUCIDE_ALIASES } from './lucideAliases'
import { mixIconsAndEmoji, rankIcons, withCurrentShown } from '../ui/gallery/sources'
import libraryJson from '../assets/icons/icon-library.json'

test('before install, a name outside the 142 is pending, not missing', () => {
    if (iconLibraryInstalled()) return // another file in this process installed it first
    expect(isPendingIconName('Books')).toBe(true)
    expect(isPendingIconName('Plus')).toBe(false) // canonical — never pending
    expect(isPendingIconName('🪶')).toBe(false) // a glyph, not a name
    expect(resolveIcon('Books')).toBeNull()
})

test('the library holds every Phosphor Regular icon, uniquely named', () => {
    installIconLibrary(libraryJson as unknown as IconLibraryJson)
    const list = libraryIconList()
    expect(list.length).toBeGreaterThan(1500)
    expect(new Set(list.map(i => i.name)).size).toBe(list.length)
    for (const i of list) {
        expect(i.art.kind, i.name).toBe('svg')
        expect((i.art as { body: string }).body.length, i.name).toBeGreaterThan(
            0,
        )
    }
})

test('after install, library names resolve and nothing is pending', () => {
    installIconLibrary(libraryJson as unknown as IconLibraryJson)
    for (const name of [
        'Books',
        'House',
        'Mountains',
        'MapTrifold',
        'house-line',
    ])
        expect(resolveIcon(name), name).not.toBeNull()
    expect(isPendingIconName('Books')).toBe(false)
    expect(resolveIcon('NotAnIconAtAll')).toBeNull()
})

test('canonical names still win over a same-named library icon', () => {
    installIconLibrary(libraryJson as unknown as IconLibraryJson)
    // Canonical `Map` draws map-trifold; Phosphor has no plain `map`, so this is the canonical art.
    expect(resolveIcon('Map')).toEqual(resolveIcon('MapTrifold'))
    expect(resolveIcon('Map')).not.toEqual(FALLBACK_ART)
})

test('Obsidian Li* names resolve — same-spelled ones directly, the rest through LUCIDE_ALIASES', () => {
    installIconLibrary(libraryJson as unknown as IconLibraryJson)
    const vault = [
        'LiCarFront',
        'LiDice6',
        'LiFence',
        'LiGrid3x2',
        'LiHouse',
        'LiIdCard',
        'LiLanguages',
        'LiLeaf',
        'LiMap',
        'LiMountain',
        'LiPaintRoller',
        'LiRectangleVertical',
        'LiSignPost',
    ]
    for (const name of vault) {
        const art = resolveIcon(name)
        expect(art, name).not.toBeNull()
        expect(art, name).not.toEqual(FALLBACK_ART)
    }
    expect(resolveIcon('LiMountain')).toEqual(resolveIcon('Mountains'))
})

test('every LUCIDE_ALIASES target is a real library icon (a typo fails here, not on screen)', () => {
    installIconLibrary(libraryJson as unknown as IconLibraryJson)
    const names = new Set(libraryIconList().map(i => i.name.toLowerCase()))
    for (const [lucide, slug] of Object.entries(LUCIDE_ALIASES))
        expect(names.has(slug.replace(/-/g, '')), `${lucide} -> ${slug}`).toBe(
            true,
        )
})

test('libraryNameFor maps a stored value to the library icon it draws as', () => {
    installIconLibrary(libraryJson as unknown as IconLibraryJson)
    expect(libraryNameFor('Bot')).toBe('Robot')
    expect(libraryNameFor('Sparkles')).toBe('Sparkle')
    expect(libraryNameFor('LiHouse')).toBe('House')
    expect(libraryNameFor('Books')).toBe('Books')
    expect(libraryNameFor('🪶')).toBeNull()
})

test('the picker ranks by name first, then by meaning', () => {
    installIconLibrary(libraryJson as unknown as IconLibraryJson)
    const all = libraryIconList()
    const names = (q: string) => rankIcons(all, q).map(i => i.name)
    expect(names('library')).toContain('Books')
    expect(names('bot')).toContain('Robot') // canonical alias as a search term
    expect(names('house')[0]).toBe('House') // exact prefix first
    expect(names('map trifold')).toContain('MapTrifold')
    expect(names('')).toHaveLength(all.length)
    // Empty query: the app's own icons (same art as one of the 142) lead, then the rest.
    const firstNonCore = rankIcons(all, '').findIndex(i => !i.core)
    expect(firstNonCore).toBeGreaterThan(100)
    expect(
        rankIcons(all, '')
            .slice(firstNonCore)
            .every(i => !i.core),
    ).toBe(true)
    expect(names('').slice(0, firstNonCore)).toContain('Robot')
})

test('the file icon picker lists icons and emoji together', () => {
    installIconLibrary(libraryJson as unknown as IconLibraryJson)
    const all = libraryIconList()
    const values = (q: string) => mixIconsAndEmoji(all, q).items.map(i => i.value)

    // on open the most-used emoji lead, and every icon is still there
    const open = values('')
    expect(open[0]).toBe('😂')
    expect(open.filter(v => all.some(i => i.name === v))).toHaveLength(all.length)

    // a search: icons named so, then the emoji, then the looser icon hits
    const house = values('house')
    expect(house[0]).toBe('House')
    expect(house.indexOf('🏠')).toBeGreaterThan(house.indexOf('HouseSimple'))
    expect(house.indexOf('🏠')).toBeLessThan(house.indexOf('Warehouse'))

    // near misses only when nothing matched: `house` finds no horse, `rocekt` still finds the rocket
    expect(house).not.toContain('🐎')
    expect(values('rocekt')[0]).toBe('🚀')
    expect(values('xqzkbw')).toEqual([])

    // an icon's name typed as words is still its name
    expect(values('graduation cap')[0]).toBe('GraduationCap')
    expect(values('shopping cart')[0]).toBe('ShoppingCart')
    expect(values('arrow up')[0]).toBe('ArrowUp')
    expect(values('-')).not.toContain('Acorn')

    // a broad search shows both kinds within the cells there are
    for (const q of ['people', 'sh', 'in', 'man']) {
        const { items, total } = mixIconsAndEmoji(all, q, 300)
        const icons = items.filter(i => all.some(a => a.name === i.value))
        expect(items.length).toBe(Math.min(300, total))
        expect(icons.length).toBeGreaterThanOrEqual(Math.min(rankIcons(all, q).length, 150))
        expect(items.length - icons.length).toBeGreaterThan(20)
    }
})

test('the icon a file wears is in the open list, first when the list is cut before it', () => {
    const items = Array.from({ length: 300 }, (_, i) => ({ id: `${i}`, label: `${i}`, value: `${i}` }))
    const source = { placeholder: '', search: () => ({ items, total: 900 }) }
    const first = (current: string | undefined, q = '') =>
        withCurrentShown(source, current).search(q).items[0]
    expect(first('🏡')).toEqual({ id: 'house_with_garden', label: 'house with garden', value: '🏡' })
    expect(first('Yarn').value).toBe('Yarn')
    expect(withCurrentShown(source, 'Yarn').search('').items).toHaveLength(300)
    // already listed, nothing set, or searching: the list as it is
    expect(first('7').value).toBe('0')
    expect(first(undefined).value).toBe('0')
    expect(first('Yarn', 'x').value).toBe('0')
})
