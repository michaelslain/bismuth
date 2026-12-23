import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { join } from 'path'
import { chmodSync, closeSync, lstatSync, openSync, readFileSync, readdirSync, statSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { randomBytes } from 'crypto'
import {
    listNotes,
    readNote,
    writeNote,
    deleteNote,
    findBacklinks,
    loadAllNotes,
    parseNoteRef,
    sanitizeFolder,
    isMemoryNoteVisibleToDaemon,
    noteDescription,
    memoryNotePath,
    type NoteFrontmatter,
} from '../src/graph.ts'
import { query, queryAnyWordFallback } from '../src/query.ts'

function makeTempDir(): string {
    return join(tmpdir(), `claude-bot-test-${randomBytes(8).toString('hex')}`)
}

describe('MemoryGraph', () => {
    let tempDir: string

    beforeEach(async () => {
        tempDir = makeTempDir()
        await Bun.spawn(['mkdir', '-p', tempDir]).exited
    })

    afterEach(async () => {
        await Bun.spawn(['rm', '-rf', tempDir]).exited
    })

    test('listNotes returns empty array when no notes exist', async () => {
        const notes = await listNotes(tempDir)
        expect(notes).toEqual([])
    })

    test('writeNote and readNote round-trip', async () => {
        const fm: NoteFrontmatter = {
            type: 'person',
            tags: ['friend', 'engineer'],
            created: '2026-04-01',
            updated: '2026-04-08',
        }
        await writeNote(
            'Alice',
            fm,
            'Alice is a software engineer. She knows [[Bob]].',
            tempDir,
        )

        const note = await readNote('Alice', tempDir)
        expect(note).not.toBeNull()
        expect(note!.name).toBe('Alice')
        expect(note!.frontmatter.type).toBe('person')
        expect(note!.frontmatter.tags).toEqual(['friend', 'engineer'])
        expect(note!.frontmatter.created).toBe('2026-04-01')
        expect(note!.frontmatter.updated).toBe('2026-04-08')
        expect(note!.content).toContain('Alice is a software engineer')
        expect(note!.backlinks).toContain('Bob')
    })

    test('readNote returns null for non-existent note', async () => {
        const note = await readNote('NonExistent', tempDir)
        expect(note).toBeNull()
    })

    // Visibility gate (docs/vault/visibility.md): memory notes carry an OPTIONAL `visibility`
    // frontmatter field, round-tripped through write/serialize/parse like every other field.
    test('visibility frontmatter round-trips through writeNote/readNote', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-01',
            updated: '2026-04-01',
            visibility: 'hidden',
        }
        await writeNote('Secret', fm, 'shh', tempDir)
        const note = await readNote('Secret', tempDir)
        expect(note!.frontmatter.visibility).toBe('hidden')
    })

    test('visibility is omitted from frontmatter when absent (the common case)', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-01',
            updated: '2026-04-01',
        }
        await writeNote('Public', fm, 'not a secret', tempDir)
        const note = await readNote('Public', tempDir)
        expect(note!.frontmatter.visibility).toBeUndefined()
    })

    test("isMemoryNoteVisibleToDaemon: true only when visibility is absent ('all')", async () => {
        const base = {
            type: 'fact' as const,
            tags: [],
            created: '2026-04-01',
            updated: '2026-04-01',
        }
        await writeNote('A', base, 'x', tempDir)
        await writeNote('B', { ...base, visibility: 'chat-only' }, 'x', tempDir)
        await writeNote('C', { ...base, visibility: 'hidden' }, 'x', tempDir)
        expect(
            isMemoryNoteVisibleToDaemon((await readNote('A', tempDir))!),
        ).toBe(true)
        expect(
            isMemoryNoteVisibleToDaemon((await readNote('B', tempDir))!),
        ).toBe(false)
        expect(
            isMemoryNoteVisibleToDaemon((await readNote('C', tempDir))!),
        ).toBe(false)
    })

    // The parser here is hand-rolled while core reads the same files with real YAML, so every
    // spelling YAML accepts must resolve on the same side of the line, and a head that cannot be
    // read must fail closed. Each case is a note core would treat as hidden.
    const head = (vis: string) =>
        `---\ntype: fact\ntags: [a]\ncreated: 2026-01-01\nupdated: 2026-01-01\n${vis}\n---\n\nSECRET\n`
    const FAIL_CLOSED: Array<[string, string]> = [
        ['quoted value', head('visibility: "hidden"')],
        ['single-quoted value', head("visibility: 'hidden'")],
        ['trailing comment', head('visibility: hidden # because')],
        ['quoted chat-only with comment', head('visibility: "chat-only" # c')],
        ['value on the next line', head('visibility:\n  hidden')],
        ['quoted key', head('"visibility": hidden')],
        ['mixed case', head('visibility: Hidden')],
        ['flow form', head('visibility: [hidden]')],
        ['unrecognised value', head('visibility: secret')],
        ['empty value', head('visibility:')],
        ['duplicate key, the stricter one wins', head('visibility: all\nvisibility: hidden')],
        [
            'fence that never closes',
            '---\ntype: fact\nvisibility: hidden\ntags: [a]\n\nSECRET\n',
        ],
        ['unclosed fence with no visibility line', '---\ntype: fact\n\nSECRET\n'],
    ]
    for (const [label, raw] of FAIL_CLOSED) {
        test(`isMemoryNoteVisibleToDaemon: ${label} is not visible`, async () => {
            await Bun.write(join(tempDir, 'N.md'), raw)
            const note = (await readNote('N', tempDir))!
            expect(isMemoryNoteVisibleToDaemon(note)).toBe(false)
        })
    }

    test('visibility spelled `all` (quoted, with a comment) stays visible', async () => {
        await Bun.write(join(tempDir, 'N.md'), head('visibility: "all" # open'))
        expect(
            isMemoryNoteVisibleToDaemon((await readNote('N', tempDir))!),
        ).toBe(true)
    })

    test('a note with no frontmatter at all stays visible', async () => {
        await Bun.write(join(tempDir, 'N.md'), 'just text\n')
        expect(
            isMemoryNoteVisibleToDaemon((await readNote('N', tempDir))!),
        ).toBe(true)
    })

    test('listNotes returns all written notes', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }
        await writeNote('NoteA', fm, 'Content A', tempDir)
        await writeNote('NoteB', fm, 'Content B', tempDir)

        const notes = await listNotes(tempDir)
        expect(notes.sort()).toEqual(['NoteA', 'NoteB'])
    })

    test('deleteNote removes a note', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }
        await writeNote('ToDelete', fm, 'Delete me', tempDir)
        const deleted = await deleteNote('ToDelete', tempDir)
        expect(deleted).toBe(true)

        const note = await readNote('ToDelete', tempDir)
        expect(note).toBeNull()
    })

    test('deleteNote returns false for non-existent note', async () => {
        const deleted = await deleteNote('Ghost', tempDir)
        expect(deleted).toBe(false)
    })

    test('findBacklinks finds notes linking to a given note', async () => {
        const fm: NoteFrontmatter = {
            type: 'person',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }
        await writeNote(
            'Alice',
            fm,
            'Alice knows [[Bob]] and [[Carol]].',
            tempDir,
        )
        await writeNote('Carol', fm, 'Carol is friends with [[Bob]].', tempDir)
        await writeNote('Bob', fm, 'Bob is a developer.', tempDir)

        const backlinks = await findBacklinks('Bob', tempDir)
        expect(backlinks.sort()).toEqual(['Alice', 'Carol'])
        expect(backlinks).not.toContain('Bob')
    })

    test('backlinks are extracted from content', async () => {
        const fm: NoteFrontmatter = {
            type: 'workflow',
            tags: ['process'],
            created: '2026-04-08',
            updated: '2026-04-08',
        }
        await writeNote(
            'Workflow',
            fm,
            'See [[Auth Module]] and [[Deploy Process]] for details.',
            tempDir,
        )
        const note = await readNote('Workflow', tempDir)
        expect(note!.backlinks.sort()).toEqual([
            'Auth Module',
            'Deploy Process',
        ])
    })

    test('tags with empty array serialize and parse correctly', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }
        await writeNote('EmptyTags', fm, 'No tags here.', tempDir)
        const note = await readNote('EmptyTags', tempDir)
        expect(note!.frontmatter.tags).toEqual([])
    })

    test('writeNote overwrites an existing note', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: ['old'],
            created: '2026-04-01',
            updated: '2026-04-01',
        }
        await writeNote('UpdateMe', fm, 'Original content', tempDir)

        const fm2: NoteFrontmatter = {
            type: 'fact',
            tags: ['new'],
            created: '2026-04-01',
            updated: '2026-04-08',
        }
        await writeNote('UpdateMe', fm2, 'Updated content', tempDir)

        const note = await readNote('UpdateMe', tempDir)
        expect(note!.frontmatter.tags).toEqual(['new'])
        expect(note!.content).toContain('Updated content')
        expect(note!.content).not.toContain('Original content')
    })

    test('duplicate backlinks are deduplicated', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }
        await writeNote(
            'DupLinks',
            fm,
            'See [[Alpha]] and again [[Alpha]] and [[Alpha]].',
            tempDir,
        )
        const note = await readNote('DupLinks', tempDir)
        expect(note!.backlinks).toEqual(['Alpha'])
    })

    test('findBacklinks returns empty array when no notes link to target', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }
        await writeNote('Solo', fm, 'This note has no backlinks.', tempDir)
        const backlinks = await findBacklinks('NonLinkedNote', tempDir)
        expect(backlinks).toEqual([])
    })

    test('backlinks with whitespace are trimmed', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }
        await writeNote(
            'SpacedLinks',
            fm,
            'See [[ Alice ]] and [[\tBob\t]] for details.',
            tempDir,
        )
        const note = await readNote('SpacedLinks', tempDir)
        expect(note!.backlinks.sort()).toEqual(['Alice', 'Bob'])
    })

    test('empty backlinks are filtered out', async () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }
        await writeNote('EmptyLink', fm, 'See [[]] and [[ ]] here.', tempDir)
        const note = await readNote('EmptyLink', tempDir)
        expect(note!.backlinks).toEqual([])
    })

    // ─── sanitizeName / notePath edge cases ───────────────────────────────────

    describe('sanitizeName edge cases', () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }

        test('name with forward slashes is sanitized to dashes', async () => {
            await writeNote('foo/bar/baz', fm, 'slash content', tempDir)
            // slashes become dashes, so the stored name should be readable back
            const note = await readNote('foo/bar/baz', tempDir)
            expect(note).not.toBeNull()
            expect(note!.content).toContain('slash content')
        })

        test('name with backslashes is sanitized to dashes', async () => {
            await writeNote('foo\\bar', fm, 'backslash content', tempDir)
            const note = await readNote('foo\\bar', tempDir)
            expect(note).not.toBeNull()
            expect(note!.content).toContain('backslash content')
        })

        test('name with .. traversal is sanitized safely', async () => {
            await writeNote(
                '../../etc/passwd',
                fm,
                'traversal content',
                tempDir,
            )
            // The file must land inside tempDir — just confirm we can round-trip it
            const note = await readNote('../../etc/passwd', tempDir)
            expect(note).not.toBeNull()
            expect(note!.content).toContain('traversal content')
        })

        test('name that is all dots throws Invalid note name', async () => {
            await expect(
                async () => await writeNote('...', fm, 'dots', tempDir),
            ).toThrow('Invalid note name')
        })

        test('name that is all dashes throws Invalid note name', async () => {
            await expect(
                async () => await writeNote('---', fm, 'dashes', tempDir),
            ).toThrow('Invalid note name')
        })

        test('name with leading dot has dot stripped', async () => {
            await writeNote('.hidden', fm, 'hidden content', tempDir)
            // leading dot is stripped by sanitizeName, so reading ".hidden" should work
            const note = await readNote('.hidden', tempDir)
            expect(note).not.toBeNull()
            expect(note!.content).toContain('hidden content')
        })

        test('name with .md extension is not double-extended', async () => {
            await writeNote('note.md', fm, 'md name content', tempDir)
            // notePath should not produce note.md.md
            const notes = await listNotes(tempDir)
            const mdMdCount = notes.filter(n => n.endsWith('.md')).length
            expect(mdMdCount).toBe(0) // listNotes strips .md, so none should end in .md
            const note = await readNote('note.md', tempDir)
            expect(note).not.toBeNull()
            expect(note!.content).toContain('md name content')
        })

        test('name with spaces is accepted', async () => {
            await writeNote('my note name', fm, 'spaced content', tempDir)
            const note = await readNote('my note name', tempDir)
            expect(note).not.toBeNull()
            expect(note!.content).toContain('spaced content')
        })

        test('empty string name throws Invalid note name', async () => {
            await expect(
                async () => await writeNote('', fm, 'empty name', tempDir),
            ).toThrow('Invalid note name')
        })
    })

    // ─── Frontmatter parsing edge cases ────────────────────────────────────────

    describe('frontmatter parsing edge cases', () => {
        test('note with no tags round-trips as empty array', async () => {
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags: [],
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            await writeNote('NoTags', fm, 'no tags', tempDir)
            const note = await readNote('NoTags', tempDir)
            expect(note!.frontmatter.tags).toEqual([])
        })

        test('note with single tag round-trips as array', async () => {
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags: ['solo'],
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            await writeNote('SingleTag', fm, 'one tag', tempDir)
            const note = await readNote('SingleTag', tempDir)
            expect(note!.frontmatter.tags).toEqual(['solo'])
        })

        test('note with many tags round-trips correctly', async () => {
            const tags = ['alpha', 'beta', 'gamma', 'delta', 'epsilon']
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags,
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            await writeNote('ManyTags', fm, 'many tags', tempDir)
            const note = await readNote('ManyTags', tempDir)
            expect(note!.frontmatter.tags).toEqual(tags)
        })

        test('content containing --- on its own line does not break frontmatter parsing', async () => {
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags: ['test'],
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            const content = 'Above the line\n---\nBelow the line'
            await writeNote('DashDivider', fm, content, tempDir)
            const note = await readNote('DashDivider', tempDir)
            expect(note).not.toBeNull()
            // Type should still parse correctly from frontmatter
            expect(note!.frontmatter.type).toBe('fact')
            expect(note!.frontmatter.tags).toEqual(['test'])
        })

        test('very long content (1000+ chars) round-trips correctly', async () => {
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags: [],
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            const longContent = 'A'.repeat(500) + ' middle ' + 'B'.repeat(500)
            await writeNote('LongNote', fm, longContent, tempDir)
            const note = await readNote('LongNote', tempDir)
            expect(note).not.toBeNull()
            expect(note!.content).toContain('A'.repeat(500))
            expect(note!.content).toContain('middle')
            expect(note!.content).toContain('B'.repeat(500))
        })

        test('content with special characters, unicode, emoji, backticks round-trips correctly', async () => {
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags: [],
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            const content =
                'Unicode: 日本語 中文 한국어\nEmoji: 🎉🚀💾\nBackticks: `code` ```block```\nSymbols: <>&"\'\\'
            await writeNote('SpecialChars', fm, content, tempDir)
            const note = await readNote('SpecialChars', tempDir)
            expect(note).not.toBeNull()
            expect(note!.content).toContain('日本語')
            expect(note!.content).toContain('🎉')
            expect(note!.content).toContain('`code`')
        })
    })

    // ─── loadAllNotes ──────────────────────────────────────────────────────────

    describe('loadAllNotes', () => {
        test('returns empty array for empty directory', async () => {
            const notes = await loadAllNotes(tempDir)
            expect(notes).toEqual([])
        })

        test('returns all notes in the directory', async () => {
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags: [],
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            await writeNote('NoteOne', fm, 'content one', tempDir)
            await writeNote('NoteTwo', fm, 'content two', tempDir)
            await writeNote('NoteThree', fm, 'content three', tempDir)

            const notes = await loadAllNotes(tempDir)
            expect(notes).toHaveLength(3)
            const names = notes.map(n => n.name).sort()
            expect(names).toEqual(['NoteOne', 'NoteThree', 'NoteTwo'])
        })

        test('ignores non-.md files in the directory', async () => {
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags: [],
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            await writeNote('RealNote', fm, 'real content', tempDir)
            // Write a non-.md file directly
            await Bun.write(join(tempDir, 'not-a-note.txt'), 'plain text file')
            await Bun.write(join(tempDir, 'config.json'), '{"key": "value"}')

            const notes = await loadAllNotes(tempDir)
            expect(notes).toHaveLength(1)
            expect(notes[0]!.name).toBe('RealNote')
        })

        test('handles mix of valid and files with missing frontmatter', async () => {
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags: ['valid'],
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            await writeNote('ValidNote', fm, 'valid content', tempDir)
            // Write a .md file with no frontmatter directly
            await Bun.write(
                join(tempDir, 'raw-content.md'),
                'Just raw content, no frontmatter.',
            )

            const notes = await loadAllNotes(tempDir)
            expect(notes).toHaveLength(2)
            const validNote = notes.find(n => n.name === 'ValidNote')
            const rawNote = notes.find(n => n.name === 'raw-content')
            expect(validNote!.frontmatter.tags).toEqual(['valid'])
            // raw note falls back to defaults
            expect(rawNote!.frontmatter.type).toBe('fact')
            expect(rawNote!.content).toContain('Just raw content')
        })
    })

    // ─── Concurrent operations ─────────────────────────────────────────────────

    describe('concurrent operations', () => {
        test('writing two notes concurrently both succeed', async () => {
            const fm: NoteFrontmatter = {
                type: 'fact',
                tags: [],
                created: '2026-04-08',
                updated: '2026-04-08',
            }
            await Promise.all([
                writeNote('Concurrent1', fm, 'concurrent content one', tempDir),
                writeNote('Concurrent2', fm, 'concurrent content two', tempDir),
            ])

            const note1 = await readNote('Concurrent1', tempDir)
            const note2 = await readNote('Concurrent2', tempDir)
            expect(note1).not.toBeNull()
            expect(note2).not.toBeNull()
            expect(note1!.content).toContain('concurrent content one')
            expect(note2!.content).toContain('concurrent content two')
        })

        test('deleting a note that does not exist returns false without throwing', async () => {
            const result = await deleteNote('AbsolutelyDoesNotExist', tempDir)
            expect(result).toBe(false)
        })
    })

    // ─── Folder support ────────────────────────────────────────────────────────

    describe('folder support', () => {
        const fm: NoteFrontmatter = {
            type: 'fact',
            tags: [],
            created: '2026-04-08',
            updated: '2026-04-08',
        }

        test('parseNoteRef splits folder-prefixed and bare references', () => {
            expect(parseNoteRef('foo')).toEqual({ name: 'foo' })
            expect(parseNoteRef('moltbook/foo')).toEqual({
                folder: 'moltbook',
                name: 'foo',
            })
            expect(parseNoteRef('moltbook/foo.md')).toEqual({
                folder: 'moltbook',
                name: 'foo',
            })
            expect(parseNoteRef('/foo')).toEqual({ name: 'foo' })
        })

        test('sanitizeFolder rejects unsafe input and accepts simple names', () => {
            expect(sanitizeFolder()).toBe('')
            expect(sanitizeFolder('')).toBe('')
            expect(sanitizeFolder('..')).toBe('')
            expect(sanitizeFolder('moltbook')).toBe('moltbook')
            expect(sanitizeFolder('daily-notes')).toBe('daily-notes')
            expect(sanitizeFolder('foo/bar')).toBe('foo-bar')
        })

        test('writeNote and readNote round-trip a folder note', async () => {
            await writeNote(
                'voting-standards',
                fm,
                'Voting rules.',
                tempDir,
                'moltbook',
            )
            const note = await readNote('voting-standards', tempDir, 'moltbook')
            expect(note).not.toBeNull()
            expect(note!.name).toBe('moltbook/voting-standards')
            expect(note!.content).toContain('Voting rules.')
        })

        test('readNote accepts folder-prefixed name without folder param', async () => {
            await writeNote(
                'voting-standards',
                fm,
                'Voting rules.',
                tempDir,
                'moltbook',
            )
            const note = await readNote('moltbook/voting-standards', tempDir)
            expect(note).not.toBeNull()
            expect(note!.name).toBe('moltbook/voting-standards')
        })

        test('deleteNote with folder', async () => {
            await writeNote('v1', fm, 'x', tempDir, 'moltbook')
            const deleted = await deleteNote('v1', tempDir, 'moltbook')
            expect(deleted).toBe(true)
            const gone = await readNote('v1', tempDir, 'moltbook')
            expect(gone).toBeNull()
        })

        test('deleteNote accepts folder-prefixed name without folder param', async () => {
            await writeNote('v1', fm, 'x', tempDir, 'moltbook')
            const deleted = await deleteNote('moltbook/v1', tempDir)
            expect(deleted).toBe(true)
        })

        test('listNotes scoped to a folder returns folder-prefixed names', async () => {
            await writeNote('rootnote', fm, 'root', tempDir)
            await writeNote('a', fm, 'a', tempDir, 'moltbook')
            await writeNote('b', fm, 'b', tempDir, 'moltbook')
            const scoped = await listNotes(tempDir, 'moltbook')
            expect(scoped.sort()).toEqual(['moltbook/a', 'moltbook/b'])
        })

        test('listNotes without folder returns root + folder-prefixed names', async () => {
            await writeNote('rootnote', fm, 'root', tempDir)
            await writeNote('a', fm, 'a', tempDir, 'moltbook')
            await writeNote('b', fm, 'b', tempDir, 'daily')
            const all = await listNotes(tempDir)
            expect(all.sort()).toEqual(['daily/b', 'moltbook/a', 'rootnote'])
        })

        test('listNotes with non-existent folder returns empty array', async () => {
            const result = await listNotes(tempDir, 'nope')
            expect(result).toEqual([])
        })

        test("loadAllNotes scoped to folder returns only that folder's notes", async () => {
            await writeNote('rootnote', fm, 'root content', tempDir)
            await writeNote('a', fm, 'moltbook a', tempDir, 'moltbook')
            await writeNote('b', fm, 'moltbook b', tempDir, 'moltbook')
            const scoped = await loadAllNotes(tempDir, 'moltbook')
            expect(scoped).toHaveLength(2)
            const names = scoped.map(n => n.name).sort()
            expect(names).toEqual(['moltbook/a', 'moltbook/b'])
        })

        test('loadAllNotes recursive returns all notes with proper prefixes', async () => {
            await writeNote('rootnote', fm, 'root content', tempDir)
            await writeNote('a', fm, 'moltbook a', tempDir, 'moltbook')
            const all = await loadAllNotes(tempDir)
            const byName = Object.fromEntries(all.map(n => [n.name, n]))
            expect(byName['rootnote']).toBeDefined()
            expect(byName['moltbook/a']).toBeDefined()
        })

        test('path traversal is still blocked with folder set', async () => {
            // Folder that fully sanitizes to "" must throw
            await expect(
                async () => await writeNote('foo', fm, 'bad', tempDir, '..'),
            ).toThrow()
            // Folder with traversal-prefix sanitizes safely; file must land inside tempDir
            await writeNote('foo', fm, 'sanitized', tempDir, '../escape')
            const escaped = await Bun.file(
                join(tempDir, '..', 'foo.md'),
            ).exists()
            expect(escaped).toBe(false)
            const note = await readNote('foo', tempDir, '../escape')
            expect(note).not.toBeNull()
            expect(note!.content).toContain('sanitized')
        })

        test('backlinks resolve across folders by bare name', async () => {
            await writeNote('alice', fm, 'Alice profile.', tempDir, 'people')
            await writeNote(
                'intro',
                fm,
                'Welcome, see [[alice]] for details.',
                tempDir,
                'moltbook',
            )
            await writeNote('notes', fm, 'Refer to [[alice]].', tempDir)
            const backlinks = await findBacklinks('alice', tempDir)
            expect(backlinks.sort()).toEqual(['moltbook/intro', 'notes'])
        })

        test('findBacklinks accepts folder-prefixed target', async () => {
            await writeNote('alice', fm, 'Alice profile.', tempDir, 'people')
            await writeNote('intro', fm, 'See [[alice]].', tempDir)
            const backlinks = await findBacklinks('people/alice', tempDir)
            expect(backlinks).toEqual(['intro'])
        })

        test('writing the same name in different folders creates distinct notes', async () => {
            await writeNote('foo', fm, 'moltbook foo', tempDir, 'moltbook')
            await writeNote('foo', fm, 'daily foo', tempDir, 'daily')
            const m = await readNote('foo', tempDir, 'moltbook')
            const d = await readNote('foo', tempDir, 'daily')
            expect(m!.content).toContain('moltbook foo')
            expect(d!.content).toContain('daily foo')
        })

        test('readNote with explicit folder overrides any prefix in name', async () => {
            await writeNote('foo', fm, 'in moltbook', tempDir, 'moltbook')
            // Explicit folder param wins; "name" used as-is (no slashes inside)
            const note = await readNote('foo', tempDir, 'moltbook')
            expect(note!.content).toContain('in moltbook')
        })
    })
})

