// The commands that make a file by themselves check where it lands as they write it: a script can lead a folder to a
// hidden one after the arguments were checked. Each command runs here as it does once that check has passed.
import { afterAll, afterEach, beforeEach, describe, expect, onTestFinished, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { importAnki } from '../../core/src/ankiImport/run'
import { writeFileAtomicSync } from '../../core/src/atomicWrite'
import { guardLinkedWrites } from '../../core/src/linkedWrite'
import { checkEveryHold } from '../../core/src/noteWriteLock'
import { guardOutsideWrites, unguardOutsideWrites } from '../../core/src/outsideWrite'
import { buildDenyPaths } from '../../core/src/visibility'
import { closedLinks } from '../../core/src/visibilityCliGate'
import { buildApkg } from '../../core/test/ankiImport/buildApkg'
import { makeVault } from '../../core/test/helpers'
import { sweepTempDirs } from '../../core/test/tempDirs'
import { commands as base } from '../src/commands/base'
import { commands as calendar } from '../src/commands/calendar'
import { commands as draw } from '../src/commands/draw'
import { commands as exporter } from '../src/commands/export'
import { commands as file } from '../src/commands/file'
import { commands as note } from '../src/commands/note'
import { writeOut, writingTo } from '../src/writeOut'

afterAll(sweepTempDirs)

let vault: string
beforeEach(() => {
    vault = realpathSync(
        makeVault({
            '.settings': 'folderVisibility:\n  Private: hidden\n',
            'Private/a.md': 'hidden',
            'Open/n.md': 'note',
            'pic.draw': '',
            'Open/old.md': '---\ntype: base\nview: table\n---\n| a |\n| - |\n| 1 |\n',
        }),
    )
    guardOutsideWrites({ vaults: [vault] })
    guardLinkedWrites('chat')
})
afterEach(() => {
    unguardOutsideWrites()
    checkEveryHold(undefined)
})

const v = () => ['--vault', vault]
const makers: [string, string, () => unknown][] = [
    ['base create', 'b.base.jsonl', () => base['base create']!.run(['Open/b', '--view', 'table', '--source', 'notes', ...v()])],
    ['calendar create', 'c.base.jsonl', () => calendar['calendar create']!.run(['Open/c', ...v()])],
    ['note new', 'new.md', () => note['note new']!.run(['Open/new', '--no-template', ...v()])],
    ['mkdir', 'made', () => file.mkdir!.run(['Open/made', ...v()])],
    ['draw render', 'p.png', () => draw.render!.run([join(vault, 'pic.draw'), '--out', join(vault, 'Open/p.png'), ...v()])],
    ['export', 'e.md', () => exporter.export!.run(['Open/n.md', '--to', 'md', '--out', join(vault, 'Open/e.md'), ...v()])],
]

describe.skipIf(process.platform === 'win32')('a command that makes a file', () => {
    for (const [name, made, run] of makers)
        test(`${name} makes it, and makes nothing in a hidden folder a link leads to by then`, async () => {
            await run()
            expect(existsSync(join(vault, 'Open', made))).toBe(true)
            renameSync(join(vault, 'Open'), join(vault, 'Aside'))
            symlinkSync(join(vault, 'Private'), join(vault, 'Open'))
            if (name === 'export') symlinkSync(join(vault, 'Aside'), join(vault, 'From'))
            const again = name === 'export' ? () => exporter.export!.run(['From/n.md', '--to', 'md', '--out', join(vault, 'Open/e.md'), ...v()]) : run
            await expect((async () => again())()).rejects.toThrow('off-limits')
            expect(readdirSync(join(vault, 'Private'))).toEqual(['a.md'])
        }, 30_000)

    test('a path outside the vaults that is led into a hidden folder is refused as well', async () => {
        const away = realpathSync(makeVault({ 'x.md': 'x' }))
        guardOutsideWrites({ vaults: [vault, away] })
        symlinkSync(join(vault, 'Private'), join(away, 'way'))
        await expect(writeOut(join(away, 'way/p.png'), 'x')).rejects.toThrow('off-limits')
        await writeOut(join(away, 'p.png'), 'x')
        expect(readdirSync(join(vault, 'Private'))).toEqual(['a.md'])
        expect(existsSync(join(away, 'p.png'))).toBe(true)
    })

    /** Another vault this machine knows, whose rules cannot be read. */
    function brokenVault(): string {
        const known = process.env.BISMUTH_DAEMON_DIR
        onTestFinished(() => void (known === undefined ? delete process.env.BISMUTH_DAEMON_DIR : (process.env.BISMUTH_DAEMON_DIR = known)))
        const other = realpathSync(makeVault({ '.settings': 'folderVisibility: [', 'Secret/s.md': 's', 'More/m.md': 'm' }))
        process.env.BISMUTH_DAEMON_DIR = realpathSync(makeVault({ 'vaults.json': JSON.stringify([other]) }))
        return other
    }

    test('a link in the vault that appears once it was read is refused where it cannot be told what is hidden, however the vault is spelled', async () => {
        const other = brokenVault()
        const away = realpathSync(makeVault({ 'x.md': 'x' }))
        symlinkSync(away, join(vault, 'first'))
        symlinkSync(vault, join(away, 'alias'))
        for (const [i, dir] of [vault, join(away, 'alias')].entries()) {
            const late = join(dir, `late${i}/p.png`)
            const list = async () => {
                const read = await buildDenyPaths(vault, 'chat')
                symlinkSync(join(other, ['Secret', 'More'][i]!), join(vault, `late${i}`))
                return read
            }
            expect(await closedLinks(vault, [join(vault, 'first/x.md'), late], 'chat', list)).toContain(late)
        }
    })

    test('a path outside the vaults through a link is written while the rules of another vault cannot be read, and refused where it hides the folder', async () => {
        const other = brokenVault()
        const away = realpathSync(makeVault({ 'real/x.md': 'x' }))
        guardOutsideWrites({ vaults: [vault, away] })
        symlinkSync(join(away, 'real'), join(away, 'way'))
        symlinkSync(join(other, 'Secret'), join(away, 'led'))
        await writeOut(join(away, 'way/p.png'), 'x')
        expect(existsSync(join(away, 'real/p.png'))).toBe(true)
        guardOutsideWrites({ vaults: [vault] })
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        onTestFinished(() => void delete process.env.BISMUTH_AGENT_CHANNEL)
        await expect(writeOut(join(away, 'way/q.png'), 'x')).rejects.toThrow('outside')
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Secret: hidden\n')
        await expect(writeOut(join(away, 'led/p.png'), 'x')).rejects.toThrow('off-limits')
        expect(readdirSync(join(other, 'Secret'))).toEqual(['s.md'])
    })

    test('a new file that takes the place of a link needs no yes for where that leads, and is refused where that is hidden', async () => {
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        onTestFinished(() => void delete process.env.BISMUTH_AGENT_CHANNEL)
        const away = realpathSync(makeVault({ 'x.pdf': 'x' }))
        symlinkSync(join(away, 'x.pdf'), join(vault, 'Open/x.pdf'))
        const at = join(vault, 'Open/x.pdf')
        const put = () => writingTo([at], () => writeFileAtomicSync(at, 'new', { check: { replaces: true } }), { replaces: true })
        await put()
        expect([readFileSync(at, 'utf8'), readFileSync(join(away, 'x.pdf'), 'utf8')]).toEqual(['new', 'x'])
        unlinkSync(at)
        symlinkSync(join(vault, 'Private/a.md'), at)
        await expect(put()).rejects.toThrow('off-limits')
        renameSync(join(vault, 'Open'), join(vault, 'Aside'))
        symlinkSync(join(vault, 'Private'), join(vault, 'Open'))
        await expect(put()).rejects.toThrow('off-limits')
        expect(readdirSync(join(vault, 'Private'))).toEqual(['a.md'])
    })

    test('a base that a link leads to moves to its new form', async () => {
        symlinkSync(join(vault, 'Open/old.md'), join(vault, 'linked.md'))
        await base['base migrate']!.run(['linked.md', ...v()])
        expect(existsSync(join(vault, 'linked.base.jsonl'))).toBe(true)
        expect(existsSync(join(vault, 'Open/old.md'))).toBe(true)
        unlinkSync(join(vault, 'linked.base.jsonl'))
    })

    test('an import of a deck writes nothing in a hidden folder that a link leads to by then', async () => {
        const deck = join(vault, 'tiny.apkg')
        const card = { id: 1, nid: 1, did: 1, ord: 0, type: 0, queue: 0, due: 1, ivl: 0, factor: 0 }
        const notetype = { id: 10, name: 'Basic', kind: 'standard' as const, fields: ['Front', 'Back'], templates: [{ name: 'Card 1', front: '{{Front}}', back: '{{Back}}' }] }
        writeFileSync(deck, buildApkg({ format: 'anki2', decks: [{ id: 1, name: 'Deck' }], notetypes: [notetype], notes: [{ id: 1, notetypeId: 10, fields: ['a', 'b'], tags: [] }], cards: [card], media: {} }))
        const led = importAnki(deck, {
            vault,
            into: 'Open',
            onWrite: () => {
                renameSync(join(vault, 'Open'), join(vault, 'Aside'))
                symlinkSync(join(vault, 'Private'), join(vault, 'Open'))
            },
        })
        await expect(led).rejects.toThrow('off-limits')
        expect(readdirSync(join(vault, 'Private'))).toEqual(['a.md'])
        unlinkSync(join(vault, 'Open'))
        renameSync(join(vault, 'Aside'), join(vault, 'Open'))
        await importAnki(deck, { vault, into: 'Open' })
        expect(readdirSync(join(vault, 'Open')).some(n => n.endsWith('.base.jsonl'))).toBe(true)
    })
})
