// Visual spec for <IconButton> — the icon-only wrapper over the base <Button kind="icon">.
//
// Props: icon (icon name, required), label (required a11y label → aria-label + the hover name `data-tooltip`),
// variant ("normal" default | "selected" | "unselected"), danger, size, iconSize, plus any
// native <button> attribute (disabled, onClick, …).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor } from 'storybook/test'
import IconButton from './IconButton'
import IconBar from './IconBar'
import CloseButton from './CloseButton'
import { Row } from './_storyKit'
import { TabScopeContext } from './tabScopeContext'

const meta = {
    title: 'UI/IconButton',
    component: IconButton,
    parameters: { layout: 'centered' },
    argTypes: {
        icon: { control: 'text' },
        label: { control: 'text' },
        variant: {
            control: 'inline-radio',
            options: ['normal', 'selected', 'unselected'],
        },
        size: { control: 'inline-radio', options: ['sm', 'md', 'lg'] },
        danger: { control: 'boolean' },
        disabled: { control: 'boolean' },
        iconSize: { control: 'number' },
    },
    args: {
        icon: 'Star',
        label: 'Star',
        variant: 'normal',
        danger: false,
        disabled: false,
    },
} satisfies Meta<typeof IconButton>

export default meta
type Story = StoryObj<typeof meta>

/** Fully controllable single icon button. */
export const Playground: Story = {}

/** The three selection states, plus danger + disabled, each in the same square block. Only
 *  `selected` is painted at rest (accent tint and glyph); hover paints the quiet block on the
 *  others, in the accent ink (`normal`, danger) or paper (`unselected`). */
export const States: Story = {
    render: () => (
        <Row wrap={false} gap="0">
            <IconButton icon="Star" label="Star (normal)" variant="normal" />
            <IconButton
                icon="Star"
                label="Star (unselected)"
                variant="unselected"
            />
            <IconButton
                icon="Star"
                label="Star (selected)"
                variant="selected"
            />
            <IconButton icon="Trash2" label="Delete" danger />
            <IconButton icon="Star" label="Star (disabled)" disabled />
        </Row>
    ),
}

/** `quiet`: a command icon resting at --text-muted like the toggles beside it (hover still lifts it
 *  to --accent). Compared against a plain `normal` icon at --fg and an unselected toggle member. */
export const Quiet: Story = {
    render: () => (
        <Row wrap={false} gap="0">
            <IconButton icon="Undo2" label="Undo (plain)" />
            <IconButton icon="Undo2" label="Undo (quiet)" quiet />
            <IconButton icon="Star" label="Star (unselected)" variant="unselected" />
        </Row>
    ),
    play: async ({ canvasElement }) => {
        const colour = (l: string) =>
            getComputedStyle(canvasElement.querySelector(`[aria-label="${l}"]`)!).color
        expect(colour('Undo (quiet)')).toBe(colour('Star (unselected)'))
        expect(colour('Undo (quiet)')).not.toBe(colour('Undo (plain)'))
        expect(
            canvasElement.querySelector('[aria-label="Undo (quiet)"]')!.hasAttribute('aria-pressed'),
        ).toBe(false)
    },
}

/** Sizes (shares Button's sm/md/lg scale). */
export const Sizes: Story = {
    render: () => (
        <Row wrap={false} gap="0">
            <IconButton icon="Search" label="Search (sm)" size="sm" />
            <IconButton icon="Search" label="Search (md)" size="md" />
            <IconButton icon="Search" label="Search (lg)" size="lg" />
        </Row>
    ),
}

/** Custom icon pixel size (default 12 — an exact 0.5 scale of the 24×24 pixel-icon grid). */
export const IconSize: Story = {
    render: () => (
        <Row wrap={false} gap="0">
            <IconButton
                icon="Settings"
                label="Settings (12px, current default)"
                iconSize={12}
            />
            <IconButton icon="Settings" label="Settings (16px)" iconSize={16} />
            <IconButton icon="Settings" label="Settings (24px)" iconSize={24} />
        </Row>
    ),
}

/** NO OUTLINE, ON ANY BUTTON, MOUSE OR KEYBOARD — not even `:focus-visible` (user request,
 *  2026-09-23; see Button.module.css's `.btn:focus, .btn:focus-visible { outline: none }`). The
 *  user's original complaint was a ring left on an icon bracket button after a CLICK, so this
 *  proves both paths: `tab()` focuses the first button via the keyboard (the one path the UA's own
 *  `:focus-visible` ring would otherwise paint) and a `click()` focuses the second via the mouse.
 *  Both assert the SAME three facts — the element actually matches `:focus-visible` (so the check
 *  is not vacuously true against an unfocused element), `outlineStyle` is `none`, and `boxShadow`
 *  is `none` (the other property a stray ring could hide behind). */
export const NoFocusRing: Story = {
    render: () => (
        // buttons are Tab stops only inside a form scope
        <TabScopeContext.Provider value={true}>
            <Row wrap={false} gap="0">
                <IconButton icon="Star" label="Star" />
                <IconButton icon="Settings" label="Settings" />
            </Row>
        </TabScopeContext.Provider>
    ),
    play: async ({ canvasElement }) => {
        const buttons = [
            ...canvasElement.querySelectorAll<HTMLButtonElement>('button'),
        ]
        const [first, second] = buttons

        await userEvent.tab()
        expect(first!.matches(':focus-visible')).toBe(true)
        expect(getComputedStyle(first!).outlineStyle).toBe('none')
        expect(getComputedStyle(first!).boxShadow).toBe('none')

        await userEvent.click(second!)
        expect(getComputedStyle(second!).outlineStyle).toBe('none')
        expect(getComputedStyle(second!).boxShadow).toBe('none')
    },
}

