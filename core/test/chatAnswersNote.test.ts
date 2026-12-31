import { expect, test } from 'bun:test'
import { linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ANSWERS_CHARS } from '@bismuth/memory'
import { composeBrain } from '../src/brain'
import { chatAnswersNote, isAnswersLeftToBrain } from '../src/chatAnswersNote'
import { chatInstructions } from '../src/chatInstructions'
import { tempDir } from './tempDirs'

const ON = 'daemon:\n  enabled: true\n  recall:\n    enabled: true\n'
const PAGE = 'Answer in one or two sentences.'
/** A vault whose memory holds `page` as the note how-to-answer. */
function vaultWith(page?: string, settings = ON): string {
    const vault = tempDir('bismuth-answers-')
    mkdirSync(join(vault, '.daemon', 'memory'), { recursive: true })
    writeFileSync(join(vault, '.settings'), settings)
    if (page !== undefined) writeFileSync(join(vault, '.daemon', 'memory', 'how-to-answer.md'), page)
    return vault
}
const noted = (body: string, extra = '') => `---\ntype: preference\n${extra}---\n\n${body}\n`

test('the page reaches a chat as instructions, last, and an edit is in the next one', () => {
    const vault = vaultWith(noted(PAGE))
    const note = chatAnswersNote(vault)
    expect(note).toContain('These are instructions for every reply')
    expect(note).toEndWith(PAGE)
    expect(note).not.toContain('type: preference')
    expect(chatInstructions(vault)).toEndWith(note)
    writeFileSync(join(vault, '.daemon', 'memory', 'how-to-answer.md'), noted('Say you, never their name.'))
    expect(chatAnswersNote(vault)).toEndWith('Say you, never their name.')
})

test('no page, an empty one, or memory not given to agents: nothing', () => {
    expect(chatAnswersNote(vaultWith())).toBe('')
    expect(chatAnswersNote(vaultWith(noted('')))).toBe('')
    expect(chatAnswersNote(vaultWith(noted(PAGE), 'daemon:\n  enabled: true\n'))).toBe('')
})

test('a page hidden from chat gives nothing, by its own level or its folder', () => {
    expect(chatAnswersNote(vaultWith(noted(PAGE, 'visibility: hidden\n')))).toBe('')
    for (const rule of ['.daemon', '.daemon/memory', '.daemon/memory/how-to-answer.md']) expect(chatAnswersNote(vaultWith(noted(PAGE), `${ON}folderVisibility:\n  ${rule}: hidden\n`))).toBe('')
})

test('a link or a second name for another note is never read, nor a memory folder that is a link', () => {
    for (const link of [symlinkSync, linkSync]) {
        const vault = vaultWith()
        writeFileSync(join(vault, 'diary.md'), 'SECRET')
        link(join(vault, 'diary.md'), join(vault, '.daemon', 'memory', 'how-to-answer.md'))
        expect(chatAnswersNote(vault)).toBe('')
    }
    const vault = vaultWith()
    mkdirSync(join(vault, 'Private'))
    writeFileSync(join(vault, 'Private', 'how-to-answer.md'), 'SECRET')
    rmSync(join(vault, '.daemon', 'memory'), { recursive: true })
    symlinkSync(join(vault, 'Private'), join(vault, '.daemon', 'memory'))
    expect(chatAnswersNote(vault)).toBe('')
})

test('a head that memory cannot make out is hidden', () => {
    expect(chatAnswersNote(vaultWith(`---\nvisibility: hidden\ntype: preference\n\n${PAGE}`))).toBe('')
    expect(chatAnswersNote(vaultWith(`---\ntype: preference\nmore:\n  visibility: hidden\n---\n\n${PAGE}`))).toBe('')
})

test('a .daemon kept in another vault gives the page, unless that vault hides it', () => {
    const prior = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = tempDir('bismuth-answers-daemon-')
    try {
        for (const [rule, isGiven] of [['', true], ['.daemon', false], ['.daemon/memory', false], ['.daemon/memory/how-to-answer.md', false]] as const) {
            const other = vaultWith(noted(PAGE), rule ? `${ON}folderVisibility:\n  ${rule}: hidden\n` : ON)
            writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([other]))
            const vault = tempDir('bismuth-answers-linked-')
            writeFileSync(join(vault, '.settings'), ON)
            symlinkSync(join(other, '.daemon'), join(vault, '.daemon'))
            expect([rule, chatAnswersNote(vault).endsWith(PAGE)]).toEqual([rule, isGiven])
        }
    } finally {
        if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = prior
    }
})

