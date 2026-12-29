import { test, expect } from 'bun:test'
import {
    extractFingerprint,
    fingerprintOfParsed,
    diffFingerprints,
    createChangeTracker,
    createThemeFileTracker,
    createPresenceTracker,
    flushDelayMs,
    MAX_COALESCE_INTERVALS,
} from '../src/changeClassifier'

test('extractFingerprint captures wikilinks, tags, and icon', () => {
    const fp = extractFingerprint(
        `---\nicon: 📕\ntags: [a, b]\n---\nSee [[Other Note]] and #inline`,
    )
    expect(fp.icon).toBe('📕')
    expect(fp.links).toContain('Other Note')
    expect(fp.tags.split('\n').sort()).toEqual(['a', 'b', 'inline'].sort())
})

test('extractFingerprint is order-independent for links and tags', () => {
    const a = extractFingerprint(`[[X]] [[Y]] #one #two`)
    const b = extractFingerprint(`[[Y]] [[X]] #two #one`)
    expect(diffFingerprints(a, b)).toEqual({ graph: false, tree: false })
})

test('diffFingerprints: a pure body edit (no links/tags/icon change) is not dirty', () => {
    const prev = extractFingerprint(`---\nicon: 📕\n---\nHello world [[A]] #t`)
    const next = extractFingerprint(
        `---\nicon: 📕\n---\nHello world, edited prose. [[A]] #t`,
    )
    expect(diffFingerprints(prev, next)).toEqual({ graph: false, tree: false })
})

test('diffFingerprints: adding a wikilink marks graph dirty only', () => {
    const prev = extractFingerprint(`Hello`)
    const next = extractFingerprint(`Hello [[New Link]]`)
    expect(diffFingerprints(prev, next)).toEqual({ graph: true, tree: false })
})

test('diffFingerprints: adding a tag marks graph dirty only', () => {
    const prev = extractFingerprint(`Hello`)
    const next = extractFingerprint(`Hello #newtag`)
    expect(diffFingerprints(prev, next)).toEqual({ graph: true, tree: false })
})

test('extractFingerprint ignores tags/links inside fenced code', () => {
    const fp = extractFingerprint(
        '```\n#codetag\nsee [[Code Link]]\n```\nReal #prose',
    )
    expect(fp.tags).toBe('prose')
    expect(fp.links).toBe('')
})

test('diffFingerprints: editing only a code-fence tag/link is not graph dirty', () => {
    const prev = extractFingerprint('intro\n```\n#a [[A]]\n```\ntail #keep')
    const next = extractFingerprint('intro\n```\n#b [[B]]\n```\ntail #keep')
    expect(diffFingerprints(prev, next)).toEqual({ graph: false, tree: false })
})

test('diffFingerprints: changing the icon marks tree dirty only', () => {
    const prev = extractFingerprint(`---\nicon: 📕\n---\nbody [[A]]`)
    const next = extractFingerprint(`---\nicon: 📗\n---\nbody [[A]]`)
    expect(diffFingerprints(prev, next)).toEqual({ graph: false, tree: true })
})

test('extractFingerprint captures the visibility frontmatter', () => {
    const fp = extractFingerprint(`---\nvisibility: hidden\ntheme: riso\n---\nbody`)
    expect(fp.visibility).toBe('hidden')
})

test('diffFingerprints: adding a visibility marks tree dirty only (the gotcha this file already documents for icon)', () => {
    const prev = extractFingerprint(`body [[A]]`)
    const next = extractFingerprint(`---\nvisibility: hidden\n---\nbody [[A]]`)
    expect(diffFingerprints(prev, next)).toEqual({ graph: false, tree: true })
})

test('diffFingerprints: changing visibility marks tree dirty only', () => {
    const prev = extractFingerprint(
        `---\nvisibility: chat-only\n---\nbody [[A]]`,
    )
    const next = extractFingerprint(`---\nvisibility: hidden\n---\nbody [[A]]`)
    expect(diffFingerprints(prev, next)).toEqual({ graph: false, tree: true })
})

test('diffFingerprints: a brand-new file (no prior fingerprint) is both dirty', () => {
    const next = extractFingerprint(`anything`)
    expect(diffFingerprints(undefined, next)).toEqual({
        graph: true,
        tree: true,
    })
})

test('diffFingerprints: a deleted file (no next fingerprint) is both dirty', () => {
    const prev = extractFingerprint(`anything`)
    expect(diffFingerprints(prev, null)).toEqual({ graph: true, tree: true })
})

test('fingerprintOfParsed matches extractFingerprint for the same parsed fields', () => {
    const fm = { icon: '📕', visibility: 'hidden', theme: 'riso' }
    expect(
        fingerprintOfParsed('x', fm, ['b', 'a', 'a'], ['t', 'u']),
    ).toEqual({ links: 'a\nb', tags: 't\nu', icon: '📕', visibility: 'hidden', theme: 'riso' })
    const text = '---\nicon: 📕\nvisibility: hidden\ntheme: riso\n---\n[[b]] [[a]] [[a]] #t #u'
    expect(
        fingerprintOfParsed(text, fm, ['b', 'a', 'a'], ['t', 'u']),
    ).toEqual(extractFingerprint(text))
})

