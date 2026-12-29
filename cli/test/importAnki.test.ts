// End to end: `bismuth import anki` spawned like a user would, over a package Anki itself wrote
// (core/test/ankiImport/fixtures/fsrs-latest.apkg) and over small packages the test builds.
import { expect, test as bunTest } from 'bun:test'
import { chmodSync, existsSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { unzipSync, zipSync } from '../../core/node_modules/fflate'
import { buildApkg } from '../../core/test/ankiImport/buildApkg'
import { isolateCliEnv, onSmallDisk, spawnCli, test } from './cliHarness'

isolateCliEnv()

const FIXTURE = join(import.meta.dir, '..', '..', 'core', 'test', 'ankiImport', 'fixtures', 'fsrs-latest.apkg')

function vault(settings = ''): string {
    const dir = mkdtempSync(join(tmpdir(), 'bismuth-anki-test-'))
    writeFileSync(join(dir, '.settings'), settings)
    return dir
}
const run = (v: string, ...args: string[]) => spawnCli(['import', 'anki', ...args, '--vault', v])
const files = (root: string, dir = ''): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true })
        .flatMap(e => {
            const rel = dir ? `${dir}/${e.name}` : e.name
            return e.isDirectory() ? files(root, rel) : [rel]
        })
        .filter(f => f !== '.settings')
        .sort()
const lines = (root: string, rel: string) =>
    readFileSync(join(root, rel), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))

const basic = {
    id: 10,
    name: 'Basic',
    kind: 'standard' as const,
    fields: ['Front', 'Back'],
    templates: [{ name: 'Card 1', front: '{{Front}}', back: '{{FrontSide}}<hr id=answer>{{Back}}' }],
}
const newCard = (id: number, did = 1) => ({ id, nid: id, did, ord: 0, type: 0, queue: 0, due: id, ivl: 0, factor: 0 })
function tiny(fields: string[][], media: Record<string, Uint8Array> = {}, decks = [{ id: 1, name: 'Deck' }]): string {
    const path = join(mkdtempSync(join(tmpdir(), 'bismuth-anki-pkg-')), 'tiny.apkg')
    writeFileSync(
        path,
        buildApkg({
            format: 'anki2',
            decks,
            notetypes: [basic],
            notes: fields.map((f, i) => ({ id: i + 1, notetypeId: 10, fields: f, tags: [] })),
            cards: fields.map((_, i) => newCard(i + 1)),
            media,
        }),
    )
    return path
}

