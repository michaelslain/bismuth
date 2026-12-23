// The real inbox and daemon views: what moves with the clock while the data stays the same, and what
// a failed request leaves in the reply field.
import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'

let got: Record<string, any>

beforeAll(async () => {
    const run = Bun.spawn(
        [process.execPath, '--conditions=browser', join(import.meta.dir, '_daemonViews.ts')],
        { cwd: join(import.meta.dir, '..', '..'), stdout: 'pipe', stderr: 'pipe' },
    )
    const [stdout, stderr] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()])
    const line = stdout.split('\n').find(l => l.startsWith('RESULT '))
    if (!line) throw new Error(stderr)
    got = JSON.parse(line.slice(7))
}, 120_000)

describe('the clock moves with each poll', () => {
    test('a scheduled page comes due, and an unchanged poll keeps its row', () => {
        expect(got.due).toEqual({
            before: { due: 0, order: ['broken', 'later'] },
            kept: true,
            after: { due: 1, order: ['later', 'broken'] },
        })
    })
    test("an inbox row's age advances", () => {
        expect(got.rowAge).toBe(true)
    })
    test("a cron's age advances", () => {
        expect(got.cronAge).toEqual({ before: true, after: true })
    })
    test("the log's day label turns at midnight, without rebuilding rows before it", () => {
        expect(got.logDay).toEqual({ before: 'today', kept: true, after: 'yesterday' })
    })
    test("a dismissed page's age and a device's advance", () => {
        expect(got.ages).toEqual({
            before: { page: '5m', device: '4m' },
            after: { page: '1h', device: '1h' },
        })
    })
    test('a stuck page offers mark failed while it stays open', () => {
        expect(got.stuck).toEqual({ before: false, after: true })
    })
})

describe('open new pages right away', () => {
    test('nothing old opens, a page another window opened does not open here, a new one does', () => {
        expect(got.arrivals).toMatchObject({ first: [], second: [], third: ['.daemon/pages/mine.md'], kept: 3 })
    })
    test('nothing is looked at before the settings of this vault are read', () => {
        expect(got.arrivals.unread).toEqual({ opened: 0, kept: 0 })
    })
    test('a page answered in another window a moment ago does not open: the inbox is read again first', () => {
        expect(got.arrivals).toMatchObject({ answeredElsewhere: 0, reads: 2 })
    })
    test('a key pressed while the inbox is read again holds the page until the keys rest', () => {
        expect(got.arrivals).toMatchObject({ typed: 0, rested: ['.daemon/pages/typed.md'] })
    })
})

describe('inbox page', () => {
    test('a reply that fails stays in the field, through a changed page, until it is sent', () => {
        expect(got.reply).toEqual({ refused: 'send all three', redrafted: 'send all three', sent: '' })
    })
    test('a failed status fetch warns about no owner and breaks nothing', () => {
        expect(got.noStatus).toEqual({ reply: true, warned: false })
    })
})
