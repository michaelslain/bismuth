// app/src/chatSlashCommands.test.ts
import { describe, it, test, expect } from 'bun:test'
import { LOCAL_SLASH_COMMANDS } from '../../../core/src/chat/translate'
import {
    parseChatSlashCommand,
    CLIENT_SLASH_COMMANDS,
    withClientSlashCommands,
    matchSlashCommands,
    keptHighlight,
    slashArgHint,
    slashTokenAt,
    leadingSlashCommand,
    splitLeadingSkill,
    slashCommandState,
    BACKEND_LOCAL_SLASH_COMMANDS,
    startsWithSlashCommand,
    slashImageRefusal,
} from './chatSlashCommands'

describe('parseChatSlashCommand', () => {
    it('parses `/rename <name>`', () => {
        expect(parseChatSlashCommand('/rename Planning')).toEqual({
            kind: 'rename',
            name: 'Planning',
        })
    })
    it('keeps a multi-word rename name', () => {
        expect(parseChatSlashCommand('/rename Q3 Planning Sync')).toEqual({
            kind: 'rename',
            name: 'Q3 Planning Sync',
        })
    })
    it('`/rename` with no arg → empty name (caller reverts to auto label)', () => {
        expect(parseChatSlashCommand('/rename')).toEqual({
            kind: 'rename',
            name: '',
        })
    })
    it('parses `/color <token>` keeping the raw arg (caller resolves it)', () => {
        expect(parseChatSlashCommand('/color blue')).toEqual({
            kind: 'color',
            arg: 'blue',
        })
        expect(parseChatSlashCommand('/color #ffcc00')).toEqual({
            kind: 'color',
            arg: '#ffcc00',
        })
    })
    it('`/colour` (British spelling) also parses as color', () => {
        expect(parseChatSlashCommand('/colour green')).toEqual({
            kind: 'color',
            arg: 'green',
        })
    })
    it('is case-insensitive on the command word', () => {
        expect(parseChatSlashCommand('/RENAME Foo')).toEqual({
            kind: 'rename',
            name: 'Foo',
        })
    })
    it('trims surrounding whitespace', () => {
        expect(parseChatSlashCommand('  /rename  Foo  ')).toEqual({
            kind: 'rename',
            name: 'Foo',
        })
    })
    it('returns null for a non-local command (falls through to the model)', () => {
        expect(parseChatSlashCommand('/compact')).toBeNull()
        expect(parseChatSlashCommand('/mcp')).toBeNull()
    })
    it('parses `/new` and `/clear` as a new chat, keeping any text after them', () => {
        expect(parseChatSlashCommand('/new')).toEqual({ kind: 'new', rest: '' })
        expect(parseChatSlashCommand('  /CLEAR  ')).toEqual({
            kind: 'new',
            rest: '',
        })
        expect(parseChatSlashCommand('/new plan the week')).toEqual({
            kind: 'new',
            rest: 'plan the week',
        })
        expect(parseChatSlashCommand('/newsletter')).toBeNull()
    })
    it('returns null for plain prose', () => {
        expect(parseChatSlashCommand('rename this chat please')).toBeNull()
        expect(parseChatSlashCommand('')).toBeNull()
    })
})

