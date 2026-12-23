import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import Text from '../ui/Text'
import ColumnLine from './ColumnLine'
import { followPull } from './followPull'

const meta = {
    title: 'Editor/ColumnLine',
    component: ColumnLine,
    args: { onAdd: () => {} },
} satisfies Meta<typeof ColumnLine>
export default meta
type Story = StoryObj<typeof meta>

const Stage = (props: { faint?: boolean }) => {
    const [added, setAdded] = createSignal(0)
    const [x, setX] = createSignal(0)
    let from = 0
    return (
        <div style={{ padding: '24px' }}>
            <div style={{ height: '160px', width: '32px', transform: `translateX(${x()}px)` }}>
                <ColumnLine
                    faint={props.faint}
                    onAdd={() => setAdded(n => n + 1)}
                    onPull={
                        props.faint
                            ? undefined
                            : e => {
                                  from = x()
                                  followPull(e, dx => setX(Math.max(0, Math.min(400, from + dx))), done => done || setX(from))
                              }
                    }
                />
            </div>
            <Text>{props.faint ? `added ${added()}` : `added ${added()}, moved ${Math.round(x())}px`}</Text>
        </div>
    )
}

/** Between two columns: pull the line, or press the + for a column there. */
export const Between: Story = { render: () => <Stage /> }
/** Beside the last column, or a part of the note: only the +. */
export const Faint: Story = { render: () => <Stage faint /> }
