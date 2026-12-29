// app/src/ui/gallery/sources.ts
// The concrete gallery sources. Each adapts an existing dataset (the full Phosphor icon library —
// see icons/registry.ts + icons/iconLibrary.ts — and the emoji search) to the generic
// GallerySource contract — so the SymbolGallery modal renders each, or both mixed, without knowing which it's
// showing.
import { libraryIconList, type LibraryIcon } from '../../icons/registry'
import { iconLibraryState, loadIconLibrary } from '../../icons/iconLibrary'
import { EMOJI_DATA, matchEmoji, searchEmoji } from '../../editor/emoji'
import type { GallerySource, GalleryItem } from './types'

// Cap rendered cells so a large source can't jank the grid by painting every item at once. The
// icon library (~1,500) and emoji both reach it; the "showing X of Y" hint covers the rest.
const MAX_CELLS = 300

/** Every Phosphor icon (empty query: the app's own icons first), ranked: name prefix, then name substring, then a search-term hit (the
 *  set's own tags — "library" finds Books — and the app's canonical aliases — "bot" finds Robot).
 *  value = the library name, which is what gets written to `icon:`. Reads the library's load
 *  signal, so the gallery's memo re-runs when the lazily-loaded chunk lands. */
export const iconSource: GallerySource = {
    placeholder: 'icons',
    search(query: string) {
        const state = iconLibraryState()
        if (state !== 'loaded') {
            void loadIconLibrary()
            return { items: [], total: 0, loading: state !== 'failed' }
        }
        const ranked = rankIcons(libraryIconList(), query)
        return {
            items: ranked.slice(0, MAX_CELLS).map(iconItem),
            total: ranked.length,
        }
    },
}

/** Pure ranking over library icons — exported for the unit test. */
export function rankIcons(all: LibraryIcon[], query: string): LibraryIcon[] {
    const { named, loose } = matchIcons(all, query)
    return named.concat(loose)
}

/** `named` = the icons whose name starts with the query (every icon for an empty one), `loose` = the rest. */
function matchIcons(
    all: LibraryIcon[],
    query: string,
): { named: LibraryIcon[]; loose: LibraryIcon[] } {
    const q = query.trim().toLowerCase()
    // On open, the icons the app itself uses come first (a familiar screen, not a wall of
    // `ArrowBendDownLeft`…), then the rest of the library, each half alphabetical.
    if (!q)
        return {
            named: all.filter(e => e.core).concat(all.filter(e => !e.core)),
            loose: [],
        }
    const starts: LibraryIcon[] = []
    const includes: LibraryIcon[] = []
    const tagged: LibraryIcon[] = []
    const qWords = q.split(/\s+/)
    // names are one word (`ShoppingCart`), a query may not be (`shopping cart`)
    const joined = q.replace(/[\s-]+/g, '')
    for (const e of all) {
        const n = e.name.toLowerCase()
        if (joined && n.startsWith(joined)) starts.push(e)
        else if (joined && n.includes(joined)) includes.push(e)
        else if (qWords.every(w => e.terms.includes(w))) tagged.push(e)
    }
    return { named: starts, loose: includes.concat(tagged) }
}

const iconItem = (e: { name: string }): GalleryItem => ({
    id: e.name,
    label: e.name,
    value: e.name,
})

const emojiItem = (e: { name: string; char: string }): GalleryItem => ({
    id: e.name,
    label: e.name.replace(/_/g, ' '),
    value: e.char,
})

/** Emoji + special characters, ranked by the shared emoji search — value = the glyph.
 *  searchEmoji already ranks (popularity + fuzzy) and dedupes by glyph, so total is
 *  just the returned count (no "showing X of Y" hint needed — it's all there is). */
export const emojiSource: GallerySource = {
    placeholder: 'emoji',
    search(query: string) {
        const list = searchEmoji(query, MAX_CELLS)
        const items = list.map(emojiItem)
        return { items, total: items.length }
    },
}

/** Icons and emoji in one list, for a place that takes either (a file's or folder's icon). On open the most-used
 *  emoji lead, so they are seen without a search, then the icons. For a query: the icons named so, then the
 *  emoji, then the looser icon hits; a misspelled emoji is guessed at only when nothing else matched. */
export const iconOrEmojiSource: GallerySource = {
    placeholder: 'icons and emoji',
    search(query: string) {
        const state = iconLibraryState()
        if (state !== 'loaded' && state !== 'failed') {
            void loadIconLibrary()
            return { items: [], total: 0, loading: true }
        }
        return mixIconsAndEmoji(libraryIconList(), query, MAX_CELLS)
    },
}

/** The first `limit` of the order `iconOrEmojiSource` lists in, and how many there are in all. When the emoji and
 *  the looser icon hits do not both fit, they share the room left and one takes what the other does not need, so
 *  a broad search never loses either kind. Pure, exported for the unit test. */
export function mixIconsAndEmoji(
    all: LibraryIcon[],
    query: string,
    limit = Infinity,
): { items: GalleryItem[]; total: number } {
    const { named, loose } = matchIcons(all, query)
    const emoji = matchEmoji(query, Infinity)
    const total = named.length + emoji.length + loose.length
    if (!total) {
        const guesses = searchEmoji(query, limit).map(emojiItem)
        return { items: guesses, total: guesses.length }
    }
    const icons = named.map(iconItem)
    if (!query.trim())
        return { items: emoji.map(emojiItem).concat(icons).slice(0, limit), total }
    const room = Math.max(0, limit - named.length)
    const forEmoji = Math.max(Math.ceil(room / 2), room - loose.length)
    const items = icons
        .concat(emoji.slice(0, forEmoji).map(emojiItem), loose.map(iconItem))
        .slice(0, limit)
    return { items, total }
}

/** `source` with the value in use first on open, when the open list would leave it out (a list too long to show
 *  whole): what a file wears now is always there, and marked. */
export const withCurrentShown = (
    source: GallerySource,
    current: string | undefined,
): GallerySource => ({
    placeholder: source.placeholder,
    search(query: string) {
        const found = source.search(query)
        if (
            !current ||
            query.trim() ||
            found.loading ||
            found.items.some(i => i.value === current)
        )
            return found
        const emoji = EMOJI_DATA.find(e => e.char === current)
        const item = emoji ? emojiItem(emoji) : iconItem({ name: current })
        return { ...found, items: [item, ...found.items.slice(0, MAX_CELLS - 1)] }
    },
})