/** The fingerprint of a note's text, or null for a note that no longer exists. */
const fp = (content: string | null) =>
    content === null ? null : extractFingerprint(content)

test('createChangeTracker tracks per-file state across a sequence of edits', async () => {
    const tracker = createChangeTracker()
    const fs = new Map<string, string | null>()
    const read = async (p: string) => fp(fs.get(p) ?? null)

    // First sighting of a file is structural (it's a new node + tree entry).
    fs.set('a.md', '[[X]] hello')
    expect(await tracker.classify(['a.md'], read)).toEqual({
        graph: true,
        tree: true,
    })

    // Prose-only edit: links/tags/icon unchanged → dirty to neither.
    fs.set('a.md', '[[X]] hello, with much more prose written here')
    expect(await tracker.classify(['a.md'], read)).toEqual({
        graph: false,
        tree: false,
    })

    // A new wikilink → graph only.
    fs.set('a.md', '[[X]] [[Y]] hello')
    expect(await tracker.classify(['a.md'], read)).toEqual({
        graph: true,
        tree: false,
    })

    // Deletion → structural again.
    fs.set('a.md', null)
    expect(await tracker.classify(['a.md'], read)).toEqual({
        graph: true,
        tree: true,
    })
})

test('createChangeTracker aggregates dirtiness across multiple changed paths', async () => {
    const tracker = createChangeTracker()
    const fs = new Map<string, string | null>([
        ['a.md', 'plain'],
        ['b.md', 'plain'],
    ])
    const read = async (p: string) => fp(fs.get(p) ?? null)
    await tracker.classify(['a.md', 'b.md'], read) // baseline both

    // Only b gains a tag; the batch is graph-dirty (from b) but not tree-dirty.
    fs.set('a.md', 'plain edited')
    fs.set('b.md', 'plain #t')
    expect(await tracker.classify(['a.md', 'b.md'], read)).toEqual({
        graph: true,
        tree: false,
    })
})

// --- seed() (boot-time tracker seeding from the task-migration scan) --------

test('a seeded note whose edit touches no link or tag is not structural', async () => {
    const t = createChangeTracker()
    t.seed('a.md', extractFingerprint('# a\n[[b]] #x'))
    expect(
        await t.classify(['a.md'], async () =>
            extractFingerprint('# a edited\n[[b]] #x'),
        ),
    ).toEqual({ graph: false, tree: false })
})

test('seed never overwrites a fingerprint classify already recorded', async () => {
    const t = createChangeTracker()
    await t.classify(['a.md'], async () => extractFingerprint('[[b]]'))
    t.seed('a.md', extractFingerprint('[[c]]'))
    expect(
        await t.classify(['a.md'], async () => extractFingerprint('[[b]] more')),
    ).toEqual({
        graph: false,
        tree: false,
    })
})

// --- watch-batch coalescing cap (flushDelayMs) -------------------------------
// A resetting debounce alone has no upper bound: while an agent writes files faster than
// `debounceMs`, every event re-arms the timer and the sidebar/graph never refresh until
// the writer pauses. flushDelayMs caps the batch's total span.

test('a note made again under a folder that went away is a new note', async () => {
    const tracker = createChangeTracker()
    const same = extractFingerprint('[[b]] #tag')
    tracker.seed('old/a.md', same)
    tracker.seed('older/a.md', same)
    tracker.forgetFolder('old')
    expect(await tracker.classify(['old/a.md'], async () => same)).toEqual({ graph: true, tree: true })
    expect(await tracker.classify(['older/a.md'], async () => same)).toEqual({ graph: false, tree: false })
})

test('flushDelayMs: an empty batch waits the full debounce', () => {
    expect(flushDelayMs(1_000, 0, 250)).toBe(250)
})

test('flushDelayMs: a young batch still waits the full debounce', () => {
    // Batch opened 100ms ago; the cap (4 x 250 = 1000ms) is nowhere near, so nothing changes.
    expect(flushDelayMs(1_100, 1_000, 250)).toBe(250)
})

test('flushDelayMs: the wait shortens as the batch approaches its cap', () => {
    // Batch opened at t=1000, cap at t=2000. At t=1900 only 100ms remains, not a fresh 250.
    expect(flushDelayMs(1_900, 1_000, 250)).toBe(100)
})

test('flushDelayMs: an overdue batch flushes immediately, never negative', () => {
    expect(flushDelayMs(2_500, 1_000, 250)).toBe(0)
})

