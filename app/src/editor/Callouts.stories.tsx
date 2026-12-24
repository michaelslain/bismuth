// Visual spec for a `> [!type]` callout on every surface that draws one: the real note editor, a card
// face, a chat reply and an export. The markup is editor/callout.ts, the look global.css's "Callouts"
// section (an export's copy is export/htmlTemplate.ts), the typed box ui/typeCallouts.ts.
import { createResource, Show, type Component, type JSX } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { Editor } from '../Editor'
import { setTransport } from '../api'
import CardFrame from '../bases/CardFrame'
import CardMarkdown from '../bases/CardMarkdown'
import { renderNoteBody } from '../bases/markdown'
import ChatTextBubble from '../chat/ChatTextBubble'
import { docFontInlineCss } from '../export/docFontCss'
import { htmlToPng } from '../export/htmlToPdf'
import { katexInlineCss } from '../export/katexCss'
import { wrapHtmlDocument } from '../export/htmlTemplate'
import { readThemePalette } from '../export/resolvePalette'
import { typeExportTables } from '../ui/table/exportTables'
import Text from '../ui/Text'
import { fakeTransport } from '../ui/_fakeTransport'
import { CALLOUT_TYPES } from './callout'
import { whenMathReady } from './katexLoader'

const NOTE = `The class so far, before the midterm on Thursday.

> [!question]
> Suppose $T$ is an invertible operator on a finite-dimensional space $V$. Show that every $T$-invariant subspace of $V$ is also $T^{-1}$-invariant.

Let $U$ be a $T$-invariant subspace, so $Tu \\in U$ for every $u \\in U$. Since $T$ is injective, $T$ maps $U$ onto itself.

> [!note] What this lecture covers
> - Read a box plot beside a histogram
> - Tell one peak from two, and check it against the data
> - Use \`group_by\` and \`agg\` together

> [!tip]- A shorter proof
> Restrict $T$ to $U$. An injective operator on a finite-dimensional space is surjective, so $T|_U$ has an inverse.

> [!warning] Too many bins?
> More bins is not always better. Too much detail in a histogram is noise that hides the pattern you came for.
>
> | bins | reads as |
> | --- | --- |
> | 5 | one peak |
> | 40 | noise |

> [!question] Suppose that $V$ is finite-dimensional and that $T$ is not injective. Is the set of all such operators a subspace?

No. The sum of two of them can be injective.
`
const CARD = `> [!tip] Remember it by
> Rank and nullity add up to the size of the space you start in.`
const CHAT = `Your essay is due before the reading.

> [!danger] Due tonight
> The upload closes at 11:59 pm, not midnight.

Want me to move the reading to Friday?`
const NESTED = `> [!example] A callout inside a callout
> The outer one goes on.
>
> > [!bug]
> > The inner one is a box of its own.
>
> And ends here.`
const TYPES = Object.keys(CALLOUT_TYPES)
    .map(t => `> [!${t}] A title\n> What it says.`)
    .join('\n\n')

const Note: Component<{ text: string; height: string }> = props => {
    const path = 'Linear maps.md'
    setTransport(fakeTransport({ files: { [path]: props.text } }))
    return (
        <div style={{ height: props.height, 'min-width': 0 }}>
            <Editor
                path={path}
                initialText={props.text}
                onSaved={() => {}}
                noteNames={() => []}
                memoryNames={() => []}
                tagNames={() => []}
            />
        </div>
    )
}

const Card: Component<{ text: string }> = props => (
    <CardFrame>
        <div
            style={{
                'font-family': 'var(--prose-font)',
                'font-size': 'var(--prose-font-size)',
                'line-height': 'var(--lh-prose)',
                padding: '0 var(--sp-6)',
            }}
        >
            <CardMarkdown html={renderNoteBody(props.text)} face="back" />
        </div>
    </CardFrame>
)

const Labelled: Component<{ label: string; children: JSX.Element }> = props => (
    <div>
        <Text tone="muted">{props.label}</Text>
        <div style={{ 'margin-top': 'var(--sp-3)' }}>{props.children}</div>
    </div>
)

const meta = {
    title: 'Editor/Callouts',
    parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const callouts = (root: Element) =>
    Array.from(root.querySelectorAll<HTMLElement>('.callout'))

/** Every callout has its box, drawn inside itself, with its word in the top edge. */
async function expectTyped(root: Element, count: number) {
    await waitFor(() => expect(callouts(root).length).toBe(count))
    for (const el of callouts(root)) {
        const box = el.getBoundingClientRect()
        const edges = el.querySelector(
            ':scope > .callout-title > .callout-edges > [data-edges]',
        ) as HTMLElement
        await expect(edges).not.toBeNull()
        const drawn = edges.getBoundingClientRect()
        await expect(Math.abs(drawn.top - box.top)).toBeLessThan(1)
        await expect(Math.abs(drawn.right - box.right)).toBeLessThan(1)
        await expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth)
        const word = el.querySelector(
            ':scope > .callout-title > .callout-type',
        ) as HTMLElement
        await expect(word.textContent).toBe(el.dataset.callout!)
    }
}

