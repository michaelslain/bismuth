import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import AreaPicker from './AreaPicker'

const meta = {
    title: 'Calendar/Slice/AreaPicker',
    component: AreaPicker,
    parameters: { layout: 'padded' },
    args: { areas: ['school', 'studio', 'life'], only: [], onChange: () => {} },
    render: args => {
        const [only, setOnly] = createSignal(args.only)
        return <AreaPicker areas={args.areas} only={only()} onChange={setOnly} />
    },
} satisfies Meta<typeof AreaPicker>

export default meta
type Story = StoryObj<typeof meta>

export const All: Story = {}
export const One: Story = { args: { only: ['school'] } }
