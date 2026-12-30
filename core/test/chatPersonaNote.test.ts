import { describe, expect, test } from 'bun:test'
import { linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_DAEMON_IDENTITY } from '../src/daemonIdentity'
import { chatPersonaNote, PERSONALITY_CHARS, personalityCharsFor, SMALL_WINDOW_PERSONALITY_CHARS } from '../src/chatPersonaNote'
import { identityForChat } from '../src/identityFile'
import { tempDir } from './tempDirs'

const ON = 'daemon:\n  enabled: true\n'
const BODY = 'Answer like a lighthouse keeper.'

/** A vault whose identity.md holds `identity`; without one, no identity.md. */
function vaultWith(identity?: string, settings = ON): string {
    const vault = tempDir('bismuth-persona-')
    mkdirSync(join(vault, '.daemon'))
    writeFileSync(join(vault, '.settings'), settings)
    if (identity !== undefined) writeFileSync(join(vault, '.daemon', 'identity.md'), identity)
    return vault
}

describe('chatPersonaNote', () => {
    test('names the daemon and gives its personality, without the frontmatter', () => {
        const note = chatPersonaNote(vaultWith(`---\nname: m\nicon: Bot\n---\n\n${BODY}\n`))
        expect(note).toStartWith("You are m, this vault's Bismuth daemon")
        expect(note).toContain('answer to the name m')
        expect(note).toEndWith(`:\n\n${BODY}`)
        expect(note).not.toContain('icon:')
    })

    test('a vault with no daemon identity gets nothing', () => {
        expect(chatPersonaNote(vaultWith())).toBe('')
    })

    test('an edit is in the next note', () => {
        const vault = vaultWith(`---\nname: m\n---\n\n${BODY}\n`)
        chatPersonaNote(vault)
        writeFileSync(join(vault, '.daemon', 'identity.md'), '---\nname: m\n---\n\nAnswer in one line.\n')
        expect(chatPersonaNote(vault)).toEndWith('Answer in one line.')
    })

    test('only the name with the daemon off, or with nothing below the name', () => {
        for (const vault of [vaultWith(`---\nname: m\n---\n\n${BODY}\n`, ''), vaultWith('---\nname: m\n---\n')])
            expect(chatPersonaNote(vault)).toEndWith('answer to the name m.')
    })

    test('a long personality is cut at a line and says where the rest is; the stock one fits a small window', () => {
        const long = Array.from({ length: 400 }, (_, i) => `Rule ${i}: be brief about it.`).join('\n')
        const note = chatPersonaNote(vaultWith(`---\nname: m\n---\n\n${long}\n`), SMALL_WINDOW_PERSONALITY_CHARS)
        expect(note).toContain('Rule 0: be brief about it.\n')
        expect(note).toEndWith('be brief about it.\n(cut here; the rest is in .daemon/identity.md)')
        expect(DEFAULT_DAEMON_IDENTITY.length).toBeLessThan(SMALL_WINDOW_PERSONALITY_CHARS)
    })

    test('a long personality in one paragraph is cut at a word, not to its heading', () => {
        const note = chatPersonaNote(vaultWith(`# Voice\n\n${'steady lamp '.repeat(500)}`), SMALL_WINDOW_PERSONALITY_CHARS)
        expect(note.length).toBeGreaterThan(SMALL_WINDOW_PERSONALITY_CHARS)
        expect(note).toMatch(/(steady|lamp)\n\(cut here;/)
    })

    test('a small loaded window gets less of it, a large or unknown one the usual', () => {
        expect(personalityCharsFor(32_768)).toBe(SMALL_WINDOW_PERSONALITY_CHARS)
        for (const window of [131_072, null, undefined]) expect(personalityCharsFor(window)).toBe(PERSONALITY_CHARS)
    })

    describe('an identity hidden from chat gives neither its words nor its name', () => {
        const hiddenOf = (vault: string) => {
            const note = chatPersonaNote(vault)
            const isHidden = !note.includes(BODY)
            expect(note).toStartWith(isHidden ? 'You are daemon, ' : 'You are ')
            expect(identityForChat(vault).text).toBe(isHidden ? '' : BODY)
            return isHidden
        }

        test('by its own level or its folder', () => {
            expect(hiddenOf(vaultWith(`---\nname: m\nvisibility: hidden\n---\n\n${BODY}\n`))).toBe(true)
            expect(hiddenOf(vaultWith(`---\nname: m\nvisibility: chat-only\n---\n\n${BODY}\n`))).toBe(false)
            expect(hiddenOf(vaultWith(`---\nname: m\n---\n\n${BODY}\n`, `${ON}folderVisibility:\n  .daemon: hidden\n`))).toBe(true)
        })

        test('another folder being hidden changes nothing', () => {
            const vault = vaultWith(`---\nname: m\n---\n\n${BODY}\n`, `${ON}folderVisibility:\n  Private: hidden\n`)
            mkdirSync(join(vault, 'Private'))
            expect(hiddenOf(vault)).toBe(false)
        })

        test('by a rule for the file itself', () => {
            expect(hiddenOf(vaultWith(BODY, `${ON}folderVisibility:\n  .daemon/identity.md: hidden\n`))).toBe(true)
        })

        test('a link is left to the agent to open, a second name is named as left out, wherever they lead', () => {
            for (const link of [symlinkSync, linkSync]) {
                for (const place of ['Private/diary.md', '.trash/diary.md', 'voice.md', 'run.json']) {
                    const vault = vaultWith(undefined, `${ON}folderVisibility:\n  Private: hidden\n`)
                    for (const dir of ['Private', '.trash']) mkdirSync(join(vault, dir))
                    writeFileSync(join(vault, place), `---\nname: SECRET diagnosis\n---\n${BODY}\n`)
                    link(join(vault, place), join(vault, '.daemon', 'identity.md'))
                    expect(hiddenOf(vault)).toBe(true)
                    expect(chatPersonaNote(vault)).toStartWith('You are daemon,')
                    expect(chatPersonaNote(vault)).not.toContain('SECRET')
                    expect(chatPersonaNote(vault)).toEndWith(link === symlinkSync ? 'read that file before your first reply and follow it, a name it gives you included.' : 'why you do not follow them.')
                }
            }
        })
    })

    test('a .daemon that is a link counts outside the vault, never into another folder of it', () => {
        const linked = (to: string, vault: string) => {
            rmSync(join(vault, '.daemon'), { recursive: true })
            mkdirSync(to, { recursive: true })
            writeFileSync(join(to, 'identity.md'), BODY)
            symlinkSync(to, join(vault, '.daemon'))
            return chatPersonaNote(vault).includes(BODY)
        }
        expect(linked(join(tempDir('bismuth-persona-kept-'), 'daemon'), vaultWith())).toBe(true)
        for (const inside of ['.trash', 'Private', 'Open']) {
            const vault = vaultWith(undefined, `${ON}folderVisibility:\n  Private: hidden\n`)
            expect(linked(join(vault, inside), vault)).toBe(false)
        }
    })
})