describe('note description', () => {
    let dir: string
    beforeEach(() => {
        dir = makeTempDir()
    })
    afterEach(async () => {
        await Bun.spawn(['rm', '-rf', dir]).exited
    })
    const fm = (description?: string): NoteFrontmatter => ({
        type: 'fact',
        tags: [],
        created: '2026-04-01',
        updated: '2026-04-01',
        ...(description !== undefined ? { description } : {}),
    })

    test('description round-trips through write/read, including awkward values', async () => {
        for (const d of [
            'Plain one line',
            'Has: a colon and # a hash',
            '[looks like an array]',
            '"quoted" start',
            "it's fine",
        ]) {
            await writeNote('D', fm(d), 'body', dir)
            expect((await readNote('D', dir))!.frontmatter.description).toBe(d)
        }
    })

    test('an empty description is omitted from the file', async () => {
        await writeNote('D', fm(''), 'body', dir)
        expect(await Bun.file(join(dir, 'D.md')).text()).not.toContain('description')
        expect((await readNote('D', dir))!.frontmatter.description).toBeUndefined()
    })

    test('noteDescription prefers the field, else the first prose sentence', async () => {
        await writeNote('A', fm('Explicit summary'), 'ignored body.', dir)
        await writeNote(
            'B',
            fm(),
            '# Title\n\n```\ncode here.\n```\n\n- **Bold** point about [[Other]] and `x`. Second sentence.',
            dir,
        )
        expect(noteDescription((await readNote('A', dir))!)).toBe('Explicit summary')
        expect(noteDescription((await readNote('B', dir))!)).toBe(
            'Bold point about Other and x.',
        )
    })

    test('noteDescription skips labels and heading-like lines', async () => {
        const cases: [string, string][] = [
            ['The Daemon Is:\nIt runs hourly. More.', 'It runs hourly.'],
            ['Status: Fully active and operational. Extra.', 'Fully active and operational.'],
            ['Last Updated: 2026-07-10 (by dream)\nThe real fact here.', '2026-07-10 (by dream)'],
            ['CRITICAL UPDATE (June 21, 2026): The vault moved. Later.', 'The vault moved.'],
        ]
        for (const [i, [body, want]] of cases.entries()) {
            await writeNote(`S${i}`, fm(), body, dir)
            expect(noteDescription((await readNote(`S${i}`, dir))!)).toBe(want)
        }
    })

    test('noteDescription is capped at 160 chars', async () => {
        await writeNote('L', fm(), 'word '.repeat(100), dir)
        expect(noteDescription((await readNote('L', dir))!).length).toBeLessThanOrEqual(160)
    })
})