// BUG #87 ("/chrome command missing"): the "/" autocomplete popover used to be built ONLY from the
// backend's manifest.slashCommands, which never lists these client-side commands — so a client
// command never appeared in the picker even though parseChatSlashCommand understood it fine. These
// tests cover the list ChatView splices in (withClientSlashCommands) rather than the DOM popover
// itself.
describe('CLIENT_SLASH_COMMANDS / withClientSlashCommands (BUG #87 autocomplete fix)', () => {
    it('lists new, clear, rename and color, each with a detail; only argument takers carry a hint', () => {
        const names = CLIENT_SLASH_COMMANDS.map(c => c.name)
        expect(names).toEqual(['new', 'clear', 'rename', 'color'])
        for (const c of CLIENT_SLASH_COMMANDS)
            expect(c.detail.length).toBeGreaterThan(0)
        const hinted = CLIENT_SLASH_COMMANDS.filter(c => c.hint).map(
            c => c.name,
        )
        expect(hinted).toEqual(['rename', 'color'])
    })

    it('appends the client commands to an empty (pre-manifest) list', () => {
        expect(withClientSlashCommands([])).toEqual([
            'new',
            'clear',
            'rename',
            'color',
        ])
    })

    it("appends after the backend's own commands, preserving their order", () => {
        expect(withClientSlashCommands(['compact', 'mcp'])).toEqual([
            'compact',
            'mcp',
            'new',
            'clear',
            'rename',
            'color',
        ])
    })

    it("dedupes: a backend command sharing a client command's name isn't duplicated", () => {
        expect(withClientSlashCommands(['clear', 'color'])).toEqual([
            'clear',
            'color',
            'new',
            'rename',
        ])
    })
})

describe('keptHighlight', () => {
    it('stays on its command when the list grows or is sorted again', () => {
        expect(keptHighlight(['a', 'b'], ['c', 'b', 'a'], 1, '')).toBe(1)
        expect(keptHighlight(['a', 'b'], ['c', 'b', 'a'], 0, '')).toBe(2)
    })
    it('goes to the first row when its command is gone', () => {
        expect(keptHighlight(['a', 'b'], ['c'], 1, '')).toBe(0)
    })
    it('takes the command typed in full when it arrives, unless the person moved', () => {
        expect(keptHighlight(['autocompact'], ['compact', 'autocompact'], 0, 'compact')).toBe(0)
        expect(keptHighlight(['x', 'autocompact'], ['compact', 'x', 'autocompact'], 1, 'compact')).toBe(2)
    })
})

describe('matchSlashCommands', () => {
    const cmds = [
        'compact',
        'clear',
        'superpowers:brainstorming',
        'code-review',
        'bust',
        'review',
        'cobrain',
    ]
    it('offers every command for an empty query, in list order', () => {
        expect(matchSlashCommands(cmds, '')).toEqual(cmds)
    })
    it('ranks a name prefix first, then a later part prefix, then a substring', () => {
        expect(matchSlashCommands(cmds, 'brain')).toEqual([
            'superpowers:brainstorming',
            'cobrain',
        ])
        expect(matchSlashCommands(cmds, 'review')).toEqual([
            'review',
            'code-review',
        ])
    })
    it('keeps list order within a group', () => {
        expect(matchSlashCommands(cmds, 'c')).toEqual([
            'compact',
            'clear',
            'code-review',
            'cobrain',
        ])
        expect(matchSlashCommands(cmds, 'st')).toEqual([
            'superpowers:brainstorming',
            'bust',
        ])
    })
    it('puts a name typed in full above longer ones, however much those are used', () => {
        const names = ['compact-notes', 'autocompact', 'compact']
        const use = (n: string) => (n === 'compact' ? 0 : 9)
        expect(matchSlashCommands(names, 'compact', 50, use)).toEqual([
            'compact',
            'compact-notes',
            'autocompact',
        ])
    })
    it('matches case-insensitively and caps the list', () => {
        expect(matchSlashCommands(['Bust', 'bustle'], 'BU', 1)).toEqual([
            'Bust',
        ])
    })
    it('offers a name listed twice once', () => {
        expect(
            matchSlashCommands(['code-review', 'clear', 'code-review'], 'co'),
        ).toEqual(['code-review'])
    })
    it('orders by use inside each relevance group, never across groups', () => {
        const use: Record<string, number> = { cobrain: 9, 'code-review': 3 }
        expect(matchSlashCommands(cmds, 'c', 50, n => use[n] ?? 0)).toEqual([
            'cobrain',
            'code-review',
            'compact',
            'clear',
        ])
        // `cobrain` is used most but only contains `brain`, so the prefix-part match stays first.
        expect(matchSlashCommands(cmds, 'brain', 50, n => use[n] ?? 0)).toEqual(
            ['superpowers:brainstorming', 'cobrain'],
        )
    })
    it('orders an empty query by use alone, list order between equal uses', () => {
        const use: Record<string, number> = { bust: 5, review: 1 }
        expect(matchSlashCommands(cmds, '', 3, n => use[n] ?? 0)).toEqual([
            'bust',
            'review',
            'compact',
        ])
    })
    it('returns nothing when no name contains the query', () => {
        expect(matchSlashCommands(cmds, 'zzz')).toEqual([])
    })
})

