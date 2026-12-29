// Where an agent's command found a note to lead when it was checked is where the write or the move must land
// (pinLanding in outsideWrite.ts, the holds of linkedWrite.ts).
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeChecked } from '../src/checkedWrite'
import { appendJot } from '../src/jot'
import { createEntry, deleteEntry, moveEntry, writeNote } from '../src/files'
import { deleteEntrySynced, moveEntrySynced } from '../src/gcal/moveSynced'
import { guardLinkedWrites } from '../src/linkedWrite'
import { checkedMove, checkEveryHold, holdNote } from '../src/noteWriteLock'
import { guardOutsideWrites, pinLanding, unguardOutsideWrites } from '../src/outsideWrite'
import { makeVault, tempDir } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)

let vault: string
const prior = process.env.BISMUTH_GCAL_DIR
beforeEach(() => {
    process.env.BISMUTH_GCAL_DIR = tempDir('gcal-')
    vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  Private: hidden\n', 'Private/a.md': 'hidden', 'Private/n.md': 'hidden too', 'Open/n.md': 'note', 'Else/x.md': 'x' }))
    guardOutsideWrites({ vaults: [vault] })
    guardLinkedWrites('chat')
})
afterEach(() => {
    unguardOutsideWrites()
    checkEveryHold(undefined)
    if (prior === undefined) delete process.env.BISMUTH_GCAL_DIR
    else process.env.BISMUTH_GCAL_DIR = prior
})
const lead = (at: string, to: string) => {
    renameSync(join(vault, at), join(vault, `${at}-aside`))
    symlinkSync(join(vault, to), join(vault, at))
}
const back = (at: string) => {
    unlinkSync(join(vault, at))
    renameSync(join(vault, `${at}-aside`), join(vault, at))
}
const hiddenAsItWas = () => {
    expect(readdirSync(join(vault, 'Private')).sort()).toEqual(['a.md', 'n.md'])
    expect(readFileSync(join(vault, 'Private/n.md'), 'utf8')).toBe('hidden too')
}

// Windows moves no folder a process stands in, and makes no link unasked
describe.skipIf(process.platform === 'win32')('a folder led to a hidden one', () => {
    test('between the check and the write takes no write, no move and no new folder', async () => {
        const acts: [string, () => unknown][] = [
            ['write', () => writeNote(vault, 'Open/n.md', 'mine')],
            ['write in a new folder', () => writeNote(vault, 'Open/New/n.md', 'mine')],
            ['jot', () => appendJot(vault, 'Open/n.md', 'mine')],
            ['move out', () => moveEntry(vault, 'Open/n.md', 'Else/n.md')],
            ['move in', () => moveEntry(vault, 'Else/x.md', 'Open/x.md')],
            ['delete', () => deleteEntry(vault, 'Open/n.md')],
        ]
        for (const [what, act] of acts) {
            const pins = ['Open/n.md', 'Open/x.md', 'Open/New/n.md'].map(p => pinLanding(join(vault, p))!)
            lead('Open', 'Private')
            await expect((async () => act())(), what).rejects.toThrow('led elsewhere meanwhile')
            hiddenAsItWas()
            for (const p of pins) p.release()
            back('Open')
        }
        expect(readFileSync(join(vault, 'Open/n.md'), 'utf8')).toBe('note')
    })

    test('before the check is refused as hidden, for a write, a move and a delete', async () => {
        lead('Open', 'Private')
        for (const act of [
            () => holdNote(vault, 'Open/n.md', () => writeNote(vault, 'Open/n.md', 'mine')),
            () => moveEntrySynced(vault, 'Open/n.md', 'Else/n.md'),
            () => moveEntrySynced(vault, 'Else/x.md', 'Open/x.md'),
            () => deleteEntrySynced(vault, 'Open/n.md'),
        ])
            await expect(act()).rejects.toThrow('off-limits')
        hiddenAsItWas()
    })

    test('while a command holds the note changes nothing there', async () => {
        await expect(
            holdNote(vault, 'Open/n.md', async () => {
                lead('Open', 'Private')
                await writeNote(vault, 'Open/n.md', 'mine')
            }),
        ).rejects.toThrow('led elsewhere meanwhile')
        hiddenAsItWas()
        back('Open')
        await expect(checkedMove(vault, ['Open/n.md'], () => (lead('Open', 'Private'), moveEntry(vault, 'Open/n.md', 'n.md')))).rejects.toThrow('led elsewhere meanwhile')
        hiddenAsItWas()
    })
})

test('a hold that ended leaves its note free to lead elsewhere', async () => {
    await holdNote(vault, 'Open/n.md', () => writeNote(vault, 'Open/n.md', 'one'))
    rmSync(join(vault, 'Open'), { recursive: true })
    symlinkSync(join(vault, 'Else'), join(vault, 'Open'), 'junction')
    await holdNote(vault, 'Open/n.md', () => writeNote(vault, 'Open/n.md', 'two'))
    expect(readFileSync(join(vault, 'Else/n.md'), 'utf8')).toBe('two')
})

