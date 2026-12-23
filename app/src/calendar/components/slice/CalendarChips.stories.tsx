import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import CalendarChips from './CalendarChips'
import { setTransport } from '../../../api'
import { sliceFiles, sliceTransport } from './_sliceVault'

const meta = {
    title: 'Calendar/Slice/CalendarChips',
    component: CalendarChips,
    parameters: { layout: 'padded' },
    args: { picked: ['[[Calendar]]'], onChange: () => {} },
    render: args => {
        setTransport(sliceTransport(sliceFiles()))
        const [picked, setPicked] = createSignal(args.picked)
        return <CalendarChips picked={picked()} onChange={setPicked} />
    },
} satisfies Meta<typeof CalendarChips>

export default meta
type Story = StoryObj<typeof meta>

export const OnePicked: Story = {}