/** A note, a card and a chat reply draw the same callout. An untitled one never repeats its type. */
export const Everywhere: Story = {
    render: () => (
        <div
            style={{
                display: 'grid',
                'grid-template-columns':
                    'repeat(auto-fit, minmax(min(100%, 330px), 1fr))',
                gap: 'var(--sp-7)',
                background: 'var(--editor)',
            }}
        >
            <Note text={NOTE} height="960px" />
            <div
                style={{
                    display: 'grid',
                    gap: 'var(--sp-7)',
                    'align-content': 'start',
                    padding: 'var(--sp-7)',
                    'min-width': 0,
                }}
            >
                <Labelled label="on a card">
                    <Card text={CARD} />
                </Labelled>
                <Labelled label="in a chat reply">
                    <ChatTextBubble text={CHAT} role="assistant" />
                </Labelled>
                <Labelled label="one inside another">
                    <Card text={NESTED} />
                </Labelled>
            </div>
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expectTyped(canvasElement, 9)
        const question = canvasElement.querySelector('.callout-question')!
        await expect(question.querySelector('.callout-title-inner')).toBeNull()
    },
}

/** A collapsed callout opens from its title row, and the copy glyph does not fold it back. */
export const Folds: Story = {
    render: () => (
        <Note
            text={'> [!tip]- A shorter proof\n> Restrict it first.\n\nAfter.'}
            height="260px"
        />
    ),
    play: async ({ canvasElement }) => {
        await expectTyped(canvasElement, 1)
        const details = canvasElement.querySelector(
            'details.callout',
        ) as HTMLDetailsElement
        const arrow = () => details.querySelector('[data-fold-glyph]')!
        await expect(arrow().hasAttribute('data-collapsed')).toBe(true)
        await userEvent.click(within(details).getByText('A shorter proof'))
        await waitFor(() => expect(details.open).toBe(true))
        await waitFor(() =>
            expect(arrow().hasAttribute('data-collapsed')).toBe(false),
        )
        await userEvent.click(
            within(details).getByRole('button', { name: 'Copy callout' }),
        )
        await expect(details.open).toBe(true)
    },
}

/** Every type, each word in its hue of the active theme, readable on the note and on a card. */
export const EveryType: Story = {
    render: () => (
        <div
            style={{
                display: 'grid',
                'grid-template-columns': '1fr 1fr',
                background: 'var(--editor)',
            }}
        >
            <Note text={TYPES} height="1320px" />
            <div style={{ padding: 'var(--sp-6)' }}>
                <Card text={TYPES} />
            </div>
        </div>
    ),
    play: ({ canvasElement }) =>
        expectTyped(canvasElement, 2 * Object.keys(CALLOUT_TYPES).length),
}

/** The same note as an export prints it: the saved html beside the raster a png is made of, on paper
 *  and in the app's own theme. An export paints no mask, so the word sits on the page's own ground. */
export const Exported: Story = {
    render: () => {
        const [sheets] = createResource(async () => {
            await whenMathReady()
            // html2canvas draws with this window's fonts, which an open note has loaded and a bare
            // story has not
            await Promise.all(
                [...document.fonts]
                    .filter(f => /Libron|KaTeX|Monaspace Xenon/.test(f.family))
                    .map(f => f.load()),
            )
            const out: { html: string; png: string }[] = []
            for (const scheme of ['light', 'dark'] as const) {
                const palette = readThemePalette(scheme)
                const typed = await typeExportTables(
                    renderNoteBody(`${NOTE}\n${NESTED}`),
                    scheme === 'light'
                        ? `color-mix(in srgb, ${palette.muted} 70%, ${palette.border})`
                        : undefined,
                )
                const html = wrapHtmlDocument(
                    typed.html,
                    'callouts',
                    palette,
                    `<style>${await docFontInlineCss(palette.proseFont, typed.html)}${katexInlineCss()}${typed.css}</style>`,
                    undefined,
                    false,
                    true,
                )
                out.push({ html, png: (await htmlToPng(html)).dataUrl })
            }
            return out
        })
        return (
            <Show when={sheets()}>
                <div
                    style={{
                        display: 'grid',
                        'grid-template-columns': '1fr 1fr',
                        gap: 'var(--sp-6)',
                        padding: 'var(--sp-6)',
                    }}
                >
                    {sheets()!.map(s => (
                        <>
                            <iframe
                                title="html"
                                srcdoc={s.html}
                                style={{
                                    width: '100%',
                                    height: '1240px',
                                    border: 'var(--rule)',
                                }}
                            />
                            <img
                                src={s.png}
                                alt="png"
                                data-testid="raster"
                                style={{ width: '100%', border: 'var(--rule)' }}
                            />
                        </>
                    ))}
                </div>
            </Show>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(
            () =>
                expect(
                    canvasElement.querySelectorAll('[data-testid="raster"]')
                        .length,
                ).toBe(2),
            { timeout: 20000 },
        )
        const doc = canvasElement.querySelector('iframe')!
        await waitFor(() =>
            expect(
                callouts(doc.contentDocument!.documentElement).length,
            ).toBe(7),
        )
        const edges = doc.contentDocument!.querySelector(
            '.callout-edges > [data-edges]',
        ) as HTMLElement
        await expect(
            doc.contentWindow!
                .getComputedStyle(edges)
                .getPropertyValue('border-image-source'),
        ).toContain('url(')
        // the word's ground is sized in the app's own dash pitch, not a fallback
        await expect(
            doc.contentWindow!
                .getComputedStyle(doc.contentDocument!.documentElement)
                .getPropertyValue('--ascii-pitch')
                .trim(),
        ).toBe(
            getComputedStyle(document.documentElement)
                .getPropertyValue('--ascii-pitch')
                .trim(),
        )
    },
}
