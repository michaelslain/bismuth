// Visual spec for <TextButton> — the thin, labels-only wrapper over the base
// <Button kind="text">: the default app button, a label in a quiet painted block. Enforces
// lowercase labels (dev warns on non-lowercase input) and exposes only `variant`
// (selection state) + `danger` + `primary` — everything else is layout the caller
// supplies via `style`. `size`/`bracket` are deprecated and ignored.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import type { JSX } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import TextButton from './TextButton'

const meta = {
    title: 'UI/TextButton',
    component: TextButton,
    parameters: { layout: 'centered' },
    argTypes: {
        variant: {
            control: 'inline-radio',
            options: ['normal', 'selected', 'unselected'],
        },
        danger: { control: 'boolean' },
        primary: { control: 'boolean' },
        quiet: { control: 'boolean' },
        disabled: { control: 'boolean' },
        children: { control: 'text' },
    },
    args: {
        variant: 'normal',
        danger: false,
        primary: false,
        quiet: false,
        disabled: false,
        children: 'cancel',
    },
} satisfies Meta<typeof TextButton>

export default meta
type Story = StoryObj<typeof meta>

function Row(props: { children: JSX.Element }) {
    return (
        <div style={{ display: 'flex', 'align-items': 'center', gap: '14px' }}>
            {props.children}
        </div>
    )
}

/** Fully controllable single button. */
export const Playground: Story = {}

/** The three selection states. `play` proves the block look on the normal button: 8px sides, no
 *  border, no underline, no generated glyphs, and an accessible name of just the label text. Hover
 *  darkens the block (an unselected one gains it). */
export const States: Story = {
    render: () => (
        <Row>
            <TextButton variant="normal">normal</TextButton>
            <TextButton variant="unselected">unselected</TextButton>
            <TextButton variant="selected">selected</TextButton>
        </Row>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const btn = canvas.getByRole('button', { name: 'normal' })
        const style = getComputedStyle(btn)
        expect(style.paddingLeft).toBe(
            getComputedStyle(document.documentElement).getPropertyValue('--sp-4').trim(),
        )
        expect(style.borderTopWidth).toBe('0px')
        expect(style.textDecorationLine).toBe('none')
        expect(getComputedStyle(btn, '::before').content).toBe('none')
        expect(getComputedStyle(btn, '::after').content).toBe('none')
    },
}

/** Danger + disabled. `play` pins the cursor contract every button in the app inherits from
 *  here: `pointer` on an enabled button, `not-allowed` on a disabled one — never `default`,
 *  which reads as "nothing happens" rather than "this control is off". */
export const DangerAndDisabled: Story = {
    render: () => (
        <Row>
            <TextButton danger>delete</TextButton>
            <TextButton danger disabled>
                delete
            </TextButton>
            <TextButton disabled>cancel</TextButton>
        </Row>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const enabled = canvas.getAllByRole('button', { name: 'delete' })[0]
        const disabledDelete = canvas.getAllByRole('button', { name: 'delete' })[1]
        const disabledCancel = canvas.getByRole('button', { name: 'cancel' })
        expect(getComputedStyle(enabled).cursor).toBe('pointer')
        expect(getComputedStyle(disabledDelete).cursor).toBe('not-allowed')
        expect(getComputedStyle(disabledCancel).cursor).toBe('not-allowed')
    },
}

/** A typical modal footer pairing (Cancel / Delete). */
export const ModalFooter: Story = {
    render: () => (
        <Row>
            <TextButton variant="unselected">cancel</TextButton>
            <TextButton danger>delete</TextButton>
        </Row>
    ),
}

/** Primary — filled with the accent, the view's one confirming action. Max one per view. */
export const Primary: Story = {
    render: () => (
        <Row>
            <TextButton variant="unselected">cancel</TextButton>
            <TextButton primary>save</TextButton>
        </Row>
    ),
}

