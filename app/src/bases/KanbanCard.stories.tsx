// Visual spec for <KanbanCard> — the read-only face of one kanban card (title in the prose
// register, then each property as its key above its value, read as a note reads it), rendered standalone (outside KanbanView's board/drag
// machinery) over a sample row. See DESIGN.md's register rule + acceptance 6-9.
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import type { Row } from '../../../core/src/bases/types'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { KanbanCard } from './KanbanCard'
import { sampleBaseConfig, SAMPLE_ROWS } from '../ui/_baseFixtures'
import { roadmapBase } from '../ui/_roadmapBoard'
import { cardFoldKey, setCardFolded } from './cardFold'
import { expectGridDash } from '../ui/ascii/_dashProbe'

const meta = {
    title: 'Bases/KanbanCard',
    component: KanbanCard,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof KanbanCard>

export default meta
type Story = StoryObj<typeof meta>

const config = sampleBaseConfig()
const noop = () => {}
const noopRename = async () => undefined

function Card(props: Parameters<typeof KanbanCard>[0]) {
    return (
        <div style={{ width: '240px' }}>
            <KanbanCard {...props} />
        </div>
    )
}

/** Read-only face: title in the prose register (the prose serif), then each property (a date, a
 *  select, a number) as its key above its value. */
export const Default: Story = {
    render: () => (
        <Card
            row={SAMPLE_ROWS[1]}
            titleCol="file.name"
            metaCols={['due', 'status', 'priority']}
            config={config}
            editable={false}
            onEditingChange={noop}
            onRename={noopRename}
            onSetMeta={noop}
            onDelete={noop}
            siblingValues={() => []}
        />
    ),
    play: async ({ canvasElement }) => {
        // a property's `label - - -` leader is the grid's dash
        const rules = canvasElement.querySelectorAll<HTMLElement>('[data-dash-rule]')
        expect(rules.length).toBeGreaterThan(0)
        const root = getComputedStyle(document.documentElement)
        const dash = parseFloat(root.getPropertyValue('--ascii-dash'))
        const pitch = parseFloat(root.getPropertyValue('--ascii-pitch'))
        for (const r of rules) {
            await expectGridDash(r, 'label leader')
            // the leader runs to the card's content edge: its last dash ends within one gap of it,
            // and the rule holds whole dashes: its width plus one gap is a whole number of pitches
            // (slack falls at the label end)
            const rect = r.getBoundingClientRect()
            const key = r.closest<HTMLElement>('[data-kb-key]')!.getBoundingClientRect()
            const lastDashEnd = rect.right - (pitch - dash)
            expect(key.right - lastDashEnd, 'last dash ends at the content edge').toBeLessThanOrEqual(
                pitch - dash + 0.5,
            )
            const whole = (rect.width + pitch - dash) / pitch
            expect(Math.abs(whole - Math.round(whole))).toBeLessThan(0.5 / pitch)
        }
    },
}

const LONG_KEY = 'quarterly planning review owner'

/** A long user-named property: its value is a block under its key, at the card's full width. */
export const LongPropertyName: Story = {
    render: () => (
        <Card
            row={{
                ...SAMPLE_ROWS[1],
                note: {
                    ...SAMPLE_ROWS[1].note,
                    [LONG_KEY]: 'someone with a long name',
                },
            }}
            titleCol="file.name"
            metaCols={['status', LONG_KEY]}
            config={config}
            editable={false}
            onEditingChange={noop}
            onRename={noopRename}
            onSetMeta={noop}
            onDelete={noop}
            siblingValues={() => []}
        />
    ),
    play: async ({ canvasElement }) => {
        // Every value is a block under its key, so a long key never squeezes it: the value takes
        // the card's full width.
        within(canvasElement).getByText(LONG_KEY)
        const value = within(canvasElement).getByText(
            'someone with a long name',
        )
        const card = canvasElement.querySelector<HTMLElement>('[style*="width"]')!
        const block = value.closest<HTMLElement>('[data-edit-target]')!
        expect(block.getBoundingClientRect().width).toBeGreaterThan(
            card.getBoundingClientRect().width * 0.6,
        )
    },
}

/** No `order:` properties left after the title — the card face is title-only, no meta grid
 *  at all. */
export const NoProperties: Story = {
    render: () => (
        <Card
            row={SAMPLE_ROWS[0]}
            titleCol="file.name"
            metaCols={[]}
            config={config}
            editable={false}
            onEditingChange={noop}
            onRename={noopRename}
            onSetMeta={noop}
            onDelete={noop}
            siblingValues={() => []}
        />
    ),
}

/** A long title wraps (`overflow-wrap: anywhere`) inside the card's fixed width instead of
 *  overflowing it, still rendered in the prose register. */
export const LongTitle: Story = {
    render: () => {
        const row: Row = {
            ...SAMPLE_ROWS[3],
            file: {
                ...SAMPLE_ROWS[3].file,
                name: 'Investigate the intermittent websocket disconnect affecting the mobile app during background sync',
            },
        }
        return (
            <Card
                row={row}
                titleCol="file.name"
                metaCols={['status']}
                config={config}
                editable={false}
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        )
    },
}

/** `editable` + `hideLabels` (#105) — the card is tappable and the meta grid collapses to a
 *  single column of values with no key. */
export const HideLabels: Story = {
    render: () => (
        <Card
            row={SAMPLE_ROWS[4]}
            titleCol="file.name"
            metaCols={['priority', 'tags', 'done']}
            config={config}
            editable
            hideLabels
            onEditingChange={noop}
            onRename={noopRename}
            onSetMeta={noop}
            onDelete={noop}
            siblingValues={id => SAMPLE_ROWS.map(r => r.note[id])}
        />
    ),
}

/** A declared `markdown` property body (acceptance 9) — prose register at `--fs-ui-prose`, no key,
 *  spanning the full card width. */
export const MarkdownDescription: Story = {
    render: () => {
        const markdownConfig = sampleBaseConfig({
            properties: { description: { type: { kind: 'markdown' } } },
            declaredProperties: ['status', 'priority', 'done', 'due', 'tags', 'description'],
        })
        const row: Row = {
            ...SAMPLE_ROWS[0],
            note: {
                ...SAMPLE_ROWS[0].note,
                description:
                    '**Ship** the roadmap draft to the team by Friday.\n\n- gather feedback\n- revise scope',
            },
        }
        return (
            <Card
                row={row}
                titleCol="file.name"
                metaCols={['status', 'description']}
                config={markdownConfig}
                editable={false}
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        )
    },
}

/** Tags (acceptance 8) — the app's existing `[tag]` chip rendering, on their own line with no
 *  key. */
export const Tags: Story = {
    render: () => (
        <Card
            row={SAMPLE_ROWS[3]}
            titleCol="file.name"
            metaCols={['tags']}
            config={config}
            editable={false}
            onEditingChange={noop}
            onRename={noopRename}
            onSetMeta={noop}
            onDelete={noop}
            siblingValues={() => []}
        />
    ),
}

/** A boolean property is the shared `[ ]` / `[x]` glyph (BooleanValue) inside the value cell. */
export const BooleanProperty: Story = {
    render: () => (
        <Card
            row={SAMPLE_ROWS[2]}
            titleCol="file.name"
            metaCols={['done']}
            config={config}
            editable={false}
            onEditingChange={noop}
            onRename={noopRename}
            onSetMeta={noop}
            onDelete={noop}
            siblingValues={() => []}
        />
    ),
}

/** Keyboard path for the whole-card open (#compass finding 2): `Enter` and `Space` on the
 *  focused card face open CardEditModal, same as a pointer tap on the bare body. */
export const KeyboardOpensEdit: Story = {
    render: () => (
        <div style={{ width: '240px' }}>
            <KanbanCard
                row={SAMPLE_ROWS[1]}
                titleCol="file.name"
                metaCols={['priority', 'tags']}
                config={config}
                editable
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const face = canvas.getByRole('button', { name: /^edit /i })

        face.focus()
        await userEvent.keyboard('{Enter}')
        await within(document.body).findByRole('dialog', { name: 'edit card' })
        // The modal opens with the title field focused; its first Escape cancels the field
        // (CardEditModal), the second closes the card.
        await userEvent.keyboard('{Escape}')
        await userEvent.keyboard('{Escape}')
        await waitFor(() =>
            expect(within(document.body).queryByRole('dialog')).toBeNull(),
        )

        face.focus()
        await userEvent.keyboard(' ')
        await within(document.body).findByRole('dialog', { name: 'edit card' })
    },
}

/** Right-click on the card face opens the same edit modal a tap does (row affordances: no
 *  pencils, right-click opens the editor) — and does not start a drag. */
export const ContextMenuOpensEdit: Story = {
    render: () => (
        <div style={{ width: '240px' }}>
            <KanbanCard
                row={SAMPLE_ROWS[1]}
                titleCol="file.name"
                metaCols={['priority', 'tags']}
                config={config}
                editable
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const face = canvas.getByRole('button', { name: /^edit /i })

        face.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        )
        await within(document.body).findByRole('dialog', { name: 'edit card' })
    },
}

