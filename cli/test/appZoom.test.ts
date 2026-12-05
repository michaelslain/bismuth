import { expect } from 'bun:test'
import { isolateCliEnv, mockUiControlServer, test } from './cliHarness'

isolateCliEnv()

const runApp = (...rest: string[]) =>
    Bun.spawn(['bun', 'run', 'cli/src/index.ts', 'app', ...rest], {
        stdout: 'pipe',
        stderr: 'pipe',
    })

test('`bismuth app zoom` dispatches zoom-pane with the op its flag names', async () => {
    const state = {
        path: 'a.pdf',
        kind: 'pdf',
        page: 3,
        pageCount: 9,
        zoom: 1.5,
        mode: 'scroll',
    }
    const mock = mockUiControlServer({ ok: true, result: state })
    try {
        const cases: [string[], unknown][] = [
            [['--to', '150'], { to: 1.5 }],
            [['--to', '50%'], { to: 0.5 }],
            [['--in'], { by: 1.2 }],
            [['--out'], { by: 1 / 1.2 }],
            [['--fit'], { fit: true }],
            [['t1', '--pane', 'l1', '--in'], { by: 1.2 }],
            [[], undefined],
        ]
        for (const [flags] of cases) {
            const proc = runApp('zoom', ...flags, '--api', mock.url)
            expect(await proc.exited).toBe(0)
        }
        expect(mock.calls.map(c => c.action)).toEqual(
            cases.map(() => 'zoom-pane'),
        )
        cases.forEach(([, op], i) => expect(mock.calls[i].args.op).toEqual(op))
        expect(mock.calls[5].args).toMatchObject({ tabId: 't1', leafId: 'l1' })
        const proc = runApp('zoom', '--api', mock.url)
        expect(await proc.exited).toBe(0)
        expect(JSON.parse(await new Response(proc.stdout).text())).toEqual(
            state,
        )
    } finally {
        mock.stop()
    }
})

test('`bismuth app zoom` rejects a bad or doubled motion flag before reaching the network', async () => {
    for (const flags of [
        ['--to', 'big'],
        ['--to', '0'],
        ['--to', '-20'],
        ['--in', '--out'],
        ['--fit', '--to', '100'],
    ]) {
        const proc = runApp('zoom', ...flags, '--api', 'http://localhost:1')
        expect(await proc.exited).not.toBe(0)
        expect(await new Response(proc.stderr).text()).not.toContain(
            'could not reach',
        )
    }
})
