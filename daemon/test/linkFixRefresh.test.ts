import { describe, expect, test } from 'bun:test'
import { LINK_REFRESH_ARGS, refreshLinkFixes } from '../src/daemon/linkFixRefresh'
import { refreshSummaries } from '../src/daemon/summaryRefresh'

describe('refreshLinkFixes', () => {
    test('runs the CLI for the vault with the shown-only, fast, 20-problem flags', async () => {
        const calls: string[][] = []
        const r = await refreshLinkFixes('/v', {
            cli: () => '/bin/bismuth',
            exec: async (file, args) => {
                calls.push([file, ...args])
                return { stdout: '{"suggested":3,"failed":0}\n' }
            },
        })
        expect(r).toBe('{"suggested":3,"failed":0}')
        expect(calls).toEqual([['/bin/bismuth', ...LINK_REFRESH_ARGS, '--vault', '/v']])
        expect(LINK_REFRESH_ARGS).toEqual(['links', 'suggest', '--if-shown', '--fast', '--limit', '20', '--json'])
    })

    test('no CLI installed, or one already running: nothing runs', async () => {
        expect(await refreshLinkFixes('/v', { cli: () => undefined, exec: async () => ({ stdout: 'x' }) })).toBeNull()
        let release!: () => void
        const gate = new Promise<void>(r => (release = r))
        const exec = async () => {
            await gate
            return { stdout: 'done' }
        }
        const first = refreshLinkFixes('/w', { cli: () => '/bin/bismuth', exec })
        expect(await refreshLinkFixes('/w', { cli: () => '/bin/bismuth', exec })).toBeNull()
        release()
        expect(await first).toBe('done')
    })
})

describe('refreshSummaries chains the link fixes', () => {
    const cli = () => '/bin/bismuth'

    test('both run, summaries first', async () => {
        const order: string[] = []
        const r = await refreshSummaries('/x', {
            cli,
            exec: async (_f, args) => {
                order.push(args[0]!)
                return { stdout: 's' }
            },
            linkFixes: { cli, exec: async (_f, args) => (order.push(args[0]!), { stdout: 'l' }) },
        })
        expect(r).toBe('s')
        expect(order).toEqual(['summary', 'links'])
    })

    test('a summaries failure does not stop the link fixes, and is still thrown', async () => {
        let linked = 0
        const p = refreshSummaries('/y', {
            cli,
            exec: async () => {
                throw new Error('summaries broke')
            },
            linkFixes: { cli, exec: async () => (linked++, { stdout: 'l' }) },
        })
        await expect(p).rejects.toThrow('summaries broke')
        expect(linked).toBe(1)
    })

    test('a link fixes failure does not fail the summaries', async () => {
        const r = await refreshSummaries('/z', {
            cli,
            exec: async () => ({ stdout: 's' }),
            linkFixes: {
                cli,
                exec: async () => {
                    throw new Error('links broke')
                },
            },
        })
        expect(r).toBe('s')
    })
})