test('imports a real package: decks as folders, schedules, embeds and media on disk', async () => {
    const v = vault()
    const r = await run(v, FIXTURE)
    expect(r.code, r.err).toBe(0)
    const out = JSON.parse(r.out)
    expect(out).toMatchObject({
        into: 'Anki',
        cards: 11,
        reviews: 25,
        media: { copied: 2, reused: 0, missing: [] },
        skipped: {},
    })
    expect(out.decks.map((d: any) => d.path).sort()).toEqual([
        'Anki/Biology.base.jsonl',
        'Anki/Math.base.jsonl',
        'Anki/Spanish.base.jsonl',
        'Anki/Spanish/Verbs (suspended).base.jsonl',
        'Anki/Spanish/Verbs.base.jsonl',
    ])
    expect(files(v)).toEqual([
        'Anki/Biology.base.jsonl',
        'Anki/Math.base.jsonl',
        'Anki/Spanish.base.jsonl',
        'Anki/Spanish/Verbs (suspended).base.jsonl',
        'Anki/Spanish/Verbs.base.jsonl',
        'attachments/cat pic.png',
        'attachments/hola.wav',
    ])
    const verbs = lines(v, 'Anki/Spanish/Verbs.base.jsonl')
    expect(verbs[0]).toEqual({ type: 'base', view: 'flashcards' })
    expect(verbs[1]).toMatchObject({
        front: 'hola **amigo**',
        back: 'hello\nfriend',
        due: '2026-12-25',
        interval: 30,
        ease: 230,
        dueStability: 30.5,
        dueDifficulty: 5.4,
        tags: ['greet', 'lesson::1'],
    })
    expect(verbs[1].dueReviews.split(' ')).toHaveLength(9)
    const suspended = lines(v, 'Anki/Spanish/Verbs (suspended).base.jsonl')
    expect(suspended).toHaveLength(2)
    expect(suspended[1].front).toBe('suspendido')
    expect(lines(v, 'Anki/Spanish.base.jsonl')[1]).toMatchObject({
        front: '![[attachments/cat pic.png]] what is it?',
        back: 'gato ![[attachments/hola.wav]]',
    })
    const text = files(v)
        .filter(f => f.endsWith('.jsonl'))
        .map(f => readFileSync(join(v, f), 'utf8'))
        .join('\n')
    expect(text).not.toMatch(/<[a-z]+[ >]|\{\{c\d/)
})

test('--dry-run prints the same summary and writes nothing; a second import is a no-op', async () => {
    const v = vault()
    const dry = await run(v, FIXTURE, '--dry-run')
    expect(dry.code, dry.err).toBe(0)
    expect(files(v)).toEqual([])
    const first = await run(v, FIXTURE)
    expect(JSON.parse(first.out)).toEqual(JSON.parse(dry.out))
    const before = files(v).map(f => readFileSync(join(v, f), 'utf8'))
    const again = await run(v, FIXTURE)
    expect(again.code, again.err).toBe(0)
    expect(JSON.parse(again.out).media).toMatchObject({ copied: 0, reused: 2 })
    expect(files(v).map(f => readFileSync(join(v, f), 'utf8'))).toEqual(before)
})

test('--into picks the folder; attachments.folder is honoured', async () => {
    const v = vault('attachments:\n  folder: media/anki\n')
    const r = await run(v, FIXTURE, '--into', 'Decks/Imported')
    expect(r.code, r.err).toBe(0)
    expect(files(v)).toContain('Decks/Imported/Spanish.base.jsonl')
    expect(files(v)).toContain('media/anki/hola.wav')
    expect(lines(v, 'Decks/Imported/Spanish.base.jsonl')[1].back).toBe('gato ![[media/anki/hola.wav]]')
})

test('refuses --into that leaves the vault', async () => {
    const v = vault()
    for (const into of ['../out', '/tmp/x', 'a/../../b', '.hidden']) {
        const r = await run(v, FIXTURE, '--into', into)
        expect(r.code).toBe(1)
        expect(r.err).toContain('--into')
    }
    expect(files(v)).toEqual([])
})

test('an existing base with different content refuses the whole import before any write', async () => {
    const v = vault()
    mkdirSync(join(v, 'Anki/Spanish'), { recursive: true })
    writeFileSync(join(v, 'Anki/Spanish/Verbs.base.jsonl'), 'mine\n')
    const r = await run(v, FIXTURE)
    expect(r.code).toBe(1)
    expect(r.err).toContain('Anki/Spanish/Verbs.base.jsonl')
    expect(r.err).toContain('--into')
    expect(files(v)).toEqual(['Anki/Spanish/Verbs.base.jsonl'])
    expect(readFileSync(join(v, 'Anki/Spanish/Verbs.base.jsonl'), 'utf8')).toBe('mine\n')
})

test('an existing attachment with other bytes is kept and the new file is numbered', async () => {
    const v = vault()
    mkdirSync(join(v, 'attachments'))
    writeFileSync(join(v, 'attachments/hola.wav'), 'not the same')
    const r = await run(v, FIXTURE)
    expect(r.code, r.err).toBe(0)
    expect(readFileSync(join(v, 'attachments/hola.wav'), 'utf8')).toBe('not the same')
    expect(files(v)).toContain('attachments/hola 2.wav')
    expect(lines(v, 'Anki/Spanish.base.jsonl')[1].back).toBe('gato ![[attachments/hola 2.wav]]')
})

test('an existing attachment with the same bytes is reused, not copied again', async () => {
    const v = vault()
    await run(v, FIXTURE)
    const again = await run(v, FIXTURE, '--into', 'Second')
    expect(JSON.parse(again.out).media).toMatchObject({ copied: 0, reused: 2 })
    expect(files(v).filter(f => f.startsWith('attachments/'))).toEqual(['attachments/cat pic.png', 'attachments/hola.wav'])
})

test('a rerun after a stop halfway finishes the job', async () => {
    const v = vault()
    await run(v, FIXTURE)
    const { rmSync } = await import('node:fs')
    rmSync(join(v, 'Anki/Math.base.jsonl'))
    rmSync(join(v, 'attachments/hola.wav'))
    const r = await run(v, FIXTURE)
    expect(r.code, r.err).toBe(0)
    expect(files(v)).toHaveLength(7)
    expect(JSON.parse(r.out).media).toMatchObject({ copied: 1, reused: 1 })
})

test('a write that fails partway removes everything this run created', async () => {
    if (process.getuid?.() === 0 || process.platform === 'win32') return // folder permissions stop no write there
    const v = vault()
    // Media and the first base land, then the write into the unwritable Anki/Locked folder fails.
    mkdirSync(join(v, 'Anki'))
    writeFileSync(join(v, 'Anki/keep.txt'), 'x')
    const pkg = join(mkdtempSync(join(tmpdir(), 'bismuth-anki-pkg-')), 'locked.apkg')
    writeFileSync(
        pkg,
        buildApkg({
            format: 'anki2',
            decks: [{ id: 1, name: 'First' }, { id: 2, name: 'Locked::Inner' }],
            notetypes: [basic],
            notes: [
                { id: 1, notetypeId: 10, fields: ['a <img src="p.png">', 'b'], tags: [] },
                { id: 2, notetypeId: 10, fields: ['c', 'd'], tags: [] },
            ],
            cards: [newCard(1, 1), newCard(2, 2)],
            media: { 'p.png': new Uint8Array([1, 2, 3]) },
        }),
    )
    mkdirSync(join(v, 'Anki/Locked'))
    chmodSync(join(v, 'Anki/Locked'), 0o555)
    try {
        const r = await run(v, pkg)
        expect(r.code).toBe(1)
        expect(r.err).toContain('were removed')
        expect(files(v)).toEqual(['Anki/keep.txt'])
        expect(existsSync(join(v, 'attachments'))).toBe(false)
    } finally {
        chmodSync(join(v, 'Anki/Locked'), 0o755)
    }
})

test('names that would break an embed or leave the folder are cleaned in the file and in the card', async () => {
    const v = vault()
    const pkg = tiny(
        [['one <img src="a]b|c#d^e.png">', '[sound:x|y#z.mp3]'], ['<img src="..">', 'two']],
        { 'a]b|c#d^e.png': new Uint8Array([1]), 'x|y#z.mp3': new Uint8Array([2]) },
        [{ id: 1, name: '../../Deck' }],
    )
    const r = await run(v, pkg)
    expect(r.code, r.err).toBe(0)
    const written = files(v)
    expect(written).toEqual(['Anki/_.._Deck.base.jsonl', 'attachments/a_b_c_d_e.png', 'attachments/x_y_z.mp3'].sort())
    const row = lines(v, 'Anki/_.._Deck.base.jsonl')[1]
    expect(row.front).toBe('one ![[attachments/a_b_c_d_e.png]]')
    expect(row.back).toBe('![[attachments/x_y_z.mp3]]')
})

test('missing media is named, and a card is still written', async () => {
    const v = vault()
    const r = await run(v, tiny([['pic <img src="nope.png">', 'x']]))
    expect(r.code, r.err).toBe(0)
    expect(JSON.parse(r.out).media.missing).toEqual(['nope.png'])
})

test('a damaged media file costs the picture, not the cards that use it', async () => {
    const v = vault()
    const path = join(mkdtempSync(join(tmpdir(), 'bismuth-anki-pkg-')), 'damaged.apkg')
    const cards = [1, 2]
    const zip = buildApkg({
        format: 'anki21b',
        decks: [{ id: 1, name: 'Deck' }],
        notetypes: [basic],
        notes: cards.map(id => ({ id, notetypeId: 10, fields: [`pic ${id} <img src="bad.png">`, 'x'], tags: [] })),
        cards: cards.map(id => newCard(id)),
        media: { 'bad.png': new Uint8Array([1, 2, 3]) },
    })
    // entry 0 is the zstd-packed media file: replace it with bytes zstd cannot read
    const entries = unzipSync(zip)
    entries['0'] = new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9])
    writeFileSync(path, zipSync(entries, { level: 0 }))
    const r = await run(v, path)
    expect(r.code, r.err).toBe(0)
    const out = JSON.parse(r.out)
    expect(out.media.missing).toEqual(['bad.png'])
    expect(out.skipped ?? {}).toEqual({})
    const rows = lines(v, 'Anki/Deck.base.jsonl').slice(1)
    expect(rows).toHaveLength(2)
    expect(rows[0].front).toContain('bad.png')
})

