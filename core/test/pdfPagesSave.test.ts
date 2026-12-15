// core/test/pdfPagesSave.test.ts — a save of a pdf's pages cut short at any step is finished or undone,
// so the ink and transcript never stay in another page order than the pdf.
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { getFileAccess, setFileAccess, type FileAccess } from '../src/fileAccess'
import { rewritePdfPages, type PageSource } from '../src/pdfPages'
import { editCompanion, readStoredTranscript } from '../src/transcribe'
import { SAVE_RECORD } from '../src/fileKinds'
import { deleteEntry, moveEntry } from '../src/files'
import { settleAllPages, settlePagesFor } from '../src/pdfPagesSave'
import { applyPdfHighlightEdits } from '../src/drawing/pdfHighlights'
import { emptyDoc, parseDoc, serializeDoc } from '../src/drawing/model'
import { readTranscript, writeTranscriptPage } from '../src/transcript'
import { createLocalBackend } from '../src/localBackend'
import { createServer } from '../src/server'
import { makeVault, tempDir } from './helpers'
import { ownerFetch } from './support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-pagessave-run-')

const real = await getFileAccess()
afterEach(() => setFileAccess(real))

const note = (texts: string[], own = 'my note') =>
    [
        own,
        '',
        '<!-- bismuth:transcript:start -->',
        ...texts.flatMap((t, i) => [`### Page ${i + 1}`, '', t, '']),
        '<!-- bismuth:transcript:end -->',
        '',
    ].join('\n')
const ink = (ns: number[]) =>
    serializeDoc({ ...emptyDoc(), pages: ns.map(n => ({ strokes: [{ t: 'pen' as const, c: '#000', w: 2, pts: [n, n, 255] }] })) })

async function vaultOf(pages = 3) {
    const vault = makeVault({ 'p.pdf.md': note(['one', 'two', 'three']), 'p.pdf.draw': ink([1, 2, 3]) })
    const doc = await PDFDocument.create()
    for (let i = 1; i <= pages; i++) doc.addPage([100 + i, 200])
    writeFileSync(join(vault, 'p.pdf'), await doc.save())
    return vault
}
/** Page numbers as the pdf, the ink and the transcript have them: all three agree when nothing is torn. */
async function orders(vault: string) {
    const pdf = (await PDFDocument.load(readFileSync(join(vault, 'p.pdf')))).getPages().map(p => Math.round(p.getWidth()) - 100)
    const draw = parseDoc(readFileSync(join(vault, 'p.pdf.draw'), 'utf8')).pages.map(p => p.strokes[0]?.pts[0])
    const words = ['', 'one', 'two', 'three']
    const text = readTranscript(readFileSync(join(vault, 'p.pdf.md'), 'utf8')).map(p => words.indexOf(p.text))
    return { pdf, draw, text }
}
const all = (order: number[]) => ({ pdf: order, draw: order, text: order })
const ORDER: PageSource[] = [{ page: 3 }, { page: 1 }, { page: 2 }]
const DONE = all([3, 1, 2])
const OLD = all([1, 2, 3])
const record = `p.pdf${SAVE_RECORD}`
/** The record as another process, still running, would have written it. */
const givenTo = (vault: string, pid: number) =>
    writeFileSync(join(vault, record), JSON.stringify({ ...JSON.parse(readFileSync(join(vault, record), 'utf8')), by: pid }))

/** The process dies at its `at`-th write or delete: that one and every later one never happens. */
function dieAt(at: number): { steps: () => number } {
    let n = 0
    const step = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
        async (...a: A) => {
            if (++n >= at) throw new Error('killed')
            return fn(...a)
        }
    setFileAccess({ ...real, writeNote: step(real.writeNote), writeBinary: step(real.writeBinary), createBinary: step(real.createBinary!), removeFile: step(real.removeFile) } as FileAccess)
    return { steps: () => n }
}

