import { expect, spyOn, test } from 'bun:test'
import type { VaultContext } from './config.ts'
import { eachVault } from './eachVault.ts'

const vault = (name: string) => ({ name, root: `/vaults/${name}` }) as VaultContext

test('one vault that throws is logged by name, and the vaults after it still run', async () => {
    const spy = spyOn(console, 'error').mockImplementation(() => {})
    const ran: string[] = []
    await eachVault('cron', [vault('a'), vault('broken'), vault('c')], async ctx => {
        if (ctx.name === 'broken') throw new Error('no such folder')
        ran.push(ctx.name)
    })
    expect(ran).toEqual(['a', 'c'])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(String(spy.mock.calls[0]![0])).toContain('[cron broken]')
    spy.mockRestore()
})

test('vaults run one after another', async () => {
    const order: string[] = []
    await eachVault('cron', [vault('a'), vault('b')], async ctx => {
        order.push(`${ctx.name} in`)
        await Promise.resolve()
        order.push(`${ctx.name} out`)
    })
    expect(order).toEqual(['a in', 'a out', 'b in', 'b out'])
})