test('refusals are one plain line naming the file, exit 1, nothing written', async () => {
    const v = vault()
    const dir = mkdtempSync(join(tmpdir(), 'bismuth-anki-bad-'))
    const notZip = join(dir, 'notes.apkg')
    writeFileSync(notZip, 'hello')
    const noCards = join(dir, 'empty.apkg')
    writeFileSync(noCards, buildApkg({ format: 'anki2', decks: [{ id: 1, name: 'D' }], notetypes: [basic], notes: [], cards: [] }))
    const cases: [string[], string][] = [
        [[], '<file> required'],
        [[join(dir, 'missing.apkg')], 'missing.apkg: file not found'],
        [[dir], `${basename(dir)}: not a file`],
        [[notZip], 'notes.apkg: this is not a zip file'],
        [[noCards], 'empty.apkg: no cards to import'],
    ]
    for (const [args, want] of cases) {
        const r = await run(v, ...args)
        expect(r.code).toBe(1)
        expect(r.err).toContain(want)
        expect(r.err.trim().split('\n')).toHaveLength(1)
        expect(r.out).toBe('')
    }
    expect(files(v)).toEqual([])
})

test('a hidden --into, attachments folder or in-vault source is refused for an agent, allowed for the owner', async () => {
    const hide = 'folderVisibility:\n  Private: hidden\n'
    const agent = (v: string, ...args: string[]) =>
        spawnCli(['import', 'anki', ...args, '--vault', v], { ...process.env, BISMUTH_AGENT_CHANNEL: 'chat' })

    const a = vault(hide)
    const r1 = await agent(a, FIXTURE, '--into', 'Private/Cards')
    expect(r1.code).toBe(1)
    expect(files(a)).toEqual([])

    const b = vault(`${hide}attachments:\n  folder: Private/media\n`)
    const r2 = await agent(b, FIXTURE)
    expect(r2.code).toBe(1)
    expect(files(b)).toEqual([])

    const c = vault(hide)
    mkdirSync(join(c, 'Private'))
    writeFileSync(join(c, 'Private/deck.apkg'), readFileSync(FIXTURE))
    const r3 = await agent(c, join(c, 'Private/deck.apkg'))
    expect(r3.code).toBe(1)
    expect(files(c)).toEqual(['Private/deck.apkg'])

    const owner = await run(vault(hide), FIXTURE, '--into', 'Private/Cards')
    expect(owner.code, owner.err).toBe(0)
})