describe('a save cut short', () => {
    test('at every step, the next read finds the pdf, ink and transcript in one order', async () => {
        const whole = await vaultOf()
        const count = dieAt(Infinity)
        await rewritePdfPages(whole, 'p.pdf', ORDER)
        expect(await orders(whole)).toEqual(DONE)
        expect(readdirSync(whole).filter(f => f.includes(SAVE_RECORD))).toEqual([])
        const steps = count.steps()
        expect(steps).toBe(5)
        const ends: string[] = []
        for (let at = 1; at <= steps; at++) {
            const vault = await vaultOf()
            dieAt(at)
            await rewritePdfPages(vault, 'p.pdf', ORDER).catch(() => {})
            setFileAccess(real)
            await settlePagesFor(real, vault, 'p.pdf.draw')
            const got = await orders(vault)
            expect([JSON.stringify(OLD), JSON.stringify(DONE)]).toContain(JSON.stringify(got))
            expect(existsSync(join(vault, record))).toBe(false)
            ends.push(got.pdf[0] === 3 ? 'done' : 'old')
        }
        // undone until the pdf itself was replaced, finished from then on
        expect(ends).toEqual(['old', 'old', 'done', 'done', 'done'])
    })

    /** Killed right after the pdf was replaced. */
    async function torn() {
        const vault = await vaultOf()
        dieAt(3)
        const e = await rewritePdfPages(vault, 'p.pdf', ORDER).catch(e => e)
        setFileAccess(real)
        expect(e).toMatchObject({ code: 'PAGES_HALF_SAVED' })
        expect(await orders(vault)).toEqual({ ...OLD, pdf: [3, 1, 2] })
        return vault
    }

    test('a record that cannot be removed for a moment does not fail the save', async () => {
        const vault = await vaultOf()
        let held = true
        const busy = async (root: string, rel: string) => {
            if (held && rel === record) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
            return real.removeFile(root, rel)
        }
        setFileAccess({ ...real, removeFile: busy } as FileAccess)
        const saved = await rewritePdfPages(vault, 'p.pdf', ORDER)
        expect(saved.pages).toBe(3)
        expect(existsSync(join(vault, record))).toBe(true)
        expect(await orders(vault)).toEqual(DONE)
        held = false
        await settlePagesFor(await getFileAccess(), vault, 'p.pdf')
        expect(existsSync(join(vault, record))).toBe(false)
        expect(await orders(vault)).toEqual(DONE)
    })

    test('a rewrite settles it before it remaps again', async () => {
        const vault = await torn()
        await rewritePdfPages(vault, 'p.pdf', [{ page: 2 }, { page: 3 }, { page: 1 }])
        expect(await orders(vault)).toEqual(all([1, 2, 3]))
    })

    test('a highlight written into the pdf since does not hide which save it was', async () => {
        const vault = await torn()
        const bytes = new Uint8Array(readFileSync(join(vault, 'p.pdf')))
        const marked = await applyPdfHighlightEdits(bytes, {
            add: [{ page: 0, highlight: { id: 'h1', c: '#ffee00', rects: [{ x: 10, y: 10, w: 30, h: 10 }] } }],
            remove: [],
        })
        writeFileSync(join(vault, 'p.pdf'), marked)
        await settlePagesFor(real, vault, 'p.pdf')
        expect(await orders(vault)).toEqual(DONE)
    })

    test('a side file changed since is left alone, the other still follows', async () => {
        const vault = await torn()
        const edited = note(['one', 'two', 'and three'])
        writeFileSync(join(vault, 'p.pdf.md'), edited)
        await settlePagesFor(real, vault, 'p.pdf.draw')
        expect(readFileSync(join(vault, 'p.pdf.md'), 'utf8')).toBe(edited)
        expect((await orders(vault)).draw).toEqual([3, 1, 2])
    })

    test('words and properties written into the companion note since do not keep its transcript behind', async () => {
        const vault = await torn()
        writeFileSync(join(vault, 'p.pdf.md'), note(['one', 'two', 'three'], 'written after the crash'))
        await settlePagesFor(real, vault, 'p.pdf.md')
        expect(await orders(vault)).toEqual(DONE)
        expect(readFileSync(join(vault, 'p.pdf.md'), 'utf8')).toContain('written after the crash')
    })

    test('a transcript edit made before anything read the files lands on the moved pages', async () => {
        const vault = await torn()
        await editCompanion(vault, 'p.pdf', () => writeTranscriptPage(vault, 'p.pdf.md', 1, 'by hand', 'pdf'))
        expect(readTranscript(readFileSync(join(vault, 'p.pdf.md'), 'utf8')).map(p => p.text)).toEqual(['by hand', 'one', 'two'])
        expect((await orders(vault)).draw).toEqual([3, 1, 2])
    })

    test('ink written over the api before anything read the files does not strand the transcript', async () => {
        const vault = await torn()
        await createLocalBackend({ vault }).dispatch('PUT', '/file', { path: 'p.pdf.draw', contents: ink([3, 1, 2]) })
        expect(await orders(vault)).toEqual(DONE)
    })

    test('a pdf renamed, or trashed and put back, before anything read it is finished there', async () => {
        const vault = await torn()
        await moveEntry(vault, 'p.pdf', 'sub/q.pdf')
        const { trashPath } = deleteEntry(vault, 'sub/q.pdf')
        await moveEntry(vault, trashPath, 'p.pdf')
        expect(existsSync(join(vault, record))).toBe(true)
        await settlePagesFor(real, vault, 'p.pdf')
        expect(await orders(vault)).toEqual(DONE)
    })

    test('a save that stalled until another process dropped its record writes nothing', async () => {
        const vault = await vaultOf()
        setFileAccess({
            ...real,
            createBinary: async (root, rel, bytes) => {
                const made = await real.createBinary!(root, rel, bytes)
                await real.removeFile(root, rel)
                return made
            },
        })
        expect(await rewritePdfPages(vault, 'p.pdf', ORDER).catch(e => e)).toMatchObject({ code: 'PAGES_BUSY' })
        setFileAccess(real)
        expect(await orders(vault)).toEqual(OLD)
    })

    test('a record dropped while the pdf was being written still leaves the ink and transcript moved', async () => {
        const vault = await vaultOf()
        setFileAccess({
            ...real,
            writeBinary: async (root, rel, bytes) => {
                if (rel === 'p.pdf') await real.removeFile(root, record)
                await real.writeBinary(root, rel, bytes)
            },
        })
        await rewritePdfPages(vault, 'p.pdf', ORDER)
        setFileAccess(real)
        expect(await orders(vault)).toEqual(DONE)
    })

    test('a pdf replaced by another one since keeps its ink and transcript as they are', async () => {
        const vault = await torn()
        const doc = await PDFDocument.create()
        doc.addPage([300, 300])
        writeFileSync(join(vault, 'p.pdf'), await doc.save())
        await settlePagesFor(real, vault, 'p.pdf.draw')
        expect(readFileSync(join(vault, 'p.pdf.draw'), 'utf8')).toBe(ink([1, 2, 3]))
        expect(existsSync(join(vault, record))).toBe(false)
    })

    test('a pdf that cannot be read for now keeps the record for the next reader', async () => {
        const vault = await torn()
        const locked = { ...real, readBinary: async () => Promise.reject(Object.assign(new Error('busy'), { code: 'EIO' })) } as FileAccess
        await settlePagesFor(locked, vault, 'p.pdf.draw')
        expect(existsSync(join(vault, record))).toBe(true)
        await settlePagesFor(real, vault, 'p.pdf.draw')
        expect(await orders(vault)).toEqual(DONE)
    })

    test('a record that cannot be read is removed and nothing else is touched', async () => {
        for (const text of ['', '{"was":', '{"was":{"bytes":"a"},"now":{"bytes":"b"},"marks":[-1],"sources":[],"draw":null,"note":null}']) {
            const vault = await vaultOf()
            writeFileSync(join(vault, record), text)
            await settlePagesFor(real, vault, 'p.pdf')
            expect(await orders(vault)).toEqual(OLD)
            expect(existsSync(join(vault, record))).toBe(false)
        }
    })

    test('a save another running process is making is left to it, and a second one is refused', async () => {
        const vault = await torn()
        const other = Bun.spawn(['/bin/sleep', '60'])
        givenTo(vault, other.pid)
        const e = await rewritePdfPages(vault, 'p.pdf', ORDER).catch(e => e)
        expect(e).toMatchObject({ code: 'PAGES_BUSY' })
        expect(existsSync(join(vault, record))).toBe(true)
        expect(await orders(vault)).toEqual({ ...OLD, pdf: [3, 1, 2] })
        // it dies: whoever comes next finishes its save
        other.kill()
        await other.exited
        await settleAllPages(real, vault)
        expect(existsSync(join(vault, record))).toBe(false)
        expect(await orders(vault)).toEqual(DONE)
    }, 15_000)

    test('the iPad backend finishes it when the ink is read', async () => {
        const vault = await torn()
        const text = (await createLocalBackend({ vault }).dispatch('GET', `/file?path=${encodeURIComponent('p.pdf.draw')}`)) as string
        expect(parseDoc(text).pages.map(p => p.strokes[0]?.pts[0])).toEqual([3, 1, 2])
        expect(await orders(vault)).toEqual(DONE)
    })

    test('a starting server finishes it', async () => {
        const vault = await torn()
        const server = createServer({ vault, port: 0 })
        try {
            for (let i = 0; i < 200 && existsSync(join(vault, record)); i++) await Bun.sleep(20)
            expect(await orders(vault)).toEqual(DONE)
        } finally {
            server.stop(true)
        }
    })
})