/** Non-editable face carries neither `role` nor `tabIndex` — there is nothing to activate. */
export const NotEditableHasNoButtonRole: Story = {
    render: () => (
        <div style={{ width: '240px' }}>
            <KanbanCard
                row={SAMPLE_ROWS[1]}
                titleCol="file.name"
                metaCols={['priority', 'tags']}
                config={config}
                editable={false}
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        expect(canvas.queryByRole('button', { name: /^edit /i })).toBeNull()
        const face = canvasElement.querySelector('[class*="kbCardFace"]')
        expect(face?.hasAttribute('tabindex')).toBe(false)
    },
}

/** A declared `number` with a format reads through `formatNumberDisplay` — a currency here. */
export const NumberFormat: Story = {
    render: () => {
        const numberConfig = sampleBaseConfig({
            properties: {
                priority: { type: { kind: 'number', number: 'currency', unit: 'USD' } },
            },
        })
        const row: Row = {
            ...SAMPLE_ROWS[0],
            note: { ...SAMPLE_ROWS[0].note, priority: 1250 },
        }
        return (
            <Card
                row={row}
                titleCol="file.name"
                metaCols={['status', 'priority']}
                config={numberConfig}
                editable={false}
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.textContent).toContain('$1,250'))
    },
}

/** A `tags` property declared as a `multiselect` still reads as `#tag`, not bracket chips. */
export const DeclaredMultiselectTags: Story = {
    render: () => {
        const tagConfig = sampleBaseConfig({
            properties: {
                tags: { type: { kind: 'multiselect', options: ['reading', 'urgent', 'ideas'] } },
            },
            declaredProperties: ['status', 'tags'],
        })
        const row: Row = {
            ...SAMPLE_ROWS[0],
            note: { ...SAMPLE_ROWS[0].note, tags: ['reading', 'urgent'] },
        }
        return (
            <Card
                row={row}
                titleCol="file.name"
                metaCols={['tags']}
                config={tagConfig}
                editable={false}
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(canvasElement.textContent).toContain('#reading, #urgent')
        })
    },
}

