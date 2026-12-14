import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { todayISO } from '../../../core/src/dates'
import { saveClip } from '../../../core/src/webClip/saveClip'
import { PAGE_HTML, PAGE_TITLE, PAGE_URL, savedNote } from './_savePageFixture'

test('the story shows the note the real save writes from the same page', async () => {
    const vault = mkdtempSync(join(tmpdir(), 'bismuth-save-page-'))
    try {
        const saved = await saveClip(vault, { url: PAGE_URL, html: PAGE_HTML })
        expect(saved.path).toBe(`clippings/${PAGE_TITLE}.md`)
        expect(readFileSync(join(vault, saved.path), 'utf8')).toBe(savedNote(PAGE_TITLE, todayISO()))
    } finally {
        rmSync(vault, { recursive: true, force: true })
    }
})