/** `accent` recolours a selected toggle in its own colour (e.g. a calendar category) instead
 *  of the view accent — `unselected` is untouched by `accent`, since only the selected state
 *  reads `--btn-accent`. */
export const Accent: Story = {
    render: () => (
        <Row>
            <TextButton variant="unselected">work</TextButton>
            <TextButton variant="selected" accent="var(--green)">
                personal
            </TextButton>
        </Row>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const btn = canvas.getByRole('button', { name: 'personal' })
        expect(getComputedStyle(btn).color).toBe('rgb(163, 190, 140)')
    },
}

/** `quiet`: a one-shot command in a bar. At rest it is muted ink (the icons' tone) with no block;
 *  hover paints it and lifts the ink to paper; it never changes width. A disabled quiet button
 *  keeps the --faint recipe, and `quiet` beside `selected` is ignored. */
export const Quiet: Story = {
    render: () => (
        <Row>
            <TextButton>normal</TextButton>
            <TextButton>fit</TextButton>
            <TextButton quiet>fit</TextButton>
            <TextButton quiet disabled>
                reset
            </TextButton>
            <TextButton quiet variant="selected">
                on
            </TextButton>
        </Row>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const color = (css: string) => {
            const probe = document.createElement('span')
            probe.style.color = css
            canvasElement.appendChild(probe)
            const c = getComputedStyle(probe).color
            probe.remove()
            return c
        }
        const [plain, quiet] = canvas.getAllByRole('button', { name: 'fit' })
        const fill = (el: Element) => getComputedStyle(el).getPropertyValue('--btn-fill')
        expect(getComputedStyle(quiet).color).toBe(color('var(--text-muted)'))
        expect(fill(quiet)).toBe(color('transparent'))
        // the box is the same as a plain button's: hovering paints it and moves nothing
        const rest = quiet.getBoundingClientRect().width
        expect(rest).toBe(plain.getBoundingClientRect().width)
        await userEvent.hover(quiet)
        expect(quiet.getBoundingClientRect().width).toBe(rest)
        const reset = canvas.getByRole('button', { name: 'reset' })
        expect(getComputedStyle(reset).color).toBe(color('var(--faint)'))
        const on = canvas.getByRole('button', { name: 'on' })
        expect(getComputedStyle(on).color).toBe(color('var(--accent)'))
        expect(fill(on)).toBe(color('var(--btn-bg-on)'))
    },
}

/** Labels stay on one line in a row that runs out of room. A 150px wrapping row (the chat
 *  permission card's `allow / allow always / deny`) moves a button that does not fit to the next
 *  line whole; a 150px row that cannot wrap lets it run past the edge rather than break it. `play`
 *  fails if any label breaks onto a second line inside its block: every button keeps the one
 *  control height and its label's text sits on one line. */
export const NarrowRows: Story = {
    render: () => (
        <div
            style={{
                display: 'flex',
                'flex-direction': 'column',
                gap: '24px',
                width: '150px',
            }}
        >
            <div
                data-testid="wrapping"
                style={{ display: 'flex', 'flex-wrap': 'wrap', gap: '8px' }}
            >
                <TextButton primary>allow</TextButton>
                <TextButton>allow always</TextButton>
                <TextButton danger>deny</TextButton>
            </div>
            <div data-testid="squeezed" style={{ display: 'flex', gap: '8px' }}>
                <TextButton>save draft</TextButton>
                <TextButton>open in new tab</TextButton>
            </div>
        </div>
    ),
    play: async ({ canvasElement }) => {
        for (const btn of canvasElement.querySelectorAll('button')) {
            const range = document.createRange()
            range.selectNodeContents(btn)
            const tops = [...range.getClientRects()]
                .filter(r => r.width > 0.5)
                .map(r => r.top)
            expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(6)
            expect(btn.scrollHeight).toBeLessThanOrEqual(btn.clientHeight + 1)
        }
    },
}