/** A declared `multiselect` shows one bracket chip per selected value. */
export const Multiselect: Story = {
    render: () => {
        const msConfig = sampleBaseConfig({
            properties: {
                labels: { type: { kind: 'multiselect', options: ['alpha', 'beta', 'gamma'] } },
            },
            declaredProperties: ['status', 'labels'],
        })
        const row: Row = {
            ...SAMPLE_ROWS[0],
            note: { ...SAMPLE_ROWS[0].note, labels: ['alpha', 'gamma'] },
        }
        return (
            <Card
                row={row}
                titleCol="file.name"
                metaCols={['labels']}
                config={msConfig}
                editable={false}
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(canvasElement.textContent).toContain('alpha')
            expect(canvasElement.textContent).toContain('gamma')
        })
    },
}

/** A task-line row (`note.line` is a number) is edited by its own task editor, so the card is
 *  a button that opens nothing. */
export const TaskLineRow: Story = {
    render: () => {
        const row: Row = {
            ...SAMPLE_ROWS[0],
            note: { ...SAMPLE_ROWS[0].note, line: 12, status: 'todo' },
        }
        return (
            <Card
                row={row}
                titleCol="file.name"
                metaCols={['status']}
                config={config}
                editable
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const face = within(canvasElement).getByRole('button', { name: /^edit /i })
        face.focus()
        await userEvent.keyboard('{Enter}')
        await userEvent.click(face)
        expect(within(document.body).queryByRole('dialog')).toBeNull()
    },
}

/** `hasFileIdentity={false}`: the modal renders no title field and no delete button. */
export const NoFileIdentity: Story = {
    render: () => (
        <Card
            row={SAMPLE_ROWS[1]}
            titleCol="file.name"
            metaCols={['priority']}
            config={config}
            editable
            hasFileIdentity={false}
            onEditingChange={noop}
            onRename={noopRename}
            onSetMeta={noop}
            onDelete={noop}
            siblingValues={() => []}
        />
    ),
    play: async ({ canvasElement }) => {
        const face = within(canvasElement).getByRole('button', { name: /^edit /i })
        face.focus()
        await userEvent.keyboard('{Enter}')
        const dialog = await within(document.body).findByRole('dialog', { name: 'edit card' })
        expect(within(dialog).queryByPlaceholderText('Untitled')).toBeNull()
        expect(within(dialog).queryByRole('button', { name: 'delete' })).toBeNull()
    },
}

/** Real state: editing a property in the modal commits it. The story's row lives in a signal,
 *  `onSetMeta` writes the value back into it and records the call, so the play asserts both the
 *  commit and the card face showing the new value. */
export const EditPropertyCommits: Story = {
    render: () => {
        const [row, setRow] = createSignal<Row>(SAMPLE_ROWS[1])
        const [commits, setCommits] = createSignal<string[]>([])
        return (
            <div style={{ width: '240px' }}>
                <KanbanCard
                    row={row()}
                    titleCol="file.name"
                    metaCols={['priority']}
                    config={config}
                    editable
                    onEditingChange={noop}
                    onRename={noopRename}
                    onSetMeta={(id, value) => {
                        setCommits(c => [...c, `${id}=${JSON.stringify(value)}`])
                        setRow(r => ({ ...r, note: { ...r.note, [id]: value } }))
                    }}
                    onDelete={noop}
                    siblingValues={() => []}
                />
                <output data-commits>{commits().join(';')}</output>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const face = within(canvasElement).getByRole('button', { name: /^edit /i })
        face.focus()
        await userEvent.keyboard('{Enter}')
        const dialog = await within(document.body).findByRole('dialog', { name: 'edit card' })
        const input = await within(dialog).findByRole('spinbutton')
        await userEvent.clear(input)
        await userEvent.type(input, '7')
        await userEvent.keyboard('{Tab}')
        await waitFor(() =>
            expect(canvasElement.querySelector('[data-commits]')?.textContent).toBe('priority=7'),
        )
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(within(canvasElement).getByText('7')).toBeTruthy())
    },
}

/** A write that fails takes its echo back: the card shows what the note holds, and picking the
 *  same value again writes it. */
export const FailedWriteRetries: Story = {
    render: () => {
        const [row, setRow] = createSignal<Row>(SAMPLE_ROWS[1])
        const [commits, setCommits] = createSignal<string[]>([])
        return (
            <div style={{ width: '240px' }}>
                <KanbanCard
                    row={row()}
                    titleCol="file.name"
                    metaCols={['priority']}
                    config={config}
                    editable
                    onEditingChange={noop}
                    onRename={noopRename}
                    onSetMeta={async (id, value) => {
                        const failed = commits().length === 0
                        setCommits(c => [...c, `${id}=${JSON.stringify(value)}`])
                        if (failed) return false
                        setRow(r => ({ ...r, note: { ...r.note, [id]: value } }))
                        return true
                    }}
                    onDelete={noop}
                    siblingValues={() => []}
                />
                <output data-commits>{commits().join(';')}</output>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const held = String(SAMPLE_ROWS[1].note.priority)
        const face = within(canvasElement).getByRole('button', { name: /^edit /i })
        const commits = () => canvasElement.querySelector('[data-commits]')?.textContent
        const pick = async () => {
            face.focus()
            await userEvent.keyboard('{Enter}')
            const dialog = await within(document.body).findByRole('dialog', { name: 'edit card' })
            const input = await within(dialog).findByRole('spinbutton')
            await userEvent.clear(input)
            await userEvent.type(input, '7')
            await userEvent.keyboard('{Tab}')
            await userEvent.click(within(dialog).getByRole('button', { name: /done/i }))
            await waitFor(() =>
                expect(within(document.body).queryByRole('dialog')).toBeNull(),
            )
        }
        await pick()
        await waitFor(() => expect(commits()).toBe('priority=7'))
        await waitFor(() => expect(within(face).getByText(held)).toBeTruthy())
        expect(within(face).queryByText('7')).toBeNull()
        await pick()
        await waitFor(() => expect(commits()).toBe('priority=7;priority=7'))
        await waitFor(() => expect(within(face).getByText('7')).toBeTruthy())
    },
}

/** An UNDECLARED `description` (no `markdown` type in the config) still renders as a markdown
 *  block on the card face — list intact, an image embed capped at 180px. */
export const UndeclaredDescription: Story = {
    render: () => {
        const row: Row = {
            ...SAMPLE_ROWS[0],
            note: {
                ...SAMPLE_ROWS[0].note,
                description: '**Ship** the draft.\n\n- gather feedback\n- revise scope\n\n![[x.png]]',
            },
        }
        return (
            <Card
                row={row}
                titleCol="file.name"
                metaCols={['status', 'description']}
                config={sampleBaseConfig()}
                editable={false}
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        )
    },
    play: async ({ canvasElement }) => {
        // The description renders as a note renders it (a note view), and its embed is the note's
        // embed, not an HTML image.
        await waitFor(() =>
            expect(canvasElement.querySelector('.cm-editor')).not.toBeNull(),
        )
        await waitFor(() =>
            expect(canvasElement.textContent).toContain('gather feedback'),
        )
        expect(canvasElement.querySelector('ul')).toBeNull()
    },
}

// ── A Roadmap card: the board the user opens daily ─────────────────────────────────────────
const roadmap = roadmapBase()
const roadmapRow = roadmap.rows[0]
const ROADMAP_META = ['about', 'ticket', 'mode', 'hold', 'why', 'items', 'branch', 'session', 'after', 'landed']
const roadmapFoldKey = cardFoldKey(roadmapRow.file.path, String(roadmapRow.note.title))

function RoadmapCard(props: { width?: string }) {
    return (
        <div style={{ width: props.width ?? '300px' }}>
            <KanbanCard
                row={roadmapRow}
                titleCol="title"
                metaCols={ROADMAP_META}
                config={roadmap.config}
                editable
                onEditingChange={noop}
                onRename={noopRename}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        </div>
    )
}

/** A ticket card from the Roadmap board: each property its key above its value, the markdown
 *  `why` and `items` read as a note reads them (task glyphs, muted done lines, list folds). The
 *  triangle left of the title folds the card to its title. */
export const RoadmapTicket: Story = {
    render: () => {
        setCardFolded(roadmapFoldKey, false)
        return <RoadmapCard />
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        // The markdown blocks are note views, never native checkboxes.
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('.cm-editor').length).toBe(2),
        )
        expect(canvasElement.querySelector('input[type="checkbox"]')).toBeNull()
        const card = canvasElement.querySelector<HTMLElement>('[role="button"]')!
        // The note views mount and lay out after the first frame: measure once the height holds.
        let open = 0
        await waitFor(
            async () => {
                const a = card.getBoundingClientRect().height
                await new Promise(r => setTimeout(r, 150))
                open = card.getBoundingClientRect().height
                expect(open).toBe(a)
            },
            { timeout: 5000 },
        )
        await userEvent.click(c.getByRole('button', { name: 'Collapse card' }))
        await waitFor(() =>
            expect(card.getBoundingClientRect().height).toBeLessThan(open / 2),
        )
        // The fold claimed its press: no edit modal opened.
        expect(document.querySelector('[role="dialog"]')).toBeNull()
        await userEvent.click(c.getByRole('button', { name: 'Expand card' }))
        await waitFor(() =>
            expect(card.getBoundingClientRect().height).toBeCloseTo(open, -1),
        )
        // A fold inside the prose (the done tasks) is the prose's press, not a tap on the card.
        const done = await c.findByText('1 completed')
        await userEvent.click(done)
        expect(document.querySelector('[role="dialog"]')).toBeNull()
        await userEvent.click(done) // back open, so the story rests as it started
        // A tap on the card's own text opens its editor.
        await userEvent.click(c.getByText('kanban cards read like notes'))
        await waitFor(() =>
            expect(document.querySelector('[role="dialog"]')).not.toBeNull(),
        )
        await userEvent.keyboard('{Escape}')
    },
}