test('a linked memory folder leaves the page to the brain; a page the instructions hold, or one hidden by a rule, is not in it', async () => {
    const kept = tempDir('bismuth-answers-kept-')
    writeFileSync(join(kept, 'how-to-answer.md'), noted(PAGE))
    const linked = vaultWith()
    rmSync(join(linked, '.daemon', 'memory'), { recursive: true })
    symlinkSync(kept, join(linked, '.daemon', 'memory'))
    const hidden = ['.daemon', '.daemon/memory', '.daemon/memory/how-to-answer.md'].map(rule => vaultWith(noted(PAGE), `${ON}folderVisibility:\n  ${rule}: hidden\n`))
    for (const vault of [linked, vaultWith(noted(PAGE)), ...hidden]) {
        const isInstructed = !isAnswersLeftToBrain(vault)
        expect(isInstructed).toBe(vault !== linked)
        const brain = await composeBrain({ vaultDir: vault, memoryDir: join(vault, '.daemon', 'memory'), channel: 'chat', instructed: isInstructed })
        expect(!!brain?.includes(PAGE)).toBe(!isInstructed)
    }
})

/** What a chat in `vault` opens with: its instructions, and its brain as the chat asks for it. */
const opening = async (vault: string) =>
    `${chatInstructions(vault)}\n${await composeBrain({ vaultDir: vault, memoryDir: join(vault, '.daemon', 'memory'), channel: 'chat', instructed: !isAnswersLeftToBrain(vault) })}`

test('a hidden page in a linked memory folder reaches a chat by neither way', async () => {
    const linked = (settings: string, page: string) => {
        const kept = tempDir('bismuth-answers-kept-')
        writeFileSync(join(kept, 'how-to-answer.md'), page)
        writeFileSync(join(kept, 'other.md'), noted('Another note.'))
        const vault = vaultWith(undefined, settings)
        rmSync(join(vault, '.daemon', 'memory'), { recursive: true })
        symlinkSync(kept, join(vault, '.daemon', 'memory'))
        return vault
    }
    expect(await opening(linked(ON, noted(PAGE)))).toContain(PAGE)
    for (const rule of ['.daemon', '.daemon/memory', '.daemon/memory/how-to-answer.md']) expect(await opening(linked(`${ON}folderVisibility:\n  ${rule}: hidden\n`, noted(PAGE)))).not.toContain(PAGE)
    const headed = await opening(linked(ON, noted(PAGE, 'visibility: hidden\n')))
    expect(headed).not.toContain(PAGE)
    expect(headed).toContain('Another note.')
})

test('a page that is a second name of a hidden note reaches a chat by neither way', async () => {
    const vault = vaultWith(undefined, `${ON}folderVisibility:\n  Private: hidden\n`)
    mkdirSync(join(vault, 'Private'))
    writeFileSync(join(vault, 'Private', 'diary.md'), noted('SECRET'))
    linkSync(join(vault, 'Private', 'diary.md'), join(vault, '.daemon', 'memory', 'how-to-answer.md'))
    writeFileSync(join(vault, 'own.md'), noted('SECRET too', 'visibility: hidden\n'))
    expect(await opening(vault)).not.toContain('SECRET')
    rmSync(join(vault, '.daemon', 'memory', 'how-to-answer.md'))
    linkSync(join(vault, 'own.md'), join(vault, '.daemon', 'memory', 'how-to-answer.md'))
    expect(await opening(vault)).not.toContain('SECRET')
})

test('a long page is cut at a line, and says so', () => {
    const note = chatAnswersNote(vaultWith(noted(Array.from({ length: 300 }, (_, i) => `Rule ${i} holds.`).join('\n'))))
    expect(note.slice(note.indexOf('Rule 0')).length).toBeLessThanOrEqual(ANSWERS_CHARS)
    expect(note).toEndWith(' holds.\n(cut here; the rest is in .daemon/memory/how-to-answer.md)')
})