describe('a save running', () => {
    test('ink saved while the pdf is being written moves with its page', async () => {
        const vault = await vaultOf()
        let wrote = false
        setFileAccess({
            ...real,
            writeBinary: async (root, rel, bytes) => {
                await real.writeBinary(root, rel, bytes)
                if (rel !== 'p.pdf' || wrote) return
                wrote = true
                writeFileSync(join(vault, 'p.pdf.draw'), ink([10, 20, 30]))
            },
        })
        await rewritePdfPages(vault, 'p.pdf', ORDER)
        expect((await orders(vault)).draw).toEqual([30, 10, 20])
    })

    test('several processes saving one pdf at once leave it, its ink and its transcript in one order', async () => {
        const cli = join(import.meta.dir, '../../cli/src/index.ts')
        for (let round = 0; round < 4; round++) {
            const vault = await vaultOf()
            writeFileSync(join(vault, '.settings'), '')
            const runs = [1, 2, 3].map(() =>
                Bun.spawn([process.execPath, cli, 'pdf', 'pages', 'p.pdf', '--order', '3,1,2', '--vault', vault], { stdout: 'ignore', stderr: 'ignore' }),
            )
            const codes = await Promise.all(runs.map(r => r.exited))
            expect(codes).toContain(0)
            const got = await orders(vault)
            expect(got).toEqual(all(got.pdf))
            expect(existsSync(join(vault, record))).toBe(false)
        }
    }, 60_000)

    test('two saves of one pdf run one after the other', async () => {
        const vault = await vaultOf()
        await Promise.all([rewritePdfPages(vault, 'p.pdf', ORDER), rewritePdfPages(vault, 'p.pdf', ORDER)])
        expect(await orders(vault)).toEqual(all([2, 3, 1]))
    })

    test('ink checked against the old file is refused once the pages have moved', async () => {
        const vault = await vaultOf()
        const server = createServer({ vault, port: 0 })
        try {
            const put = (contents: string) =>
                ownerFetch(`http://localhost:${server.port}/file`, { method: 'PUT', body: JSON.stringify({ path: 'p.pdf.draw', contents, baseText: ink([1, 2, 3]) }) })
            let late: Promise<Response> | undefined
            setFileAccess({
                ...real,
                writeBinary: async (root, rel, bytes) => {
                    await real.writeBinary(root, rel, bytes)
                    if (rel !== 'p.pdf') return
                    late = put(ink([10, 2, 3]))
                    await Bun.sleep(50)
                },
            })
            await rewritePdfPages(vault, 'p.pdf', ORDER)
            expect((await late!).status).toBe(409)
            expect(await orders(vault)).toEqual(DONE)
        } finally {
            server.stop(true)
        }
    })

    /** The save of `ORDER`, with `late` started right after the pdf itself was replaced. */
    async function saveWith(vault: string, late: () => Promise<unknown>) {
        let got: Promise<unknown> | undefined
        setFileAccess({
            ...real,
            writeBinary: async (root, rel, bytes) => {
                await real.writeBinary(root, rel, bytes)
                if (rel !== 'p.pdf' || got) return
                got = late().catch(e => e)
                await Bun.sleep(20)
            },
        })
        await rewritePdfPages(vault, 'p.pdf', ORDER)
        return got
    }

    test('a highlight that waited behind it names other pages, so it is refused', async () => {
        const vault = await vaultOf()
        const backend = createLocalBackend({ vault })
        const edits = { add: [{ page: 0, highlight: { id: 'h1', c: '#ffee00', rects: [{ x: 10, y: 10, w: 30, h: 10 }] } }], remove: [] }
        const mark = () => backend.dispatch('POST', '/pdf/highlights', { path: 'p.pdf', edits, arranged: null })
        expect(await saveWith(vault, mark)).toMatchObject({ code: 'PDF_CHANGED' })
        // sent after the save is done, it names the old pages just the same
        expect(await mark().catch(e => e)).toMatchObject({ code: 'PDF_CHANGED' })
        const { arranged } = parseDoc(readFileSync(join(vault, 'p.pdf.draw'), 'utf8'))
        expect(await backend.dispatch('POST', '/pdf/highlights', { path: 'p.pdf', edits, arranged })).toMatchObject({ ok: true })
    })

    const edits = { page: { page: 1, text: 'typed' }, mark: { page: 1, add: ['one'] }, check: { page: 1, line: 'one' } }
    test('an edit of a transcript page made on the older order is refused, and nothing is written', async () => {
        for (const [route, edit] of Object.entries(edits)) {
            const vault = await vaultOf()
            const backend = createLocalBackend({ vault })
            const order = async () => ((await backend.dispatch('GET', '/transcript?file=p.pdf')) as { arranged: string | null }).arranged
            expect(await order()).toBeNull()
            const send = (arranged?: string | null) => backend.dispatch('POST', `/transcript/${route}`, { file: 'p.pdf', ...edit, arranged }).catch(e => e)
            // sent while the pages are being saved, and again once they are
            expect(await saveWith(vault, () => send(null))).toMatchObject({ code: 'PDF_CHANGED' })
            expect(await send(null)).toMatchObject({ code: 'PDF_CHANGED', statusCode: 409 })
            expect(await orders(vault)).toEqual(DONE)
            expect(await send(await order())).toMatchObject({ ok: true })
            // a caller that names no order is not checked
            expect(await send()).toMatchObject({ ok: true })
        }
    })

    test('over http too', async () => {
        const vault = await vaultOf()
        const server = createServer({ vault, port: 0 })
        try {
            const at = `http://localhost:${server.port}`
            const { arranged } = await (await ownerFetch(`${at}/transcript?file=p.pdf`)).json()
            expect(arranged).toBeNull()
            await rewritePdfPages(vault, 'p.pdf', ORDER)
            for (const [route, edit] of Object.entries(edits)) {
                const res = await ownerFetch(`${at}/transcript/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file: 'p.pdf', ...edit, arranged }) })
                expect(res.status).toBe(409)
                expect(await res.text()).toContain('were rearranged')
            }
            expect(await orders(vault)).toEqual(DONE)
        } finally {
            server.stop(true)
        }
    })

    test('a transcript read while the pages are being saved never names a newer order than its text', async () => {
        const vault = await vaultOf()
        let read = false
        let saved: Promise<unknown> | undefined
        setFileAccess({
            ...real,
            // the save begins right after the reader found none running
            statNote: async (root, rel) => {
                const stat = await real.statNote(root, rel)
                if (rel !== record || read) return stat
                read = true
                const ink = new Promise<void>(done => setFileAccess({
                    ...real,
                    writeBinary: async (r, p, bytes) => {
                        await real.writeBinary(r, p, bytes)
                        if (p === 'p.pdf.draw') {
                            done()
                            await Bun.sleep(40)
                        }
                    },
                }))
                saved = rewritePdfPages(vault, 'p.pdf', ORDER)
                await ink
                return stat
            },
        })
        const got = await readStoredTranscript(vault, 'p.pdf')
        await saved
        expect(got.arranged).not.toBeNull()
        expect(got.pages.map(p => p.text)).toEqual(['three', 'one', 'two'])
    })

    test('on the ipad, ink checked against the old file comes back as a conflict', async () => {
        const vault = await vaultOf()
        const backend = createLocalBackend({ vault })
        const put = (contents: string, baseText: string) => backend.dispatch('PUT', '/file', { path: 'p.pdf.draw', contents, baseText })
        const late = (await saveWith(vault, () => put(ink([10, 2, 3]), ink([1, 2, 3])))) as { conflict: true; current: string }
        expect(late.conflict).toBe(true)
        expect(await orders(vault)).toEqual(DONE)
        expect(await put(ink([7]), late.current)).toBe('ok')
        expect(await backend.dispatch('PUT', '/file', { path: 'new.md', contents: 'x', baseText: '' })).toBe('ok')
    })

    test('every rearrangement marks the ink, with or without any, and adding pages does not', async () => {
        const vault = await vaultOf()
        const arranged = () => (existsSync(join(vault, 'p.pdf.draw')) ? parseDoc(readFileSync(join(vault, 'p.pdf.draw'), 'utf8')).arranged : undefined)
        for (const before of [ink([1]), null]) {
            if (before) writeFileSync(join(vault, 'p.pdf.draw'), before)
            else rmSync(join(vault, 'p.pdf.draw'))
            await rewritePdfPages(vault, 'p.pdf', [{ page: 1 }, { page: 2 }, { page: 3 }, { blank: true }])
            expect(arranged()).toBeUndefined()
            // swapping blank pages leaves the pdf looking the same
            const seen = new Set([arranged()])
            for (let i = 0; i < 2; i++) {
                await rewritePdfPages(vault, 'p.pdf', [{ page: 1 }, { page: 3 }, { page: 2 }])
                seen.add(arranged())
            }
            await rewritePdfPages(vault, 'p.pdf', [{ page: 1 }, { page: 2 }, { blank: true }])
            seen.add(arranged())
            expect(seen.size).toBe(4)
        }
    })

    test('a reader waits for it instead of reading the files half moved', async () => {
        const vault = await vaultOf()
        let read: Promise<void> | undefined
        let seen: unknown
        setFileAccess({
            ...real,
            writeBinary: async (root, rel, bytes) => {
                await real.writeBinary(root, rel, bytes)
                if (rel === 'p.pdf') read = settlePagesFor(real, vault, 'p.pdf.draw').then(async () => void (seen = await orders(vault)))
            },
        })
        await rewritePdfPages(vault, 'p.pdf', ORDER)
        await read
        expect(seen).toEqual(DONE)
    })
})