const cardsOnDisk = (v: string) =>
    files(v)
        .filter(f => f.endsWith('.base.jsonl'))
        .reduce((n, f) => n + lines(v, f).length - 1, 0)

test('decks and media whose names one file system folds together all arrive whole', async () => {
    const v = vault()
    const path = join(mkdtempSync(join(tmpdir(), 'bismuth-anki-pkg-')), 'four.apkg')
    writeFileSync(
        path,
        buildApkg({
            format: 'anki2',
            decks: [
                { id: 1, name: 'Caf\u00e9' },
                { id: 2, name: 'Cafe\u0301' },
                { id: 3, name: 'stra\u00dfe' },
                { id: 4, name: 'STRASSE' },
            ],
            notetypes: [basic],
            notes: ['a', 'b', 'c', 'd'].map((f, i) => ({ id: i + 1, notetypeId: 10, fields: [f, 'x'], tags: [] })),
            cards: [1, 2, 3, 4].map(i => newCard(i, i)),
            media: {},
        }),
    )
    const r = await run(v, path)
    expect(r.code, r.err).toBe(0)
    expect(JSON.parse(r.out).cards).toBe(4)
    expect(files(v)).toHaveLength(4)
    expect(cardsOnDisk(v)).toBe(4)
})

test('media spelled NFC and NFD arrive as two files with the right card each', async () => {
    const v = vault()
    const r = await run(
        v,
        tiny([['<img src="\u00e9.png">', 'x'], ['<img src="e\u0301.png">', 'y']], {
            '\u00e9.png': new Uint8Array([1]),
            'e\u0301.png': new Uint8Array([2]),
        }),
    )
    expect(r.code, r.err).toBe(0)
    const rows = lines(v, 'Anki/Deck.base.jsonl').slice(1)
    expect(rows[0].front).not.toBe(rows[1].front)
    expect(files(v).filter(f => f.startsWith('attachments/'))).toHaveLength(2)
    const bytes = rows.map(x => [...readFileSync(join(v, /\[\[(.+)\]\]/.exec(x.front)![1]))])
    expect(bytes).toEqual([[1], [2]])
})

