// The slice alone in its three looks, and on a real page: the note editor drawing query blocks, with
// their bar, the settings panel, the slash menu and the calendar picker.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createResource, Show } from 'solid-js'
import { writeColumns } from '../../../../../core/src/noteColumns'
import { setTransport } from '../../../api'
import { Editor } from '../../../Editor'
import { refreshVaultTree } from '../../../treeStore'
import CalendarSlice, { type CalendarSliceProps } from './CalendarSlice'
import { noActions, sliceCalendars, sliceFiles, sliceTransport } from './_sliceVault'

const meta: Meta<CalendarSliceProps> = {
    title: 'Calendar/Slice/CalendarSlice',
    component: CalendarSlice,
    parameters: { layout: 'padded' },
    args: { calendars: sliceCalendars(), days: 3, actions: noActions },
}
export default meta
type Story = StoryObj<CalendarSliceProps>

export const List: Story = {}
export const Columns: Story = { args: { look: 'columns' } }
export const Hours: Story = { args: { look: 'hours' } }
/** Tasks have no hours, so tasks alone stay a list. */
export const HoursOfTasks: Story = { args: { look: 'hours', calendars: sliceCalendars().slice(1) } }
export const MissingCalendar: Story = { args: { missing: ['[[Old calendar]]'], days: 1 } }

const block = (...lines: string[]) => ['```query', ...lines, '```'].join('\n')
const BOTH = 'of: [[Calendar]], [[Task Calendar]]'

const onPage = (text: string) => () => {
    setTransport(sliceTransport({ ...sliceFiles(), 'Home.md': text }))
    const [tree] = createResource(refreshVaultTree)
    return (
        <div style={{ height: '100vh' }}>
            <Show when={tree()}>
                <Editor
                    path="Home.md"
                    initialText={text}
                    onSaved={() => {}}
                    noteNames={() => []}
                    memoryNames={() => []}
                    tagNames={() => []}
                />
            </Show>
        </div>
    )
}

/** A home page made of slices: every look, one calendar or both, narrowed to an area. Type `/` on
 *  the last line and pick calendar days to add another. */
export const HomePage: Story = {
    parameters: { layout: 'fullscreen' },
    render: onPage(
        `${writeColumns([
            `## Everything\n\n${block(BOTH, 'days: 3')}`,
            `## School\n\n${block(BOTH, 'days: 3', 'only: school', 'look: columns')}`,
        ])}\n\n## By the hour\n\n${block('of: [[Calendar]]', 'days: 3', 'look: hours')}\n\nTo add another, type / on the line below and pick **calendar days**.\n\n`,
    ),
}