/** The same card folded: the title only, the triangle kept shown. Folding is remembered per card
 *  across reloads. */
export const RoadmapTicketFolded: Story = {
    render: () => {
        setCardFolded(roadmapFoldKey, true)
        return <RoadmapCard />
    },
}

const renameCalls: string[] = []

/** The dialog commits its title on Enter and again on `done`: the card renames once. */
export const RenameCommitsOnce: Story = {
    render: () => (
        <div style={{ width: '240px' }}>
            <KanbanCard
                row={SAMPLE_ROWS[1]}
                titleCol="file.name"
                metaCols={['priority']}
                config={config}
                editable
                onEditingChange={noop}
                onRename={async title => {
                    renameCalls.push(title)
                    return `board/${title}.md`
                }}
                onSetMeta={noop}
                onDelete={noop}
                siblingValues={() => []}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        renameCalls.length = 0
        const face = within(canvasElement).getByRole('button', { name: /^edit /i })
        face.focus()
        await userEvent.keyboard('{Enter}')
        const dialog = await within(document.body).findByRole('dialog', {
            name: 'edit card',
        })
        await userEvent.keyboard('Renamed{Enter}')
        await userEvent.click(within(dialog).getByRole('button', { name: /done/i }))
        await waitFor(() => expect(renameCalls).toEqual(['Renamed']))
    },
}
