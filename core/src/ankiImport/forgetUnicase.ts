// Anki's name columns declare `collate unicase`, a sort order bun:sqlite cannot register. The SQLite
// that Bun carries on Linux and Windows then reads nothing from a `without rowid` table that has such a
// column. macOS lends Bun its own SQLite, which does read it.

const LEAF = 0x0d
const INTERIOR = 0x05

/**
 * Declares those columns `nocase` in the bytes of a collection, before it is opened: SQLite refuses
 * to change the declarations itself. It changes only the pages of the schema table, which holds the
 * text of each `create table`, never a page with a note or a card. The new word has the same length,
 * so nothing in the file moves. Bytes that are not a database are left for the reader to refuse.
 */
export function forgetUnicase(file: Uint8Array): void {
    if (file.length < 100) return
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
    const stored = view.getUint16(16)
    const size = stored === 1 ? 65536 : stored
    if (size < 512) return
    // A made-up file can name one page millions of times, so a page joins the list once.
    const seen = new Set<number>()
    const pages: number[] = []
    const visit = (page: number) => {
        if (page < 1 || page * size > file.length || seen.has(page)) return
        seen.add(page)
        pages.push(page)
    }
    visit(1)
    while (pages.length) {
        const page = pages.pop()!
        const start = (page - 1) * size
        const head = page === 1 ? 100 : start
        if (file[head] === LEAF) patch(file.subarray(start, start + size))
        if (file[head] !== INTERIOR) continue
        visit(view.getUint32(head + 8))
        const cells = view.getUint16(head + 3)
        for (let i = 0; i < cells && head + 14 + 2 * i <= start + size; i++) {
            const cell = view.getUint16(head + 12 + 2 * i)
            if (cell + 4 <= size) visit(view.getUint32(start + cell))
        }
    }
}

function patch(page: Uint8Array): void {
    const text = Buffer.from(page.buffer, page.byteOffset, page.byteLength).toString('latin1')
    for (const m of text.matchAll(/\bcollate\s+(?=unicase\b)/gi)) {
        page.set(new TextEncoder().encode('nocase '), m.index + m[0].length)
    }
}