test('a media file named like a deck base is numbered, not replaced by the base', async () => {
    const v = vault('attachments:\n  folder: Anki\n')
    const r = await run(v, tiny([['<img src="Deck.base.jsonl">', 'x']], { 'Deck.base.jsonl': new Uint8Array([7]) }))
    expect(r.code, r.err).toBe(0)
    expect([...readFileSync(join(v, 'Anki/Deck.base.jsonl'))]).toEqual([7])
    expect(lines(v, 'Anki/Deck 2.base.jsonl')[0]).toMatchObject({ type: 'base' })
    expect(files(v)).toHaveLength(2)
    expect(lines(v, 'Anki/Deck 2.base.jsonl')).toHaveLength(2)
})

test('importing again over a reused media file named like a base is not refused', async () => {
    const v = vault('attachments:\n  folder: Anki\n')
    const pkg = tiny([['<img src="Deck.base.jsonl">', 'x']], { 'Deck.base.jsonl': new Uint8Array([7]) })
    expect((await run(v, pkg)).code).toBe(0)
    const again = await run(v, pkg)
    expect(again.code, again.err).toBe(0)
    expect(JSON.parse(again.out).media).toMatchObject({ copied: 0, reused: 1 })
    expect([...readFileSync(join(v, 'Anki/Deck.base.jsonl'))]).toEqual([7])
})

test('a dangling symlink at a target is left alone and nothing else is written', async () => {
    const v = vault()
    mkdirSync(join(v, 'Anki'))
    symlinkSync(join(v, 'nowhere'), join(v, 'Anki/Deck.base.jsonl'))
    const r = await run(v, tiny([['a', 'b']]))
    expect(r.code).toBe(1)
    expect(existsSync(join(v, 'nowhere'))).toBe(false)
})

test('attachments.folder "." puts media beside the decks, not in the vault root', async () => {
    const v = vault('attachments:\n  folder: .\n')
    const r = await run(v, tiny([['<img src="p.png">', 'x']], { 'p.png': new Uint8Array([1]) }), '--into', 'Cards')
    expect(r.code, r.err).toBe(0)
    expect(files(v)).toEqual(['Cards/Deck.base.jsonl', 'Cards/p.png'])
})

test('a symlink into a hidden folder is refused for an agent', async () => {
    const v = vault('folderVisibility:\n  Private: hidden\nattachments:\n  folder: Link\n')
    mkdirSync(join(v, 'Private'))
    symlinkSync(join(v, 'Private'), join(v, 'Link'))
    const r = await spawnCli(['import', 'anki', tiny([['<img src="a.png">', 'x']], { 'a.png': new Uint8Array([1]) }), '--vault', v], {
        ...process.env,
        BISMUTH_AGENT_CHANNEL: 'chat',
    })
    expect(r.code).toBe(1)
    expect(existsSync(join(v, 'Private/a.png'))).toBe(false)
})

;(process.platform === 'win32' ? bunTest.skip : test)('a full disk leaves nothing behind and says so plainly', async () => {
    const v = vault()
    const pkg = tiny([['a<img src="1.png"><img src="2.png">', 'b']], { '1.png': new Uint8Array(9), '2.png': new Uint8Array(3 << 20) })
    const r = await onSmallDisk(1024, ['anki', pkg, '--vault', v])
    expect(r.code).toBe(1)
    expect(r.stderr).toBe('error: tiny.apkg: import stopped (a file is larger than this disk or this shell allows); the 1 files it had written were removed and nothing else changed\n')
    expect(readdirSync(v)).toEqual(['.settings'])
})

;(process.platform === 'win32' ? bunTest.skip : test)('the import of the app, which works in a thread of its own, takes back what it wrote too', async () => {
    const v = vault()
    const pkg = tiny([['a<img src="1.png"><img src="2.png">', 'b']], { '1.png': new Uint8Array(9), '2.png': new Uint8Array(3 << 20) })
    const code = `import { runAnkiImport } from ${JSON.stringify(join(import.meta.dir, '../../core/src/ankiImportRunner.ts'))}
await runAnkiImport({ file: ${JSON.stringify(pkg)}, vault: ${JSON.stringify(v)} }).then(() => console.log('done'), e => console.log(e.message))`
    const proc = Bun.spawn(['sh', '-c', 'ulimit -f 2048; exec bun -e "$1"', 'sh', code], { stdout: 'pipe', stderr: 'inherit' })
    expect(await new Response(proc.stdout).text()).toContain('the 1 files it had written were removed and nothing else changed')
    expect(await proc.exited).toBe(0)
    expect(files(v)).toEqual([])
}, 30_000)