describe('notes written by hand', () => {
    let dir: string
    beforeEach(async () => {
        dir = makeTempDir()
        await Bun.spawn(['mkdir', '-p', join(dir, 'f--g')]).exited
    })
    afterEach(async () => {
        await Bun.spawn(['rm', '-rf', dir]).exited
    })

    test('quoted scalars and a block list of tags read like the plain forms', async () => {
        await Bun.write(
            join(dir, 'pref.md'),
            '---\ntype: "preference"\ntags:\n  - x\n\n  - "a, b"\ncreated: \'2026-04-01\'\nupdated: "2026-05-01"\n---\n\nbody\n',
        )
        await Bun.write(join(dir, 'flow.md'), '---\ntype: fact\ntags: ["a, b", \'c\', rock\'n\'roll]\n---\n\nbody\n')
        const note = (await readNote('pref', dir))!
        expect(note.frontmatter).toEqual({
            type: 'preference',
            tags: ['x', 'a, b'],
            created: '2026-04-01',
            updated: '2026-05-01',
        })
        expect((await readNote('flow', dir))!.frontmatter.tags).toEqual(['a, b', 'c', "rock'n'roll"])
        // a rewrite keeps a tag that holds a comma as one tag
        await writeNote('pref', note.frontmatter, note.content, dir)
        expect((await readNote('pref', dir))!.frontmatter).toEqual(note.frontmatter)
    })

    test('every listed note loads, under its name on disk', async () => {
        const names = ['a--b', 'trail-', 'v..2', 'f--g/c--d']
        for (const n of names) await Bun.write(join(dir, `${n}.md`), `---\ntype: fact\n---\n\nbody of ${n}\n`)
        const notes = await loadAllNotes(dir)
        expect(notes.map(n => n.name).sort()).toEqual([...names].sort())
        expect(memoryNotePath('a--b', dir)).toBe(join(dir, 'a--b.md'))
        // writing and deleting by that name act on that file, not on a sanitised twin
        await writeNote('a--b', notes[0]!.frontmatter, 'rewritten', dir)
        expect(await Bun.file(join(dir, 'a--b.md')).text()).toContain('rewritten')
        expect(await Bun.file(join(dir, 'a-b.md')).exists()).toBe(false)
        expect(await deleteNote('f--g/c--d', dir)).toBe(true)
        // a name with no file yet is sanitised
        expect(memoryNotePath('new--name', dir)).toBe(join(dir, 'new-name.md'))
        expect(memoryNotePath('../x', dir)).toBe(join(dir, 'x.md'))
    })

    test('a folder is read under the name a write gives it', async () => {
        await Bun.write(join(dir, 'f--g', 'old.md'), '---\ntype: fact\n---\n\nkiwi pie\n')
        await writeNote('new', { type: 'fact', tags: [], created: '2026-01-01', updated: '2026-01-01' }, 'kiwi jam', dir, 'f--g')
        const both = ['f--g/new', 'f--g/old']
        expect((await listNotes(dir, 'f--g')).sort()).toEqual(both)
        expect((await loadAllNotes(dir, 'f--g')).map(n => n.name).sort()).toEqual(both)
        expect((await query('kiwi', dir, 'f--g')).map(n => n.name).sort()).toEqual(both)
        expect((await queryAnyWordFallback('kiwi', dir, 'f--g')).notes.map(n => n.name).sort()).toEqual(both)
    })

    test('a folder name never reaches outside the memory dir', async () => {
        const outside = `${dir}-outside`
        await Bun.write(join(outside, 'secret.md'), '---\ntype: fact\n---\n\nkiwi\n')
        for (const folder of ['..', `../${outside.split('/').pop()}`, outside]) {
            expect((await listNotes(dir, folder)).filter(n => n.includes('secret'))).toEqual([])
            expect(await query('kiwi', dir, folder)).toEqual([])
        }
        await Bun.spawn(['rm', '-rf', outside]).exited
    })
})

