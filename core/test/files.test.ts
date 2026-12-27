import { tempDir } from './helpers'
import { test, expect, afterEach } from 'bun:test'
import { mkdirSync, existsSync, readdirSync, rmSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import {
    listMarkdown,
    listTree,
    moveEntry,
    readNote,
    writeNote,
    deleteEntry,
    createEntry,
    appendBinary,
    createBinary,
    uniqueAssetPath,
} from '../src/files'
import { AppError } from '../src/error'

const created: string[] = []

afterEach(() => {
    for (const d of created.splice(0)) {
        try {
            rmSync(d, { recursive: true, force: true })
        } catch {
            /* */
        }
    }
})

test('lists markdown relative paths, reads and writes notes', async () => {
    const dir = tempDir('bismuth-files-')
    created.push(dir)
    mkdirSync(join(dir, 'projects'))
    await writeNote(dir, 'a.md', '# A')
    await writeNote(dir, 'projects/b.md', '# B')
    await writeNote(dir, 'notes.txt', 'ignore me')
    const rels = (await listMarkdown(dir)).sort()
    expect(rels).toEqual(['a.md', 'projects/b.md'])
    expect(await readNote(dir, 'projects/b.md')).toBe('# B')
})

test('empty directory returns empty list', async () => {
    const dir = tempDir('bismuth-files-empty-')
    created.push(dir)
    const files = await listMarkdown(dir)
    expect(files).toEqual([])
})

test('ignores non-markdown files', async () => {
    const dir = tempDir('bismuth-files-mixed-')
    created.push(dir)
    await writeNote(dir, 'note.md', 'content')
    Bun.file(join(dir, 'image.png')).writer().write('binary')
    Bun.file(join(dir, 'doc.txt')).writer().write('text')
    const files = await listMarkdown(dir)
    expect(files).toEqual(['note.md'])
})

test('handles filenames with special characters', async () => {
    const dir = tempDir('bismuth-special-')
    created.push(dir)
    await writeNote(dir, 'note-with-dashes.md', 'content')
    await writeNote(dir, 'note_with_underscores.md', 'content')
    await writeNote(dir, 'note (1).md', 'content')
    const files = await listMarkdown(dir)
    expect(files.length).toBe(3)
})

test('markdown listing ignores non-markdown files', async () => {
    const dir = tempDir('bismuth-md-only-')
    created.push(dir)
    await writeNote(dir, 'note.md', '')
    await writeNote(dir, 'another.md', '')
    const files = await listMarkdown(dir)
    expect(files.length).toBe(2)
    expect(files.every(f => f.endsWith('.md'))).toBe(true)
})

test('readNote preserves exact file content', async () => {
    const dir = tempDir('bismuth-exact-')
    created.push(dir)
    const content = 'Line 1\nLine 2\nLine 3\n\nWith blank lines'
    await writeNote(dir, 'exact.md', content)
    const read = await readNote(dir, 'exact.md')
    expect(read).toBe(content)
})

test('multiple writes to same file overwrite', async () => {
    const dir = tempDir('bismuth-overwrite-')
    created.push(dir)
    await writeNote(dir, 'file.md', 'First')
    await writeNote(dir, 'file.md', 'Second')
    const read = await readNote(dir, 'file.md')
    expect(read).toBe('Second')
})

test('handles unicode content in markdown', async () => {
    const dir = tempDir('bismuth-unicode-')
    created.push(dir)
    const content = 'Unicode: 你好世界 🚀 مرحبا'
    await writeNote(dir, 'unicode.md', content)
    const read = await readNote(dir, 'unicode.md')
    expect(read).toBe(content)
})

test('deeply nested directories work', async () => {
    const dir = tempDir('bismuth-deep-')
    created.push(dir)
    await writeNote(dir, 'a/b/c/d/e/f.md', 'deep content')
    const files = await listMarkdown(dir)
    expect(files).toContain('a/b/c/d/e/f.md')
})

test('listTree surfaces the `icon` frontmatter property', async () => {
    const dir = tempDir('bismuth-tree-icon-')
    created.push(dir)
    await writeNote(dir, 'plain.md', '# Plain')
    await writeNote(dir, 'fancy.md', '---\nicon: 🚀\n---\n# Fancy')
    const entries = (await listTree(dir)).sort((a, b) =>
        a.path.localeCompare(b.path),
    )
    expect(entries).toEqual([
        { path: 'fancy.md', icon: '🚀', kind: 'file' },
        { path: 'plain.md', kind: 'file' },
    ])
})

test('listTree ignores a non-string icon value', async () => {
    const dir = tempDir('bismuth-tree-badicon-')
    created.push(dir)
    await writeNote(dir, 'note.md', '---\nicon: [not, a, string]\n---\n# Note')
    const entries = await listTree(dir)
    expect(entries).toEqual([{ path: 'note.md', kind: 'file' }])
})

test('listTree surfaces the `visibility` frontmatter property (raw, pre-cascade)', async () => {
    const dir = tempDir('bismuth-tree-visibility-')
    created.push(dir)
    await writeNote(dir, 'plain.md', '# Plain')
    await writeNote(dir, 'hidden.md', '---\nvisibility: hidden\n---\n# Hidden')
    await writeNote(
        dir,
        'chat-only.md',
        '---\nvisibility: chat-only\n---\n# Chat only',
    )
    await writeNote(
        dir,
        'override.md',
        '---\nvisibility: all\n---\n# Explicit override',
    )
    const entries = (await listTree(dir)).sort((a, b) =>
        a.path.localeCompare(b.path),
    )
    expect(entries).toEqual([
        { path: 'chat-only.md', kind: 'file', visibility: 'chat-only' },
        { path: 'hidden.md', kind: 'file', visibility: 'hidden' },
        { path: 'override.md', kind: 'file', visibility: 'all' },
        { path: 'plain.md', kind: 'file' },
    ])
})

test('listTree ignores an invalid visibility value', async () => {
    const dir = tempDir('bismuth-tree-badvisibility-')
    created.push(dir)
    await writeNote(dir, 'note.md', '---\nvisibility: nonsense\n---\n# Note')
    const entries = await listTree(dir)
    expect(entries).toEqual([{ path: 'note.md', kind: 'file' }])
})

// Guards the concurrent-frontmatter-read refactor: a cold call (every note is an iconCache miss,
// so all 100 frontmatter reads race through mapWithConcurrency) and a warm call (every note now
// hits the just-populated cache, so none of them touch the concurrent path at all) must produce
// the IDENTICAL array — same entries, same PROPERTIES, and, deliberately unsorted, the same
// ORDER. Order is the sharp edge: the warm call can only ever emit entries in walk order (it never
// invokes the concurrent map), so if a bug let the cold call's output order follow read-COMPLETION
// order instead of the `entries` walk order, cold and warm would diverge under this vault's real
// concurrency (mixed-depth folders, 32-wide fan-out) far more reliably than any single-note test
// could show — a single miss has nothing to race against.
test('listTree cold and warm reads are identical (content, properties, and walk order)', async () => {
    const dir = tempDir('bismuth-tree-coldwarm-')
    created.push(dir)
    const folders = ['', 'alpha', 'beta', 'alpha/nested']
    for (let i = 0; i < 100; i++) {
        const folder = folders[i % folders.length]
        const rel = folder ? `${folder}/note${i}.md` : `note${i}.md`
        // One quarter of the notes (every 4th) carry both icon and visibility frontmatter;
        // the rest are plain — mirroring a real vault's mix of decorated and undecorated notes.
        const content =
            i % 4 === 0
                ? `---\nicon: 🔥\nvisibility: hidden\n---\n# Note ${i}`
                : `# Note ${i}`
        await writeNote(dir, rel, content)
    }

    const cold = await listTree(dir)
    const warm = await listTree(dir)
    expect(warm).toEqual(cold)

    // Sanity: the mix landed as intended (25 decorated, 75 plain, all 100 present + dir entries).
    const files = cold.filter(e => e.kind === 'file')
    expect(files.length).toBe(100)
    expect(files.filter(e => e.icon === '🔥').length).toBe(25)
    expect(files.filter(e => e.visibility === 'hidden').length).toBe(25)
    const decorated = files.find(e => e.path === 'note0.md')
    expect(decorated).toEqual({
        path: 'note0.md',
        kind: 'file',
        icon: '🔥',
        visibility: 'hidden',
    })
    const plain = files.find(e => e.path.endsWith('note1.md'))
    expect(plain?.icon).toBeUndefined()
    expect(plain?.visibility).toBeUndefined()
})

test('listTree includes directories and excludes dot-dirs like .trash', async () => {
    const dir = tempDir('bismuth-tree-dirs-')
    created.push(dir)
    await writeNote(dir, 'top.md', '# Top')
    await writeNote(dir, 'projects/inner.md', '# Inner')
    mkdirSync(join(dir, 'empty-folder'))
    mkdirSync(join(dir, '.trash'))
    await writeNote(dir, '.trash/deleted.md', '# Deleted')
    const entries = (await listTree(dir)).sort((a, b) =>
        a.path.localeCompare(b.path),
    )
    const paths = entries.map(e => e.path)
    expect(paths).toEqual([
        'empty-folder',
        'projects',
        'projects/inner.md',
        'top.md',
    ])
    expect(entries.find(e => e.path === 'empty-folder')).toEqual({
        path: 'empty-folder',
        kind: 'dir',
    })
})

test('listTree omits unsupported files but surfaces images as openable rows', async () => {
    const dir = tempDir('bismuth-tree-nonmd-')
    created.push(dir)
    await writeNote(dir, 'note.md', '# Note')
    await Bun.write(join(dir, 'data.txt'), 'text') // unsupported → omitted
    await Bun.write(join(dir, 'photo.png'), 'binary') // image → annotatable markup surface
    const paths = (await listTree(dir)).map(e => e.path).sort()
    expect(paths).toEqual(['note.md', 'photo.png'])
})

test('moveEntry renames a file within the same folder', async () => {
    const dir = tempDir('bismuth-move-rename-')
    created.push(dir)
    await writeNote(dir, 'old.md', '# Content')
    moveEntry(dir, 'old.md', 'new.md')
    expect(await readNote(dir, 'new.md')).toBe('# Content')
    expect(existsSync(join(dir, 'old.md'))).toBe(false)
})

test('moveEntry moves a file into another folder, creating it', async () => {
    const dir = tempDir('bismuth-move-into-')
    created.push(dir)
    await writeNote(dir, 'note.md', '# N')
    moveEntry(dir, 'note.md', 'archive/note.md')
    expect(await readNote(dir, 'archive/note.md')).toBe('# N')
})

test('moveEntry moves a whole folder with its children', async () => {
    const dir = tempDir('bismuth-move-folder-')
    created.push(dir)
    await writeNote(dir, 'proj/a.md', '# A')
    await writeNote(dir, 'proj/b.md', '# B')
    moveEntry(dir, 'proj', 'archive/proj')
    expect(await readNote(dir, 'archive/proj/a.md')).toBe('# A')
    expect(await readNote(dir, 'archive/proj/b.md')).toBe('# B')
})

test('moveEntry rejects an existing destination (no overwrite)', async () => {
    const dir = tempDir('bismuth-move-collide-')
    created.push(dir)
    await writeNote(dir, 'a.md', '# A')
    await writeNote(dir, 'b.md', '# B')
    expect(() => moveEntry(dir, 'a.md', 'b.md')).toThrow()
    expect(await readNote(dir, 'b.md')).toBe('# B')
})

test('moveEntry rejects moving a folder into its own descendant', async () => {
    const dir = tempDir('bismuth-move-cycle-')
    created.push(dir)
    await writeNote(dir, 'parent/x.md', '# X')
    expect(() => moveEntry(dir, 'parent', 'parent/child')).toThrow()
})

test('moveEntry rejects a missing source', async () => {
    const dir = tempDir('bismuth-move-missing-')
    created.push(dir)
    expect(() => moveEntry(dir, 'nope.md', 'yep.md')).toThrow()
})

// Case-only renames are always no-ops on a case-sensitive filesystem's rename() call, and
// on a case-insensitive one (macOS/Windows) they used to throw EEXIST because
// existsSync(to) reports true for a path that IS the source file. These pin the fix:
// identity (dev+ino), not the string, decides whether the destination is "already there".
// On a case-sensitive filesystem they still pass, exercising the ordinary distinct-path path.
test('moveEntry allows a case-only rename of a file', async () => {
    const dir = tempDir('bismuth-move-case-file-')
    created.push(dir)
    await writeNote(dir, 'note.md', '# Content')
    moveEntry(dir, 'note.md', 'Note.md')
    expect(await readNote(dir, 'Note.md')).toBe('# Content')
    const names = readdirSync(dir)
    expect(names).toContain('Note.md')
    expect(names).not.toContain('note.md')
})

test('moveEntry allows a case-only rename of a directory', async () => {
    const dir = tempDir('bismuth-move-case-dir-')
    created.push(dir)
    await writeNote(dir, 'proj/a.md', '# A')
    moveEntry(dir, 'proj', 'Proj')
    expect(await readNote(dir, 'Proj/a.md')).toBe('# A')
    const names = readdirSync(dir)
    expect(names).toContain('Proj')
    expect(names).not.toContain('proj')
})

// On a case-insensitive disk `P.pdf.draw` and `p.pdf.draw` are ONE file, so the sidecar "orphan at
// the destination" the carry evicts is the source itself: ink and the companion note went with it.
const probe = tempDir('bismuth-case-probe-')
writeFileSync(join(probe, 'Probe'), '')
const caseInsensitive = existsSync(join(probe, 'probe'))
rmSync(probe, { recursive: true, force: true })

test.skipIf(!caseInsensitive)('a case-only rename of a pdf keeps its ink and its companion note', async () => {
    const dir = tempDir('bismuth-move-case-sidecars-')
    created.push(dir)
    writeFileSync(join(dir, 'P.pdf'), 'pdf bytes')
    writeFileSync(join(dir, 'P.pdf.draw'), '{"ink":1}\n')
    writeFileSync(join(dir, 'P.pdf.md'), '---\ntags: [a]\n---\nmy own words\n')
    moveEntry(dir, 'P.pdf', 'p.pdf')
    const names = readdirSync(dir).sort()
    expect(names).toEqual(['p.pdf', 'p.pdf.draw', 'p.pdf.md'])
    expect(readFileSync(join(dir, 'p.pdf.draw'), 'utf-8')).toBe('{"ink":1}\n')
    expect(readFileSync(join(dir, 'p.pdf.md'), 'utf-8')).toContain('my own words')
    expect(existsSync(join(dir, '.trash'))).toBe(false)
})

test('moveEntry still rejects a genuine collision between two distinct files', async () => {
    const dir = tempDir('bismuth-move-real-collide-')
    created.push(dir)
    await writeNote(dir, 'a.md', '# A')
    await writeNote(dir, 'b.md', '# B')
    let error: unknown
    try {
        moveEntry(dir, 'a.md', 'b.md')
    } catch (e) {
        error = e
    }
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe('EEXIST')
    expect((error as AppError).statusCode).toBe(409)
    expect(await readNote(dir, 'b.md')).toBe('# B')
    expect(await readNote(dir, 'a.md')).toBe('# A')
})

test('deleteEntry moves a file into .trash and returns its trash path', async () => {
    const dir = tempDir('bismuth-del-file-')
    created.push(dir)
    await writeNote(dir, 'note.md', '# Bye')
    const { trashPath } = deleteEntry(dir, 'note.md')
    expect(existsSync(join(dir, 'note.md'))).toBe(false)
    expect(trashPath.startsWith('.trash/')).toBe(true)
    expect(await readNote(dir, trashPath)).toBe('# Bye')
})

test('two same-named files deleted in the same millisecond both survive in .trash', async () => {
    const dir = tempDir('bismuth-del-twice-')
    created.push(dir)
    await writeNote(dir, 'a/note.md', 'one')
    await writeNote(dir, 'b/note.md', 'two')
    const now = Date.now
    const at = now() + 60_000
    Date.now = () => at
    try {
        const first = deleteEntry(dir, 'a/note.md').trashPath
        const second = deleteEntry(dir, 'b/note.md').trashPath
        expect(await readNote(dir, first)).toBe('one')
        expect(await readNote(dir, second)).toBe('two')
        // a name another process took first is never replaced either
        await writeNote(dir, 'c/note.md', 'three')
        expect(() => deleteEntry(dir, 'c/note.md', first)).toThrow(/already in the trash/)
        await writeNote(dir, `.trash/${at + 2}-note.md`, 'theirs')
        expect(await readNote(dir, deleteEntry(dir, 'c/note.md').trashPath)).toBe('three')
        expect(await readNote(dir, `.trash/${at + 2}-note.md`)).toBe('theirs')
        expect(await readNote(dir, first)).toBe('one')
    } finally {
        Date.now = now
    }
})

test('deleteEntry moves a whole folder into .trash', async () => {
    const dir = tempDir('bismuth-del-folder-')
    created.push(dir)
    await writeNote(dir, 'proj/a.md', '# A')
    const { trashPath } = deleteEntry(dir, 'proj')
    expect(existsSync(join(dir, 'proj'))).toBe(false)
    expect(await readNote(dir, `${trashPath}/a.md`)).toBe('# A')
})

test('deleted entries do not appear in listTree (trash is hidden)', async () => {
    const dir = tempDir('bismuth-del-hidden-')
    created.push(dir)
    await writeNote(dir, 'note.md', '# N')
    deleteEntry(dir, 'note.md')
    const paths = (await listTree(dir)).map(e => e.path)
    expect(paths).toEqual([])
})

test('deleteEntry rejects a missing path', async () => {
    const dir = tempDir('bismuth-del-missing-')
    created.push(dir)
    expect(() => deleteEntry(dir, 'nope.md')).toThrow()
})

test('createEntry creates an empty markdown file', async () => {
    const dir = tempDir('bismuth-create-file-')
    created.push(dir)
    createEntry(dir, 'Untitled.md', 'file')
    expect(existsSync(join(dir, 'Untitled.md'))).toBe(true)
    expect(await readNote(dir, 'Untitled.md')).toBe('')
})

test('createEntry creates a directory', async () => {
    const dir = tempDir('bismuth-create-dir-')
    created.push(dir)
    createEntry(dir, 'New Folder', 'dir')
    const entry = (await listTree(dir)).find(e => e.path === 'New Folder')
    expect(entry).toEqual({ path: 'New Folder', kind: 'dir' })
})

test('createEntry rejects an existing path', async () => {
    const dir = tempDir('bismuth-create-collide-')
    created.push(dir)
    await writeNote(dir, 'exists.md', '# E')
    expect(() => createEntry(dir, 'exists.md', 'file')).toThrow()
})

test('file ops reject path traversal outside the vault', async () => {
    const dir = tempDir('bismuth-traversal-')
    created.push(dir)
    await writeNote(dir, 'real.md', '# Real')
    expect(() => createEntry(dir, '../escape.md', 'file')).toThrow(
        /escape|vault/i,
    )
    expect(() => createEntry(dir, '/etc/whatever.md', 'file')).toThrow(
        /escape|vault/i,
    )
    expect(() => moveEntry(dir, '../x.md', 'y.md')).toThrow(/escape|vault/i)
    expect(() => moveEntry(dir, 'real.md', '../../y.md')).toThrow(
        /escape|vault/i,
    )
    expect(() => deleteEntry(dir, '../../etc/hosts')).toThrow(/escape|vault/i)
    await expect(readNote(dir, '../../../etc/passwd')).rejects.toThrow(
        /escape|vault/i,
    )
})

test('file ops still allow legitimate nested paths', async () => {
    const dir = tempDir('bismuth-nested-ok-')
    created.push(dir)
    createEntry(dir, 'sub/folder', 'dir')
    createEntry(dir, 'sub/folder/note.md', 'file')
    expect((await listTree(dir)).map(e => e.path).sort()).toContain(
        'sub/folder/note.md',
    )
})

test('listTree shows .draw files but hides .draw.png/.pdf sidecars', async () => {
    const root = tempDir('draw-tree-')
    created.push(root)
    await Bun.write(join(root, 'a.draw'), '{}')
    await Bun.write(join(root, 'a.draw.png'), 'x')
    await Bun.write(join(root, 'a.draw.pdf'), 'x')
    const paths = (await listTree(root)).map(e => e.path)
    expect(paths).toContain('a.draw')
    expect(paths).not.toContain('a.draw.png')
    expect(paths).not.toContain('a.draw.pdf')
})

test('listTree surfaces a plain .pdf (markup source), hides its own .draw sidecar + the .draw.pdf export', async () => {
    const root = tempDir('pdf-tree-')
    created.push(root)
    await Bun.write(join(root, 'paper.pdf'), '%PDF-1.4') // openable markup source
    // Its annotation sidecar: `paper.pdf` is companionable and present, so `paper.pdf.draw`
    // stands hidden behind the PDF's own row (the companion-hiding pass in listTree).
    await Bun.write(join(root, 'paper.pdf.draw'), '{}')
    await Bun.write(join(root, 'sketch.draw.pdf'), 'x') // a drawing's PDF export artifact → hidden
    const paths = (await listTree(root)).map(e => e.path).sort()
    expect(paths).toContain('paper.pdf')
    expect(paths).not.toContain('paper.pdf.draw')
    expect(paths).not.toContain('sketch.draw.pdf')
})

test('listTree hides a companion note + ink sidecar whose binary is present, but shows an orphan of either', async () => {
    const root = tempDir('companion-tree-')
    created.push(root)
    await Bun.write(join(root, 'photo.png'), 'binary-ish')
    await Bun.write(join(root, 'photo.png.md'), '---\ntags: [trip]\n---\n')
    await Bun.write(join(root, 'photo.png.draw'), '{}')
    // An orphan companion: no `orphan.png` on disk, so this note surfaces normally.
    await Bun.write(join(root, 'orphan.png.md'), '# just a note now\n')
    // A `.draw` whose name merely resembles an image's, but no `x.png` binary exists — a real
    // standalone drawing, kept visible.
    await Bun.write(join(root, 'sketch.png.draw'), '{}')
    const paths = (await listTree(root)).map(e => e.path).sort()
    expect(paths).toContain('photo.png')
    expect(paths).not.toContain('photo.png.md')
    expect(paths).not.toContain('photo.png.draw')
    expect(paths).toContain('orphan.png.md')
    expect(paths).toContain('sketch.png.draw')
})

test('listTree lists an epub and hides its companion note and ink sidecar', async () => {
    const root = tempDir('epub-tree-')
    created.push(root)
    await Bun.write(join(root, 'book.epub'), 'zip-ish')
    await Bun.write(join(root, 'book.epub.md'), '---\ntranscribed: epub\n---\n')
    await Bun.write(join(root, 'book.epub.draw'), '{}')
    const paths = (await listTree(root)).map(e => e.path).sort()
    expect(paths).toContain('book.epub')
    expect(paths).not.toContain('book.epub.md')
    expect(paths).not.toContain('book.epub.draw')
})

test('listTree hides a companion note for every companionable extension, case-insensitively', async () => {
    const root = tempDir('companion-tree-case-')
    created.push(root)
    await Bun.write(join(root, 'Scan.HEIC'), 'x')
    await Bun.write(join(root, 'Scan.HEIC.md'), '---\ntags: []\n---\n')
    const paths = (await listTree(root)).map(e => e.path)
    expect(paths).toContain('Scan.HEIC')
    expect(paths).not.toContain('Scan.HEIC.md')
})

test('listTree surfaces system folders: .settings always, .daemon only when enabled', async () => {
    const root = tempDir('sysfolders-')
    created.push(root)
    await Bun.write(join(root, 'Note.md'), '# Note')
    await Bun.write(join(root, '.settings'), 'appearance:\n  theme: light\n')
    await Bun.write(join(root, '.daemon/memory/m.md'), 'mem')
    await Bun.write(join(root, '.daemon/crons/c.md'), 'cron')
    await Bun.write(join(root, '.daemon/crons/.last-fired.json'), '{}') // internal dot-state
    await Bun.write(join(root, '.daemon/session-id'), 'sid')

    // Daemon OFF (default): the .settings FILE is shown; .daemon entirely hidden.
    const off = await listTree(root)
    const offPaths = off.map(e => e.path)
    expect(offPaths).toContain('.settings')
    expect(offPaths.some(p => p.startsWith('.daemon'))).toBe(false)
    const settingsEntry = off.find(e => e.path === '.settings')
    expect(settingsEntry?.kind).toBe('file') // a file, not a folder
    expect(settingsEntry?.label).toBe('settings')

    // Daemon ON: .daemon shown + labeled with the name; memory/crons/session-id surface;
    // internal dot-state (.last-fired.json) stays hidden; the normal note is unaffected.
    const on = await listTree(root, {
        daemonEnabled: true,
        daemonName: 'Atlas',
    })
    const onPaths = on.map(e => e.path)
    expect(onPaths).toContain('Note.md')
    expect(onPaths).toContain('.daemon')
    expect(onPaths).toContain('.daemon/memory/m.md')
    expect(onPaths).toContain('.daemon/crons/c.md')
    expect(onPaths).toContain('.daemon/session-id')
    expect(onPaths).not.toContain('.daemon/crons/.last-fired.json')
    const daemonEntry = on.find(e => e.path === '.daemon')
    expect(daemonEntry?.isSystemFolder).toBe(true)
    expect(daemonEntry?.label).toBe('Atlas')

    // System folders never enter the knowledge graph (listMarkdown excludes dotfiles).
    const md = await listMarkdown(root)
    expect(md).toContain('Note.md')
    expect(
        md.some(p => p.startsWith('.daemon') || p.startsWith('.settings')),
    ).toBe(false)
})

test("listTree daemon label falls back to 'daemon' when name is blank", async () => {
    const root = tempDir('sysfolders-noname-')
    created.push(root)
    await Bun.write(join(root, '.daemon/memory/m.md'), 'mem')
    const on = await listTree(root, { daemonEnabled: true, daemonName: '' })
    expect(on.find(e => e.path === '.daemon')?.label).toBe('daemon')
})

// ── Sidecar carry: image markup (<path>.draw) follows moves, deletes (into the trash), and
//    restores (back out) ──────────────────────────────────────────────────────────────────

test("moveEntry carries an image's co-located .draw markup sidecar", async () => {
    const dir = tempDir('bismuth-files-markup-')
    created.push(dir)
    await writeNote(dir, 'pic.png', 'binary-ish')
    await writeNote(
        dir,
        'pic.png.draw',
        '{"v":1,"kind":"drawing","paper":{"bg":"blank"},"pages":[{"strokes":[]}]}',
    )
    moveEntry(dir, 'pic.png', 'media/pic.png')
    expect(existsSync(join(dir, 'pic.png.draw'))).toBe(false)
    expect(existsSync(join(dir, 'media/pic.png.draw'))).toBe(true)
})

test('delete then restore round-trips a .draw markup sidecar through the trash', async () => {
    const dir = tempDir('bismuth-files-drawtrash-')
    created.push(dir)
    await writeNote(dir, 'pic.png', 'binary-ish')
    await writeNote(
        dir,
        'pic.png.draw',
        '{"v":1,"kind":"drawing","paper":{"bg":"blank"},"pages":[{"strokes":[]}]}',
    )
    const { trashPath } = deleteEntry(dir, 'pic.png')
    expect(existsSync(join(dir, 'pic.png.draw'))).toBe(false)
    expect(existsSync(join(dir, `${trashPath}.draw`))).toBe(true)
    // POST /restore is just moveEntry(trashPath, to) — the carry brings the markup back.
    moveEntry(dir, trashPath, 'pic.png')
    expect(existsSync(join(dir, 'pic.png.draw'))).toBe(true)
})

test('move without any sidecar behaves exactly as before', async () => {
    const dir = tempDir('bismuth-files-nosc-')
    created.push(dir)
    await writeNote(dir, 'plain.md', 'p')
    moveEntry(dir, 'plain.md', 'moved.md')
    expect(existsSync(join(dir, 'moved.md'))).toBe(true)
    expect(existsSync(join(dir, 'moved.md.draw'))).toBe(false)
})

test("moveEntry carries an image's tag companion note (x.png.md) along with its .draw sidecar", async () => {
    const dir = tempDir('bismuth-files-companion-')
    created.push(dir)
    await writeNote(dir, 'x.png', 'binary-ish')
    await writeNote(dir, 'x.png.md', '---\ntags: [trip]\n---\n')
    await writeNote(
        dir,
        'x.png.draw',
        '{"v":1,"kind":"drawing","paper":{"bg":"blank"},"pages":[{"strokes":[]}]}',
    )
    moveEntry(dir, 'x.png', 'media/x.png')
    expect(existsSync(join(dir, 'x.png.md'))).toBe(false)
    expect(existsSync(join(dir, 'x.png.draw'))).toBe(false)
    expect(existsSync(join(dir, 'media/x.png.md'))).toBe(true)
    expect(existsSync(join(dir, 'media/x.png.draw'))).toBe(true)
})

test('moving an image with a companion note into a folder holding a real orphan companion trashes the orphan instead of destroying it', async () => {
    const dir = tempDir('bismuth-files-orphan-companion-')
    created.push(dir)
    await writeNote(dir, 'x.png', 'binary-ish')
    await writeNote(dir, 'x.png.md', '---\ntags: [trip]\n---\n')
    // An orphan already at the destination: no `media/x.png` beside it, so — per the plan's
    // orphan rule — this is an ordinary, visible note a person wrote real prose into. The old
    // rmSync eviction (written for the re-derivable `.draw` case) would destroy it silently.
    await writeNote(
        dir,
        'media/x.png.md',
        '# my long orphan note\n\nsome real prose here',
    )
    moveEntry(dir, 'x.png', 'media/x.png')
    // The moved companion lands at the destination, carrying ITS OWN tags (not the orphan's).
    expect(existsSync(join(dir, 'media/x.png.md'))).toBe(true)
    expect(await Bun.file(join(dir, 'media/x.png.md')).text()).toContain(
        'tags: [trip]',
    )
    // The orphan that was there is not destroyed — it's recoverable from .trash, body intact.
    const trashDir = join(dir, '.trash')
    expect(existsSync(trashDir)).toBe(true)
    const trashed = readdirSync(trashDir)
    expect(trashed.length).toBe(1)
    const trashedText = await Bun.file(join(trashDir, trashed[0]!)).text()
    expect(trashedText).toContain('my long orphan note')
    expect(trashedText).toContain('some real prose here')
})

test('moving an image with ink over an orphan drawing trashes the orphan instead of destroying it', async () => {
    const dir = tempDir('bismuth-files-orphan-ink-')
    created.push(dir)
    await writeNote(dir, 'x.png', 'binary-ish')
    await writeNote(dir, 'x.png.draw', 'its own ink')
    await writeNote(dir, 'media/x.png.draw', 'older ink with no image')
    moveEntry(dir, 'x.png', 'media/x.png')
    expect(await Bun.file(join(dir, 'media/x.png.draw')).text()).toBe('its own ink')
    const trashed = readdirSync(join(dir, '.trash'))
    expect(trashed.length).toBe(1)
    expect(await Bun.file(join(dir, '.trash', trashed[0]!)).text()).toBe('older ink with no image')
})

test('delete then restore round-trips a companion note through the trash, alongside the .draw sidecar', async () => {
    const dir = tempDir('bismuth-files-companion-trash-')
    created.push(dir)
    await writeNote(dir, 'x.png', 'binary-ish')
    await writeNote(dir, 'x.png.md', '---\ntags: [trip]\n---\n')
    await writeNote(
        dir,
        'x.png.draw',
        '{"v":1,"kind":"drawing","paper":{"bg":"blank"},"pages":[{"strokes":[]}]}',
    )
    const { trashPath } = deleteEntry(dir, 'x.png')
    expect(existsSync(join(dir, 'x.png.md'))).toBe(false)
    expect(existsSync(join(dir, 'x.png.draw'))).toBe(false)
    expect(existsSync(join(dir, `${trashPath}.md`))).toBe(true)
    expect(existsSync(join(dir, `${trashPath}.draw`))).toBe(true)
    moveEntry(dir, trashPath, 'x.png')
    expect(existsSync(join(dir, 'x.png.md'))).toBe(true)
    expect(existsSync(join(dir, 'x.png.draw'))).toBe(true)
})

test('moving a plain note never probes a note.md.md companion path', async () => {
    const dir = tempDir('bismuth-files-noprobe-')
    created.push(dir)
    await writeNote(dir, 'note.md', 'body')
    // A distinct file that HAPPENS to sit at the note.md.md path a buggy probe would carry —
    // proves moveEntry leaves it alone because isCompanionable('note.md') is false.
    await writeNote(dir, 'note.md.md', 'unrelated file, not a companion')
    moveEntry(dir, 'note.md', 'moved.md')
    expect(existsSync(join(dir, 'note.md.md'))).toBe(true)
    expect(existsSync(join(dir, 'moved.md.md'))).toBe(false)
})

test("moveEntry carries a daemon page's state sidecar (slug-keyed) and drops its stale trigger", async () => {
    const dir = tempDir('bismuth-files-pagestate-')
    created.push(dir)
    await writeNote(
        dir,
        '.daemon/pages/reply.md',
        '---\ntype: daemon-page\n---\n\nbody',
    )
    await writeNote(
        dir,
        '.daemon/pages/.state/reply.json',
        '{"status":"failed"}',
    )
    await writeNote(
        dir,
        '.daemon/pages/.triggers/reply',
        '2026-07-06T00:00:00.000Z',
    )
    moveEntry(dir, '.daemon/pages/reply.md', '.daemon/pages/reply-v2.md')
    expect(existsSync(join(dir, '.daemon/pages/.state/reply.json'))).toBe(false)
    expect(existsSync(join(dir, '.daemon/pages/.state/reply-v2.json'))).toBe(
        true,
    )
    // An in-pages rename carries the pending trigger to the new slug (the queued action survives).
    expect(existsSync(join(dir, '.daemon/pages/.triggers/reply'))).toBe(false)
    expect(existsSync(join(dir, '.daemon/pages/.triggers/reply-v2'))).toBe(true)
    // Moving OUT of pages/ drops the trigger (nothing to fire) and co-locates the state.
    moveEntry(dir, '.daemon/pages/reply-v2.md', 'archived-reply.md')
    expect(existsSync(join(dir, '.daemon/pages/.state/reply-v2.json'))).toBe(
        false,
    )
    expect(existsSync(join(dir, 'archived-reply.md.pagestate.json'))).toBe(true)
    expect(existsSync(join(dir, '.daemon/pages/.triggers/reply-v2'))).toBe(
        false,
    )
})

test("delete then restore round-trips a daemon page's state through the trash", async () => {
    const dir = tempDir('bismuth-files-pagetrash-')
    created.push(dir)
    await writeNote(
        dir,
        '.daemon/pages/drafts.md',
        '---\ntype: daemon-page\n---\n\nbody',
    )
    await writeNote(
        dir,
        '.daemon/pages/.state/drafts.json',
        '{"status":"done"}',
    )
    await writeNote(dir, '.daemon/pages/.triggers/drafts', 't')
    const { trashPath } = deleteEntry(dir, '.daemon/pages/drafts.md')
    expect(existsSync(join(dir, '.daemon/pages/.state/drafts.json'))).toBe(
        false,
    )
    expect(existsSync(join(dir, `${trashPath}.pagestate.json`))).toBe(true)
    // A deleted page can never fire — its pending trigger is dropped, not carried.
    expect(existsSync(join(dir, '.daemon/pages/.triggers/drafts'))).toBe(false)
    // POST /restore is moveEntry(trashPath, to) — the state maps back to its slug-keyed home.
    moveEntry(dir, trashPath, '.daemon/pages/drafts.md')
    expect(existsSync(join(dir, '.daemon/pages/.state/drafts.json'))).toBe(true)
})

test('listTree lists .themes and its top-level *.yaml only', async () => {
    const dir = tempDir('bismuth-tree-themes-')
    created.push(dir)
    await Bun.write(join(dir, '.themes/dusk.yaml'), 'label: Dusk\n')
    await Bun.write(join(dir, '.themes/notes.txt'), 'x')
    await Bun.write(join(dir, '.themes/sub/x.yaml'), 'label: X\n')
    await Bun.write(join(dir, 'a.md'), '# A')
    const paths = (await listTree(dir)).map(e => e.path).sort()
    expect(paths).toEqual(['.themes', '.themes/dusk.yaml', 'a.md'])
})

test('appendBinary appends when the size matches and refuses with the file untouched when it does not', async () => {
    const dir = tempDir('bismuth-append-')
    created.push(dir)
    await Bun.write(join(dir, 'a.bin'), 'abc')
    await appendBinary(dir, 'a.bin', new TextEncoder().encode('de'), 3)
    expect(readFileSync(join(dir, 'a.bin'), 'utf8')).toBe('abcde')
    const e = await appendBinary(dir, 'a.bin', new Uint8Array([1]), 3).catch(x => x)
    expect(e).toBeInstanceOf(AppError)
    expect(e.code).toBe('ECHANGED')
    expect(readFileSync(join(dir, 'a.bin'), 'utf8')).toBe('abcde')
})

test('appendBinary errors and creates no file when the target vanishes between resolve and open', async () => {
    const dir = tempDir('bismuth-append-')
    created.push(dir)
    await Bun.write(join(dir, 'a.bin'), 'abc')
    const e = await appendBinary(dir, 'a.bin', new Uint8Array([1]), 3, () =>
        rmSync(join(dir, 'a.bin')),
    ).catch(x => x)
    expect(e.code).toBe('ENOENT')
    expect(existsSync(join(dir, 'a.bin'))).toBe(false)
})

test('appendBinary closes its file handle on both paths', async () => {
    const dir = tempDir('bismuth-append-')
    created.push(dir)
    await Bun.write(join(dir, 'a.bin'), 'abc')
    const before = readdirSync('/dev/fd').length
    for (let i = 0; i < 300; i++) {
        await appendBinary(dir, 'a.bin', new Uint8Array([1]), 3 + i)
        await appendBinary(dir, 'a.bin', new Uint8Array([1]), 0).catch(() => {})
    }
    expect(readdirSync('/dev/fd').length).toBeLessThanOrEqual(before)
})

test('listMarkdown of a root that does not exist is empty, not ENOENT', async () => {
    const dir = tempDir('bismuth-files-absent-')
    expect(await listMarkdown(join(dir, 'not-yet'))).toEqual([])
})

test.skipIf(process.platform === 'win32')('a link to nothing takes its name', () => {
    const dir = tempDir('bismuth-files-link-')
    created.push(dir)
    symlinkSync(join(dir, 'gone.png'), join(dir, 'shot.png'))
    symlinkSync('nowhere', join(dir, 'shot 1.png'))
    expect(uniqueAssetPath(dir, 'shot.png')).toBe('shot 2.png')
})

// 255 bytes is the longest name a file can have
const LONG_NAMES = {
    ascii: (ext: string) => 'a'.repeat(255 - ext.length) + ext,
    'two-byte': (ext: string) => 'é'.repeat(Math.floor((255 - ext.length) / 2)) + ext,
    'four-byte': (ext: string) => '𝄞'.repeat(Math.floor((255 - ext.length) / 4)) + ext,
}

for (const [kind, name] of Object.entries(LONG_NAMES))
    test(`a name of 255 bytes (${kind}) is saved, new and again`, async () => {
        const dir = tempDir('bismuth-files-long-')
        created.push(dir)
        const note = name('.md')
        await writeNote(dir, note, 'one')
        await writeNote(dir, note, 'two')
        expect(await readNote(dir, note)).toBe('two')
        const asset = name('.png')
        expect(await createBinary(dir, asset, new Uint8Array([1]))).toBe(true)
        expect(await createBinary(dir, asset, new Uint8Array([2]))).toBe(false)
        expect([...readFileSync(join(dir, asset))]).toEqual([1])
        expect(readdirSync(dir).sort()).toEqual([note, asset].sort())
    })

test('writeNote keeps a byte order mark the file starts with, once', async () => {
    const root = tempDir('bismuth-bom-')
    const bytes = () => readFileSync(join(root, 'a.md'), 'utf8')
    writeFileSync(join(root, 'a.md'), '\uFEFF# a\r\n')
    expect(await readNote(root, 'a.md')).toBe('# a\r\n')
    await writeNote(root, 'a.md', '# b\r\n')
    expect(bytes()).toBe('\uFEFF# b\r\n')
    await writeNote(root, 'a.md', '\uFEFF# c\r\n')
    expect(bytes()).toBe('\uFEFF# c\r\n')
    writeFileSync(join(root, 'a.md'), 'x')
    await writeNote(root, 'a.md', 'y')
    expect(bytes()).toBe('y')
})