/** A row as used in a view-bar / toolbar: BaseView's Source toggle (on), a plain action, and the
 *  shared `x` for close. */
export const ToolbarGroup: Story = {
    render: () => (
        <Row
            label="typical toolbar group"
            wrap={false}
            gap="0"
        >
            <IconButton icon="Code" label="Source" variant="selected" />
            <IconButton icon="Settings" label="Settings" />
            <CloseButton label="Close" />
        </Row>
    ),
}

/** The same states in a toolbar (an IconBar) and standalone, stacked so they compare column by
 *  column: one block width, one pitch, whatever the host. */
export const ToolbarAndStandalone: Story = {
    render: () => {
        const set = () => (
            <>
                <IconButton icon="Search" label="Search" />
                <IconButton
                    icon="Inbox"
                    label="Inbox (unselected)"
                    variant="unselected"
                />
                <IconButton
                    icon="Settings"
                    label="Settings (selected)"
                    variant="selected"
                />
                <IconButton icon="Trash2" label="Delete" danger />
                <IconButton icon="Star" label="Star (disabled)" disabled />
            </>
        )
        return (
            <Row column gap="10px">
                <IconBar label="Toolbar">{set()}</IconBar>
                <Row wrap={false} gap="0">
                    {set()}
                </Row>
            </Row>
        )
    },
}

const TOOLS = ['Pencil', 'Eraser', 'Square', 'Box']

/** A toggle group (the drawing dock's stacked shape) with the selection in two different places,
 *  free-standing and in an IconBar. Every member is the same square block, on or off, so the rows
 *  are one width, the blocks touch and moving the selection never shifts a sibling. `play`
 *  measures it. */
export const ToggleGroupWidth: Story = {
    render: () => (
        <Row column gap="10px">
            {[0, 2].map(on => (
                <div
                    data-testid="group"
                    style={{ display: 'inline-flex', 'align-self': 'flex-start' }}
                >
                    {TOOLS.map((icon, i) => (
                        <IconButton
                            {...{ icon }}
                            label={icon}
                            variant={i === on ? 'selected' : 'unselected'}
                        />
                    ))}
                </div>
            ))}
            {[0, 2].map(on => (
                <IconBar label="Toggle bar" data-testid="bar">
                    {TOOLS.map((icon, i) => (
                        <IconButton
                            {...{ icon }}
                            label={icon}
                            variant={i === on ? 'selected' : 'unselected'}
                        />
                    ))}
                </IconBar>
            ))}
        </Row>
    ),
    play: async ({ canvasElement }) => {
        for (const id of ['group', 'bar']) {
            const rows = [
                ...canvasElement.querySelectorAll<HTMLElement>(
                    `[data-testid="${id}"]`,
                ),
            ]
            expect(rows.length).toBe(2)
            for (const row of rows) {
                const boxes = [...row.querySelectorAll('button')].map(b => b.getBoundingClientRect())
                boxes.slice(1).forEach((b, i) => {
                    expect(Math.abs(b.left - boxes[i]!.right)).toBeLessThan(0.5)
                    expect(b.width).toBe(boxes[i]!.width)
                })
            }
            const [a, b] = rows.map(r => r.getBoundingClientRect().width)
            expect(Math.abs(a! - b!)).toBeLessThan(0.5)
        }
    },
}

/** The hover name. An icon button publishes `title ?? label` as `data-tooltip` and carries no
 *  native `title`; the bubble itself comes from the global TooltipHost (mounted once in the app
 *  and in Storybook's preview), not from this component. `play` pins the attribute contract. */
export const Tooltip: Story = {
    render: () => (
        <Row wrap={false} gap="0">
            <IconButton icon="Star" label="Star" />
            <IconButton icon="Search" label="Search" title="Search (Mod+F)" />
            <IconButton icon="Search" label="Find in note" keybinding="find" />
        </Row>
    ),
    play: async ({ canvasElement }) => {
        const [star, search, find] = [...canvasElement.querySelectorAll('button')]
        expect(find!.getAttribute('data-tooltip')).toBe('Find in note')
        expect(find!.getAttribute('data-tooltip-keybinding')).toBe('find')
        expect(star!.hasAttribute('data-tooltip-keybinding')).toBe(false)
        // the bubble carries the live combo as a Kbd
        const r = find!.getBoundingClientRect()
        document.dispatchEvent(
            new PointerEvent('pointermove', {
                clientX: r.left + r.width / 2,
                clientY: r.top + r.height / 2,
                pointerType: 'mouse',
                bubbles: true,
            }),
        )
        await waitFor(() => expect(document.querySelector('[data-tooltip-bubble] [data-kbd]')).not.toBeNull(), {
            timeout: 3000,
        })
        expect(star!.getAttribute('data-tooltip')).toBe('Star')
        expect(search!.getAttribute('data-tooltip')).toBe('Search (Mod+F)')
        expect(star!.getAttribute('aria-label')).toBe('Star')
        expect(star!.hasAttribute('title')).toBe(false)
        expect(search!.hasAttribute('title')).toBe(false)
    },
}
