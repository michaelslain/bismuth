import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { hiddenSet } from '../src/hiddenInChats'
import { textsHoldingHidden, withoutHiddenTexts } from '../src/hiddenInTexts'
import { tempDir } from './tempDirs'

const DIARY = 'Doctor Amsel moved the scan to Tuesday and wants the old films brought along'
const RULED = 'the spare key sits under the third stone by the garden door'

let vault: string

beforeEach(() => {
    vault = realpathSync(tempDir('hidden-in-texts-'))
    put('Diary.md', `---\nvisibility: hidden\n---\n${DIARY}\n\npin 4471\n`)
    put('.settings', 'folderVisibility:\n  Private: hidden\n')
    put('Private/Keys.md', `${RULED}\n`)
    put('open.md', '# Open\nbuy milk and bread\n')
    symlinkSync(join(vault, 'Diary.md'), join(vault, 'shortcut.md'))
})
afterEach(() => rmSync(vault, { recursive: true, force: true }))

function put(rel: string, text: string) {
    mkdirSync(dirname(join(vault, rel)), { recursive: true })
    writeFileSync(join(vault, rel), text)
}

const held = async (...texts: string[]) =>
    [...textsHoldingHidden(await hiddenSet(vault, 'chat'), texts.map((text, i) => ({ id: String(i), text })))].sort()

test('names, runs and telling short lines hold a text; ordinary words do not', async () => {
    expect(
        await held(
            'buy milk and bread from open.md',
            'cannot parse Diary.md',
            `so: ${DIARY}`,
            'the pin 4471 failed',
            'Private/Keys.md is gone',
            `quoted: ${RULED}`,
            'Private/something-deleted.md',
        ),
    ).toEqual(['1', '2', '3', '4', '5', '6'])
})

test('words a visible file holds too are not a quote, however often one set is asked', async () => {
    put('copy.md', `${DIARY}\n`)
    const set = await hiddenSet(vault, 'chat')
    const items = [{ id: 'a', text: DIARY }, { id: 'b', text: RULED }]
    expect([...textsHoldingHidden(set, items)]).toEqual(['b'])
    expect([...textsHoldingHidden(set, items)]).toEqual(['b'])
})

test('a vault that hides nothing holds nothing', async () => {
    rmSync(join(vault, 'Diary.md'))
    rmSync(join(vault, 'Private'), { recursive: true })
    put('.settings', '\n')
    expect(await held(DIARY, 'Diary.md')).toEqual([])
})

test('a list comes back without the held items, in its order', async () => {
    const rows = [{ t: 'one' }, { t: 'see Diary.md' }, { t: 'two' }]
    expect(await withoutHiddenTexts(vault, 'chat', rows, r => r.t)).toEqual([{ t: 'one' }, { t: 'two' }])
})
