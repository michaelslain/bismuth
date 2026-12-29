import { afterEach, beforeEach, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { chatsHoldingHidden, HiddenUnreadableError, hiddenSet, RUN_WORDS } from '../src/hiddenInChats'
import { tempDir } from './tempDirs'

const DIARY = 'Doctor Amsel moved the scan to Tuesday and wants the old films brought along'

let root: string
let vault: string
let logs: string

beforeEach(() => {
    root = realpathSync(tempDir('hidden-in-chats-'))
    vault = join(root, 'vault')
    logs = join(root, 'logs')
    mkdirSync(logs)
    put('Private/Health Diary.md', `---\nvisibility: hidden\n---\n# Week 3\n${DIARY}\n\npin 4471\n`)
    put('open.md', '# Open\nbuy milk and bread\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function put(rel: string, text: string | Uint8Array, base = vault) {
    const abs = join(base, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, text)
}

const say = (text: string, role = 'user') => ({ type: role, message: { role, content: [{ type: 'text', text }] } })
const result = (text: string) => ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', content: text }] },
})

async function held(records: object[], side: Record<string, string> = {}, env = {}): Promise<boolean> {
    put('c.jsonl', records.map(r => JSON.stringify(r)).join('\n') + '\n', logs)
    for (const [rel, text] of Object.entries(side)) put(`c/${rel}`, text, logs)
    const log = { id: 'c', file: join(logs, 'c.jsonl'), sideDir: join(logs, 'c') }
    const out = await chatsHoldingHidden(await hiddenSet(vault, 'chat'), [log], { env })
    return out.has('c')
}

test('a chat about other things is not held', async () => {
    expect(await held([say('what should i buy'), say('Milk and bread.', 'assistant')])).toBe(false)
})

test('a run of the hidden words holds it, whatever the case, the line breaks and the punctuation', async () => {
    const words = DIARY.split(' ')
    expect(await held([say(`so: ${words.slice(2, 2 + RUN_WORDS).join(' ').toUpperCase()}`)])).toBe(true)
    expect(await held([result(JSON.stringify({ text: DIARY.replace(/ /g, '\n') }))])).toBe(true)
    // One word short of a quote.
    expect(await held([say(words.slice(2, 1 + RUN_WORDS).join(' '))])).toBe(false)
})

test('a letter that is another in the other case is the same letter', async () => {
    put('.settings', 'folderVisibility:\n  Private: hidden\n')
    put('Private/Straße.md', 'der Schlüssel zur großen Straße liegt unter dem weißen Stein\n')
    expect(await held([say('DER SCHLÜSSEL ZUR GROSSEN STRASSE LIEGT UNTER DEM WEISSEN STEIN')])).toBe(true)
    expect(await held([say('cat private/STRASSE.md')])).toBe(true)
    put('.settings', 'folderVisibility:\n  Private: hidden\n  Große Reise: hidden\n')
    put('Große Reise/a.md', 'x\n')
    expect(await held([say('cat "GROSSE REISE/gone.md"')])).toBe(true)
    expect(await held([say('die große Reise war schön')])).toBe(false)
    // and the other way round
    put('.settings', 'folderVisibility:\n  Private: hidden\n  GROSSE FAHRT: hidden\n')
    put('GROSSE FAHRT/a.md', 'x\n')
    expect(await held([say('cat "Große Fahrt/gone.md"')])).toBe(true)
})

test('a whole short line of the hidden note holds it', async () => {
    expect(await held([say('is PIN: 4471 right')])).toBe(true)
})

test('words a visible file holds too are not a quote of the hidden one', async () => {
    put('copied.md', `from the clinic: ${DIARY}\n`)
    expect(await held([say(DIARY)])).toBe(false)
})

test('naming the file holds it: a path, an encoded path, the bare name', async () => {
    const use = (input: object) => ({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input }] },
    })
    expect(await held([use({ command: 'cat "Private/Health Diary.md"' })])).toBe(true)
    expect(await held([use({ command: 'bismuth read "private/health diary"' })])).toBe(true)
    expect(await held([use({ command: 'curl /file?path=Private%2FHealth%20Diary.md' })])).toBe(true)
    expect(await held([use({ command: 'cd Private; cat Health\\ Diary.md' })])).toBe(true)
})