// The regression this exists to prevent: sustained writes must still flush.
test('flushDelayMs: sustained sub-debounce writes cannot defer a batch forever', () => {
    const debounceMs = 250
    const openedAt = 1_000
    let now = openedAt
    let elapsedWithoutFlush = 0
    // Simulate a writer touching a file every 50ms (well under the 250ms debounce).
    for (let i = 0; i < 100; i++) {
        const wait = flushDelayMs(now, openedAt, debounceMs)
        if (wait === 0) break // the batch flushed
        elapsedWithoutFlush = now - openedAt
        now += 50 // next write re-arms before `wait` elapses
    }
    // Without the cap this loop never breaks and elapsed grows to ~5s.
    expect(elapsedWithoutFlush).toBeLessThanOrEqual(
        debounceMs * MAX_COALESCE_INTERVALS,
    )
    expect(flushDelayMs(now, openedAt, debounceMs)).toBe(0)
})

test('theme files: an edit of an existing file leaves the tree clean; a create or delete dirties it', () => {
    const t = createThemeFileTracker(['.themes/dusk.yaml'])
    expect(t.classify('.themes/dusk.yaml', true)).toBe(false) // autosave of a boot-time file
    expect(t.classify('.themes/dusk.yaml', true)).toBe(false) // and again
    expect(t.classify('.themes/late.yaml', true)).toBe(true) // created after boot
    expect(t.classify('.themes/late.yaml', true)).toBe(false) // its next autosave is an edit
    expect(t.classify('.themes/dusk.yaml', false)).toBe(true) // deleted
    expect(t.classify('.themes/dusk.yaml', false)).toBe(false) // a repeated delete event
    expect(t.classify('.themes/dusk.yaml', true)).toBe(true) // re-created
})

test('jsonl base: icon on line 1 changes the fingerprint, a row edit does not', () => {
    const a = '{"type":"base","icon":"x"}\n{"a":1}\n'
    const rowEdit = '{"type":"base","icon":"x"}\n{"a":2,"b":"[[Link]] #tag"}\n'
    const iconEdit = '{"type":"base","icon":"y"}\n{"a":1}\n'
    const hidden = '{"type":"base","icon":"x","visibility":"hidden"}\n{"a":1}\n'
    const fp = extractFingerprint
    expect(diffFingerprints(fp(a), fp(rowEdit))).toEqual({ graph: false, tree: false })
    expect(diffFingerprints(fp(a), fp(iconEdit))).toEqual({ graph: false, tree: true })
    expect(diffFingerprints(fp(a), fp(hidden))).toEqual({ graph: false, tree: true })
})

test('presence tracker: a new or removed folder is structural, a rewrite of a listed file is not', () => {
    const t = createPresenceTracker()
    t.seed(['paper.pdf', 'Old Folder'], 1000)
    const born = (ms: number) => ({ exists: true, bornMs: ms })
    const gone = { exists: false, bornMs: 0 }
    expect(t.classify('paper.pdf', born(500))).toBe(false) // rewrite of a boot-time file
    expect(t.classify('paper.pdf', born(500))).toBe(false) // and again
    expect(t.classify('BrandNewFolder', born(2000))).toBe(true) // folder created after boot
    expect(t.classify('BrandNewFolder', born(2000))).toBe(false) // later event on it
    expect(t.classify('Old Folder', gone)).toBe(true) // folder deleted
    expect(t.classify('photo.png', born(2000))).toBe(true) // file created
    expect(t.classify('photo.png', gone)).toBe(true) // file removed
})

test('presence tracker: before the seed lands every event is structural, and the event wins over the walk', () => {
    const t = createPresenceTracker()
    expect(t.classify('early.pdf', { exists: true, bornMs: 900 })).toBe(true)
    expect(t.classify('removed.png', { exists: false, bornMs: 0 })).toBe(true)
    // the walk listed both before the events reached it
    t.seed(['early.pdf', 'removed.png'], 800)
    expect(t.classify('early.pdf', { exists: true, bornMs: 900 })).toBe(false)
    expect(t.classify('removed.png', { exists: true, bornMs: 1500 })).toBe(true)
})

test('presence tracker: a listed file born after the walk began is a create on its first event', () => {
    const t = createPresenceTracker()
    t.seed(['late.pdf', 'same-ms.pdf'], 1000)
    // the walk listed it before its own create event arrived
    expect(t.classify('late.pdf', { exists: true, bornMs: 1001 })).toBe(true)
    expect(t.classify('late.pdf', { exists: true, bornMs: 1001 })).toBe(false)
    // written in the same millisecond the walk began: counts as already there
    expect(t.classify('same-ms.pdf', { exists: true, bornMs: 1000.7 })).toBe(
        false,
    )
})

test('presence tracker: deleting a path never seen individually (child of a moved folder) is structural', () => {
    const t = createPresenceTracker()
    t.seed(['a', 'a/x.pdf'], 1000)
    expect(t.classify('a', { exists: false, bornMs: 0 })).toBe(true)
    expect(t.classify('b', { exists: true, bornMs: 2000 })).toBe(true)
    expect(t.classify('b/x.pdf', { exists: false, bornMs: 0 })).toBe(true)
})