describe('slashArgHint', () => {
    const hints: Record<string, string> = { bust: '[deep] [K] <goal>' }
    const hintFor = (n: string) => hints[n]
    it('shows once the command is followed by a space and nothing else', () => {
        expect(slashArgHint('/bust ', hintFor)).toBe('[deep] [K] <goal>')
        expect(slashArgHint('/bust   ', hintFor)).toBe('[deep] [K] <goal>')
    })
    it('hides while the command is still being typed, and once an argument starts', () => {
        expect(slashArgHint('/bust', hintFor)).toBeUndefined()
        expect(slashArgHint('/bust d', hintFor)).toBeUndefined()
        expect(slashArgHint('/bust \n', hintFor)).toBeUndefined()
    })
    it('hides for a command with no hint and for prose', () => {
        expect(slashArgHint('/clear ', hintFor)).toBeUndefined()
        expect(slashArgHint('hello ', hintFor)).toBeUndefined()
    })
    it('shows mid-message, at the caret, when nothing follows on the line', () => {
        expect(slashArgHint('then run /bust ', hintFor)).toBe(
            '[deep] [K] <goal>',
        )
        expect(slashArgHint('then /bust ', hintFor, '\nmore')).toBe(
            '[deep] [K] <goal>',
        )
        expect(slashArgHint('then /bust ', hintFor, 'the rest')).toBeUndefined()
        expect(slashArgHint('a/bust ', hintFor)).toBeUndefined()
    })
})

describe('slashTokenAt', () => {
    it('matches a / at the start of the message', () => {
        expect(slashTokenAt('/')).toEqual({ from: 0, query: '' })
        expect(slashTokenAt('/Bu')).toEqual({ from: 0, query: 'bu' })
    })
    it('matches a / after whitespace in the middle of the message', () => {
        expect(slashTokenAt('first do this then /')).toEqual({
            from: 19,
            query: '',
        })
        expect(slashTokenAt('hello /bu')).toEqual({ from: 6, query: 'bu' })
        expect(slashTokenAt('line one\n/re')).toEqual({ from: 9, query: 're' })
    })
    it('does not match a / inside a word, a url or a finished command', () => {
        expect(slashTokenAt('a/b')).toBeNull()
        expect(slashTokenAt('see http://x')).toBeNull()
        expect(slashTokenAt('/bust ')).toBeNull()
        expect(slashTokenAt('hello')).toBeNull()
    })
})

describe('leadingSlashCommand', () => {
    it('names the command a draft leads with', () => {
        expect(leadingSlashCommand('/bust deep x')).toBe('bust')
        expect(leadingSlashCommand('  /superpowers:brainstorming')).toBe(
            'superpowers:brainstorming',
        )
    })
    it('is null for prose and a mid-message slash', () => {
        expect(leadingSlashCommand('run /bust')).toBeNull()
        expect(leadingSlashCommand('')).toBeNull()
    })
    it('is null for a message that starts with a file path', () => {
        expect(leadingSlashCommand('/Users/test/vault/notes/a.pdf')).toBeNull()
        expect(leadingSlashCommand('/tmp/x.csv look at this')).toBeNull()
        expect(leadingSlashCommand('/bust/')).toBeNull()
        expect(leadingSlashCommand('/')).toBeNull()
    })
})