test('a bare name that a visible file shares says nothing', async () => {
    put('Work/Health Diary.md', 'shared name\n')
    expect(await held([result('Health Diary.md')])).toBe(false)
    expect(await held([result('Private/Health Diary.md')])).toBe(true)
})

test('a name in the sandbox rules Claude Code records in every chat does not hold it, a quote there does', async () => {
    const rules = (text: string) => ({ type: 'attachment', attachment: { type: 'sandbox_instructions', text } })
    expect(await held([rules(`denied: ${vault}/Private/Health Diary.md`), say('hi')])).toBe(false)
    expect(await held([rules(DIARY), say('hi')])).toBe(true)
})

test("a subagent's log and a saved tool result count as the chat's own", async () => {
    expect(await held([say('hi')], { 'subagents/a.jsonl': JSON.stringify(result(DIARY)) })).toBe(true)
    rmSync(join(logs, 'c'), { recursive: true })
    expect(await held([say('hi')], { 'tool-results/x.txt': `1: ${DIARY}` })).toBe(true)
})

test('a short hidden line counts in a saved tool result and in a line that does not parse', async () => {
    expect(await held([say('hi')], { 'tool-results/x.txt': '3: pin 4471' })).toBe(true)
    rmSync(join(logs, 'c'), { recursive: true })
    put('c.jsonl', '{"type":"user","message":"pin 4471', logs)
    const log = { id: 'c', file: join(logs, 'c.jsonl'), sideDir: join(logs, 'c') }
    expect((await chatsHoldingHidden(await hiddenSet(vault, 'chat'), [log], { env: {} })).size).toBe(1)
})

test('a line of the log that does not parse is still read', async () => {
    put('c.jsonl', `{"type":"user","message":"${DIARY}`, logs)
    const log = { id: 'c', file: join(logs, 'c.jsonl'), sideDir: join(logs, 'c') }
    expect([...(await chatsHoldingHidden(await hiddenSet(vault, 'chat'), [log], { env: {} }))]).toEqual(['c'])
})

test('a log that cannot be read is held', async () => {
    const log = { id: 'gone', file: join(logs, 'gone.jsonl'), sideDir: join(logs, 'gone') }
    expect([...(await chatsHoldingHidden(await hiddenSet(vault, 'chat'), [log], { env: {} }))]).toEqual(['gone'])
})

test('the id of a hidden chat holds a chat that opened it', async () => {
    const id = '3f2a8c1e-5b7d-4e19-9a0c-2d6f8b1e4c7a'
    put('.settings', `chatVisibility:\n  ${id}: hidden\n`)
    const entries = [{ rel: `/logs/${id}.jsonl`, abs: `/logs/${id}.jsonl`, kind: 'chat' as const }]
    put('c.jsonl', JSON.stringify(result(`bismuth history show ${id}`)), logs)
    const log = { id: 'c', file: join(logs, 'c.jsonl'), sideDir: join(logs, 'c') }
    expect((await chatsHoldingHidden({ vault, entries, folders: [] }, [log], { env: {} })).has('c')).toBe(true)
})

test('a hidden note that cannot be opened, or a sandboxed shell, refuses instead of calling a chat clean', async () => {
    await expect(held([say('hi')], {}, { SANDBOX_RUNTIME: '1' })).rejects.toThrow(HiddenUnreadableError)
    if (process.getuid?.() === 0) return
    const note = join(vault, 'Private/Health Diary.md')
    const set = await hiddenSet(vault, 'chat')
    chmodSync(note, 0)
    try {
        await expect(chatsHoldingHidden(set, [], { env: {} })).rejects.toThrow(HiddenUnreadableError)
    } finally {
        chmodSync(note, 0o600)
    }
})

const ran = (command: string) => ({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command } }] },
})

test('a hidden note in the vault root is known by its full path when a visible file shares its name', async () => {
    put('Plan.md', '---\nvisibility: hidden\n---\nmove to lisbon\n')
    put('Work/Plan.md', 'quarterly\n')
    expect(await held([ran(`cat ${vault}/Plan.md`)])).toBe(true)
    expect(await held([ran(`cat ${vault}/Work/Plan.md`)])).toBe(false)
})