describe('writing over a note', () => {
    let dir: string
    const fm: NoteFrontmatter = { type: 'fact', tags: ['t'], created: '2026-01-01', updated: '2026-02-02' }
    beforeEach(async () => {
        dir = makeTempDir()
        await Bun.spawn(['mkdir', '-p', dir]).exited
    })
    afterEach(async () => {
        await Bun.spawn(['rm', '-rf', dir]).exited
    })

    test('replaces the file whole, so the old contents are never cut short', async () => {
        await writeNote('n', fm, 'old body', dir)
        const reader = openSync(join(dir, 'n.md'), 'r')
        try {
            await writeNote('n', fm, 'new body', dir)
            expect(readFileSync(reader, 'utf8')).toContain('old body')
        } finally {
            closeSync(reader)
        }
        expect((await readNote('n', dir))!.content).toBe('new body')
        expect(readdirSync(dir)).toEqual(['n.md'])
    })

    test('a symlinked note stays a link, and keeps its mode', async () => {
        await writeNote('real', fm, 'old body', join(dir, 'elsewhere'))
        chmodSync(join(dir, 'elsewhere', 'real.md'), 0o600)
        symlinkSync(join(dir, 'elsewhere', 'real.md'), join(dir, 'linked.md'))
        await writeNote('linked', fm, 'new body', dir)
        expect(lstatSync(join(dir, 'linked.md')).isSymbolicLink()).toBe(true)
        expect(readFileSync(join(dir, 'elsewhere', 'real.md'), 'utf8')).toContain('new body')
        expect(statSync(join(dir, 'elsewhere', 'real.md')).mode & 0o777).toBe(0o600)
    })

    test('keeps the frontmatter keys it does not know', async () => {
        const unknown = '# mine\naliases:\n- al\n- ally\nsource:\n  type: chat\n  updated: never\nscore: 3'
        await Bun.write(
            join(dir, 'n.md'),
            `---\ntype: person\ntags:\n  - old\n${unknown}\ncreated: 2026-01-01\nupdated: 2026-01-01\n---\n\nbody\n`,
        )
        const read = (await readNote('n', dir))!
        expect(read.frontmatter.type).toBe('person')
        expect(read.frontmatter.updated).toBe('2026-01-01')
        await writeNote('n', fm, 'new body', dir)
        const raw = readFileSync(join(dir, 'n.md'), 'utf8')
        expect(raw).toContain(unknown)
        expect(raw).not.toContain('- old')
        expect((await readNote('n', dir))!.frontmatter).toEqual(fm)
        // and again: nothing is doubled
        await writeNote('n', fm, 'third', dir)
        expect(readFileSync(join(dir, 'n.md'), 'utf8').split('aliases:')).toHaveLength(2)
    })
})