// A message of pasted file paths, one per line, sent with an image (T182).
const PATH_MESSAGE = `also attached a new credit score.

/Users/test/Downloads/Statement_122026_8020.pdf
/Users/test/Downloads/2026-12-15_transaction_download.csv
/Users/test/Downloads/Capital One 3.pdf`

describe('startsWithSlashCommand', () => {
    it('is true for a command, alone or with arguments', () => {
        expect(startsWithSlashCommand('/compact')).toBe(true)
        expect(startsWithSlashCommand('  /bust deep fix it')).toBe(true)
        expect(startsWithSlashCommand('/superpowers:brainstorming\nidea')).toBe(true)
    })
    it('is false for a path, however the message goes on', () => {
        expect(startsWithSlashCommand(PATH_MESSAGE.split('\n\n')[1])).toBe(false)
        expect(startsWithSlashCommand('/Users/test/Downloads/Capital One 1.pdf')).toBe(false)
        expect(startsWithSlashCommand('~/notes/a.md')).toBe(false)
    })
})

describe('slashImageRefusal', () => {
    it('lets paths go with an image', () => {
        expect(slashImageRefusal(PATH_MESSAGE, 1)).toBeNull()
        expect(slashImageRefusal(PATH_MESSAGE.split('\n\n')[1], 1)).toBeNull()
    })
    it('refuses a command with an image', () => {
        expect(slashImageRefusal('/compact', 1)).toContain(
            "Slash commands can't include image attachments",
        )
    })
    it('lets a command go without images', () => {
        expect(slashImageRefusal('/compact', 0)).toBeNull()
    })
})

describe('splitLeadingSkill', () => {
    it('splits the leading skill from the text after it', () => {
        expect(splitLeadingSkill('/bust fix the menu')).toEqual({
            skill: 'bust',
            rest: 'fix the menu',
        })
        expect(splitLeadingSkill('/superpowers:brainstorming')).toEqual({
            skill: 'superpowers:brainstorming',
            rest: '',
        })
        expect(splitLeadingSkill('/attach next\nsecond line')).toEqual({
            skill: 'attach',
            rest: 'next\nsecond line',
        })
    })
    it('leaves prose, a mid-message command and a pasted path alone', () => {
        for (const text of ['run /bust', '/Users/me/notes.md', 'plain', '/ x'])
            expect(splitLeadingSkill(text)).toEqual({ skill: null, rest: text })
    })
})

describe('slashCommandState', () => {
    const reported = ['compact', 'context', 'superpowers:brainstorming', 'mcp']

    test('a command the backend reported is known, case ignored', () => {
        expect(slashCommandState('compact', reported)).toBe('known')
        expect(slashCommandState('Compact', reported)).toBe('known')
        expect(slashCommandState('superpowers:brainstorming', reported)).toBe('known')
    })

    test("the app's own commands are known before any list arrives", () => {
        expect(slashCommandState('rename', undefined)).toBe('known')
        expect(slashCommandState('clear', [])).toBe('known')
    })

    test('a mistyped command is unknown once the backend has reported its commands', () => {
        expect(slashCommandState('copact', reported)).toBe('unknown')
    })

    test('nothing is called unknown before the backend reports its own commands', () => {
        expect(slashCommandState('copact', undefined)).toBeNull()
        expect(slashCommandState('copact', [])).toBeNull()
        expect(slashCommandState('copact', ['mcp'])).toBeNull()
    })

    test('a pasted path never reaches it: splitLeadingSkill keeps it prose', () => {
        for (const text of [
            '/Users/m/Downloads/report.pdf',
            '/tmp/x and more',
            '/copact/',
        ])
            expect(splitLeadingSkill(text).skill).toBeNull()
    })

    test("the backend's own additions match core's", () => {
        expect([...BACKEND_LOCAL_SLASH_COMMANDS]).toEqual([...LOCAL_SLASH_COMMANDS])
    })
})
