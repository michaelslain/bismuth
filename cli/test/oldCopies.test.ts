import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { commitVault } from '../../core/src/backup'
import { runCli } from './visibilityLeak'

test('lists, keeps and deletes for the person, and refuses an agent', async () => {
    const vault = makeVault({ '.settings': '', 'a.md': 'the zebra one', 'open.md': 'the heron one' })
    await commitVault(vault, 's1')
    writeFileSync(join(vault, 'a.md'), '---\nvisibility: hidden\n---\nthe zebra two')
    writeFileSync(join(vault, 'open.md'), 'the heron two')
    await commitVault(vault, 's2')
    const run = async (...args: string[]) => runCli(['old-copies', ...args, '--vault', vault], { channel: 'owner' })

    const listed = await run()
    expect(JSON.parse(listed.stdout)).toMatchObject([{ paths: ['a.md'], total: 1, places: [{ place: 'history', copies: 1 }] }])
    for (const channel of ['chat', 'daemon'] as const) {
        const refused = await runCli(['old-copies', 'a.md', '--delete', '--vault', vault], { channel })
        expect(refused.code).not.toBe(0)
        expect(refused.stdout + refused.stderr).not.toContain('zebra')
    }
    for (const args of [['open.md'], ['--delete'], ['gone.md', '--delete'], ['a.md', '--keep', '--delete']]) expect((await run(...args)).code, args.join(' ')).not.toBe(0)
    expect(JSON.parse((await run('a.md', '--keep')).stdout)).toHaveLength(1)
    expect(JSON.parse((await run('a.md', '--delete')).stdout)).toMatchObject({ deleted: 1, left: { total: 0 } })
    expect(JSON.parse((await run()).stdout)).toEqual([])
}, 60_000)