test('a path without its extension must be written as a path, not only as the same words', async () => {
    put('Health/Insurance.md', '---\nvisibility: hidden\n---\nmember\n')
    expect(await held([say('how does health insurance work')])).toBe(false)
    expect(await held([ran('bismuth read Health/Insurance')])).toBe(true)
})

test('anything named inside a hidden folder holds the chat, a note deleted since included', async () => {
    put('.settings', 'folderVisibility:\n  My Health: hidden\n')
    put('My Health/a.md', 'x\n')
    expect(await held([ran('cat "My Health/gone.md"')])).toBe(true)
    expect(await held([ran('cat My\\ Health/*')])).toBe(true)
    expect(await held([say('my health is fine')])).toBe(false)
})

test('a hidden folder that is not there refuses; one that is there and empty does not', async () => {
    put('.settings', 'folderVisibility:\n  Away: hidden\n')
    await expect(held([say('hi')])).rejects.toThrow(HiddenUnreadableError)
    mkdirSync(join(vault, 'Away'))
    expect(await held([say('hi')])).toBe(false)
    expect(await held([result('Away/d.md: zebra')])).toBe(true)
    rmSync(join(vault, 'Away'), { recursive: true })
    const disk = join(root, 'disk')
    mkdirSync(disk)
    writeFileSync(join(disk, 'n.md'), 'words\n')
    symlinkSync(disk, join(vault, 'Away'))
    expect(await held([say('hi')])).toBe(false)
    renameSync(disk, `${disk}-unmounted`)
    await expect(held([say('hi')])).rejects.toThrow(HiddenUnreadableError)
})

test('a common word that is a whole hidden line or heading does not hold every chat', async () => {
    put('Private/Common.md', '---\nvisibility: hidden\n---\n# User\n# Physical Therapy\n- text\n## 2026\n- assistant message\n')
    const chat = { ...say('what is physical therapy'), timestamp: '2026-10-09T18:00:00Z', cwd: vault, uuid: 'a1' }
    expect(await held([chat, say('It is assistant message text.', 'assistant')])).toBe(false)
})

test('names in the request records do not count, a run of hidden words there does', async () => {
    const at = `denied: ${vault}/Private/Health Diary.md pin 4471`
    for (const wrap of [
        (text: string) => ({ type: 'attachment', attachment: { type: 'prompt_snapshot', text } }),
        (text: string) => ({ type: 'api-request-blob', message: { content: [{ type: 'text', text }] } }),
    ]) {
        expect(await held([wrap(at)])).toBe(false)
        expect(await held([wrap(DIARY)])).toBe(true)
    }
})

test('what recall put beside a prompt counts by full path, not by a bare name', async () => {
    const recall = (text: string) => ({ type: 'attachment', attachment: { type: 'session_context', text } })
    expect(await held([recall('see Health Diary.md')])).toBe(false)
    expect(await held([recall('see Private/Health Diary.md')])).toBe(true)
})

test('a note the vault map listed before it was hidden does not hold the chat, its words do', async () => {
    const brain = (map: string, rest = '') => ({
        type: 'attachment',
        attachment: {
            type: 'hook_additional_context',
            content: [`<bismuth-memory>\n# Vault map (2 notes)\n\n${map}\n\n# Memory index\n\n${rest}\n</bismuth-memory>`],
        },
    })
    expect(await held([brain('Private/Health Diary.md')])).toBe(false)
    expect(await held([brain(DIARY)])).toBe(true)
    expect(await held([brain('plan.md', 'see Private/Health Diary.md')])).toBe(true)
})