test('an agent still writes, moves, deletes and makes folders where nothing is hidden, through a link in the vault as well', async () => {
    symlinkSync(join(vault, 'Else'), join(vault, 'Way'), 'junction')
    await holdNote(vault, 'New/deep/n.md', () => writeNote(vault, 'New/deep/n.md', 'one'))
    await moveEntrySynced(vault, 'New/deep/n.md', 'Way/there/n.md')
    expect(readFileSync(join(vault, 'Else/there/n.md'), 'utf8')).toBe('one')
    createEntry(vault, 'Way/made/deep', 'dir')
    expect(existsSync(join(vault, 'Else/made/deep'))).toBe(true)
    const { trashPath } = await deleteEntrySynced(vault, 'Way/there')
    await moveEntrySynced(vault, trashPath, 'back')
    expect(readFileSync(join(vault, 'back/n.md'), 'utf8')).toBe('one')
    writeFileSync(join(vault, 'Else/y.md'), 'y')
    await moveEntrySynced(vault, 'Way', 'Other')
    expect(readFileSync(join(vault, 'Other/y.md'), 'utf8')).toBe('y')
})

// a disk that ignores case has one folder by both names
test.skipIf(process.platform !== 'linux')('a folder led to one whose name differs in case is led elsewhere, and a link by the name of a hidden one leads there', async () => {
    mkdirSync(join(vault, 'else'))
    symlinkSync('else', join(vault, 'Way'))
    const act = holdNote(vault, 'Way/m.md', async () => {
        unlinkSync(join(vault, 'Way'))
        symlinkSync('Else', join(vault, 'Way'))
        await writeNote(vault, 'Way/m.md', 'mine')
    })
    await expect(act).rejects.toThrow('led elsewhere meanwhile')
    expect(existsSync(join(vault, 'Else/m.md'))).toBe(false)
    symlinkSync('Private', join(vault, 'PRIVATE'))
    await expect(holdNote(vault, 'PRIVATE/m.md', () => writeNote(vault, 'PRIVATE/m.md', 'mine'))).rejects.toThrow('off-limits')
    hiddenAsItWas()
})

test.skipIf(process.platform === 'win32')('a note that is a link itself is replaced and deleted while it is held', async () => {
    symlinkSync('Else/x.md', join(vault, 'linked.md'))
    await holdNote(vault, 'linked.md', async () => {
        removeChecked(join(vault, 'linked.md'))
    })
    expect([existsSync(join(vault, 'linked.md')), existsSync(join(vault, 'Else/x.md'))]).toEqual([false, true])
})

test('a hold that fails, or runs beside another, leaves nothing held after it', async () => {
    await expect(holdNote(vault, 'Open/n.md', async () => Promise.reject(new Error('stopped')))).rejects.toThrow('stopped')
    await expect(checkedMove(vault, ['Open/n.md', 'Else/x.md'], () => Promise.reject(new Error('stopped')))).rejects.toThrow('stopped')
    // one of the two is refused after the other was held
    symlinkSync(join(vault, 'Private'), join(vault, 'Way'), 'junction')
    await expect(checkedMove(vault, ['Open/n.md', 'Way/n.md'], () => {})).rejects.toThrow('off-limits')
    let inner: Promise<void> | undefined
    await holdNote(vault, 'Open/n.md', async () => {
        inner = holdNote(vault, 'Open/m.md', async () => {
            await Bun.sleep(20)
            await writeNote(vault, 'Open/m.md', 'second')
        })
        await writeNote(vault, 'Open/n.md', 'first')
    })
    await inner
    renameSync(join(vault, 'Open'), join(vault, 'Open-aside'))
    symlinkSync(join(vault, 'Else'), join(vault, 'Open'), 'junction')
    await holdNote(vault, 'Open/n.md', () => writeNote(vault, 'Open/n.md', 'there'))
    expect(readFileSync(join(vault, 'Else/n.md'), 'utf8')).toBe('there')
    expect(readFileSync(join(vault, 'Open-aside/m.md'), 'utf8')).toBe('second')
})

test.skipIf(process.platform === 'win32')('a note is made only where nothing has the name', async () => {
    writeFileSync(join(vault, 'Open/new.md'), '')
    expect(() => createEntry(vault, 'Open/new.md', 'file')).toThrow('already exists')
    symlinkSync(join(vault, 'Else/none.md'), join(vault, 'Open/way.md'))
    unguardOutsideWrites()
    expect(() => createEntry(vault, 'Open/way.md', 'file')).toThrow('already exists: Open/way.md')
    expect(existsSync(join(vault, 'Else/none.md'))).toBe(false)
})

test.skipIf(process.platform === 'win32')('a move that sends the ink at its new name to the trash checks where the trash leads', async () => {
    for (const p of ['Open/pic.png', 'Open/pic.png.draw', 'Else/pic.png.draw']) writeFileSync(join(vault, p), p)
    symlinkSync('Private', join(vault, '.trash'))
    await expect(moveEntrySynced(vault, 'Open/pic.png', 'Else/pic.png')).rejects.toThrow('off-limits')
    hiddenAsItWas()
    expect(readFileSync(join(vault, 'Else/pic.png.draw'), 'utf8')).toBe('Else/pic.png.draw')
})
