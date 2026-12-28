// Calendars side by side over the real BaseView, and calendars left open past midnight.
import { beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'

let got: Record<string, any>

beforeAll(async () => {
    const run = Bun.spawn(
        [process.execPath, '--conditions=browser', join(import.meta.dir, '_calendarPanes.ts')],
        { cwd: join(import.meta.dir, '..', '..'), stdout: 'pipe', stderr: 'pipe' },
    )
    const [stdout, stderr] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()])
    const line = stdout.split('\n').find(l => l.startsWith('RESULT '))
    if (!line) throw new Error(stderr)
    got = JSON.parse(line.slice(7))
}, 300_000)

test('each pane shows its own events, and opens one dialog that saves to its base', () => {
    expect(got.two).toEqual({
        shown: { a: ['alpha'], b: ['beta'] },
        gear: 1,
        categories: 1,
        add: 1,
        day: 1,
        writes: ['b.md'],
        after: { a: ['alpha'], b: ['gamma', 'beta'] },
    })
})

test('a drag draws its ghost in its own pane only', () => {
    expect(got.drag).toEqual({ a: 1, b: 0 })
})

test('two panes on one base open one dialog', () => {
    expect(got.one).toEqual({ day: 1, gear: 1 })
})

test('past midnight the today marker and an overdue task move without a remount', () => {
    expect(got.midnight).toEqual({
        before: { month: ['10'], week: ['10'], strip: ['10'], tasks: ['10'], task: ['2026-03-10 on time'] },
        after: { month: ['11'], week: ['11'], strip: ['11'], tasks: ['11'], task: ['2026-03-11 late'] },
    })
})

test('a tasks calendar asks for the file tree only once its settings open', () => {
    expect(got.tree).toEqual({ mount: 0, gear: 1, asked: true })
})
