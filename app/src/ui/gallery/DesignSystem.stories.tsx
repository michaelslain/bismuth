// The whole design system on one page, once per theme: fonts, colours, sizes, every component and its
// states, and the app's main surfaces.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import DesignSystem from './DesignSystem'

const meta = { title: 'Design system', component: DesignSystem, parameters: { layout: 'fullscreen' } } satisfies Meta<typeof DesignSystem>
export default meta
type Story = StoryObj<typeof meta>
const on = (theme: string, about: string): Story => ({ args: { theme, about }, globals: { theme } })

export const Ink: Story = on('ink', 'The default. Warm paper ink on charcoal, one sage accent.')
export const Paper: Story = on('paper', "Ink's light counterpart.")
export const Cathode: Story = on('cathode', 'A phosphor terminal. The only theme that glows.')
export const Riso: Story = on('riso', 'Cream paper, indigo ink, printed flat.')
export const Blueprint: Story = on('blueprint', 'Navy drafting paper with a 16px grid. Dark only.')
export const Chalkboard: Story = on('chalkboard', 'A classroom board, written on by hand. Dark only.')
