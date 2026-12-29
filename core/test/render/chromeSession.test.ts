import { describe, expect, test } from 'bun:test'
import { launchChrome } from '../../src/render/chromeSession'
import { shouldRunSlowTests } from '../slowGate'

// Launches a real headless Chrome (slowGate.ts).
const describeOrSkipSlow = shouldRunSlowTests(process.env) ? describe : describe.skip

/** A page that counts the frames it is given. */
const PAGE = `<script>
    let frames = 0
    const tick = () => { frames++; requestAnimationFrame(tick) }
    tick()
</script>`

describeOrSkipSlow('pages open beside each other', () => {
    test('every page is drawn at full speed, not only the front one', async () => {
        const chrome = await launchChrome({ label: 'pages-test', width: 800, height: 600 })
        try {
            const pages = await Promise.all([1, 2, 3, 4].map(() => chrome.newPage()))
            const run = async (page: (typeof pages)[number], expression: string) =>
                (await page('Runtime.evaluate', { expression, returnByValue: true })).result.value
            for (const page of pages) await page('Page.navigate', { url: `data:text/html,${encodeURIComponent(PAGE)}` })
            await Bun.sleep(500)
            for (const page of pages) await run(page, 'frames = 0')
            await Bun.sleep(1500)
            // 60 a second at full speed, 10 or fewer in a tab behind another
            for (const frames of await Promise.all(pages.map(page => run(page, 'frames'))))
                expect(frames).toBeGreaterThan(30)
        } finally {
            chrome.close()
        }
    }, 30_000)
})