test('odd spellings: percent-encoded accents, UTF-16, object keys, text behind pictures', async () => {
    put('Private/Résumé.md', '---\nvisibility: hidden\n---\nx\n')
    expect(await held([ran('curl /file?path=Private%2FR%C3%A9sum%C3%A9.md')])).toBe(true)
    expect(await held([{ type: 'x', files: { 'Private/Health Diary.md': 1 } }])).toBe(true)
    expect(await held([result('iVBORw0KGgo'.repeat(300) + '\n' + DIARY)])).toBe(true)
    expect(await held([result('iVBORw0KGgo'.repeat(300))])).toBe(false)
    expect(await held([say('hi')], { 'tool-results/x.txt': `\x89PNG\0\0${DIARY}` })).toBe(true)
    rmSync(join(logs, 'c'), { recursive: true })
    put('.settings', 'folderVisibility:\n  Wide: hidden\n')
    const wide = 'every single word of this file is two bytes wide'
    put('Wide/w.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(wide, 'utf16le')]))
    expect(await held([say(wide)])).toBe(true)
})

test('a quote in a script written without spaces counts by the character', async () => {
    put('Private/日记.md', '---\nvisibility: hidden\n---\n医生把检查改到了星期二并且要我带上旧的片子\n')
    expect(await held([say('他说医生把检查改到了星期二吗')])).toBe(true)
    expect(await held([say('星期二见')])).toBe(false)
    put('Private/短.md', '---\nvisibility: hidden\n---\n我得了癌症\n')
    expect(await held([say('他说我得了癌症')])).toBe(true)
})

test("a chat held in another folder that shares the vault's log folder is held back", async () => {
    put('c.jsonl', JSON.stringify({ ...say('hi'), cwd: join(root, 'other') }), logs)
    const log = { id: 'c', file: join(logs, 'c.jsonl'), sideDir: join(logs, 'c') }
    const set = await hiddenSet(vault, 'chat')
    expect((await chatsHoldingHidden(set, [log], { home: vault, env: {} })).size).toBe(1)
    put('c.jsonl', JSON.stringify({ ...say('hi'), cwd: vault }), logs)
    expect((await chatsHoldingHidden(set, [log], { home: vault, env: {} })).size).toBe(0)
})

test('a side folder that cannot be listed holds the chat', async () => {
    put('c.jsonl', JSON.stringify(say('hi')), logs)
    writeFileSync(join(logs, 'c'), 'a file where a folder should be')
    const log = { id: 'c', file: join(logs, 'c.jsonl'), sideDir: join(logs, 'c') }
    expect((await chatsHoldingHidden(await hiddenSet(vault, 'chat'), [log], { env: {} })).size).toBe(1)
})

test('one hidden folder that is there does not excuse another that is not', async () => {
    put('.settings', 'folderVisibility:\n  Empty: hidden\n  Disk: hidden\n')
    mkdirSync(join(vault, 'Empty'))
    symlinkSync(join(root, 'unmounted'), join(vault, 'Disk'))
    await expect(held([say('hi')])).rejects.toThrow(HiddenUnreadableError)
})

test("a hidden folder's own .git neither refuses nor holds a chat that says git", async () => {
    put('.settings', 'folderVisibility:\n  Repo: hidden\n')
    mkdirSync(join(vault, 'Repo/.git'), { recursive: true })
    expect(await held([say('run git status please')])).toBe(false)
    expect(await held([ran('git -C Repo/sub status')])).toBe(true)
})

test('a hidden folder is known in either Unicode form', async () => {
    put('.settings', 'folderVisibility:\n  Santé: hidden\n')
    put('Santé/a.md', 'x\n')
    expect(await held([ran('cat Santé/gone.md'.normalize('NFC'))])).toBe(true)
    expect(await held([ran('cat Santé/gone.md'.normalize('NFD'))])).toBe(true)
})

test('a hidden folder that shares its name with one the vault stands in', async () => {
    const above = root.split('/').at(-1)!
    put('.settings', `folderVisibility:\n  ${above}: hidden\n`)
    put(`${above}/a.md`, 'x\n')
    expect(await held([{ ...ran(`ls ${vault}/open.md ${root}/other/b.md`), cwd: vault }])).toBe(false)
    expect(await held([ran(`cat ${vault}/${above}/gone.md`)])).toBe(true)
    expect(await held([ran(`cat ${above}/gone.md`)])).toBe(true)
})

test('a very long list of hidden files is still checked', async () => {
    const entries = Array.from({ length: 30_000 }, (_, i) => {
        const rel = `Bin/a note with quite a long name ${i}.md`
        return { rel, abs: join(vault, rel) }
    })
    put('c.jsonl', JSON.stringify(ran('bismuth read "Bin/a note with quite a long name 29999"')), logs)
    const log = { id: 'c', file: join(logs, 'c.jsonl'), sideDir: join(logs, 'c') }
    expect((await chatsHoldingHidden({ vault, entries, folders: [] }, [log], { env: {} })).size).toBe(1)
})
