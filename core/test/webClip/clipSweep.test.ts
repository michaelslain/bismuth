import { expect, test } from 'bun:test'
import { inertMarkdown } from '../../src/webClip/inertMarkdown'
import { pageToNote } from '../../src/webClip/pageToNote'
import { quietNote } from '../../src/webClip/quietNote'
import { hostilePage } from './hostilePages'
import { liveThings } from './liveReaders'

// CLIP_SWEEP_FROM=1000 CLIP_SWEEP=50000 runs a larger sweep over other pages.
const FIRST = Number(process.env.CLIP_SWEEP_FROM ?? 1)
const PAGES = Number(process.env.CLIP_SWEEP ?? 300)

test(
    `no reader finds anything in ${PAGES} generated pages`,
    async () => {
        const failed: { seed: number; live: string[] }[] = []
        for (let seed = FIRST; seed < FIRST + PAGES; seed++) {
            const { markdown } = await pageToNote(hostilePage(seed), 'https://uni.example.com/a')
            const note = `---\ntitle: T\n---\n\n${markdown}\n`
            const live = liveThings(note)
            if (quietNote(note) !== note) live.push('the last check changes a checked note')
            if (inertMarkdown(markdown) !== markdown) live.push('a second pass changes it')
            if (live.length > 0) failed.push({ seed, live })
        }
        expect(failed).toEqual([])
    },
    PAGES * 60 + 20000,
)
