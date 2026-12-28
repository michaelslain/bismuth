// The iridescent bismuth on one theme's own background; the theme toolbar picks it.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import ThemeMark from './ThemeMark'

const meta = { title: 'Design system/ThemeMark', component: ThemeMark, parameters: { layout: 'fullscreen' }, args: { theme: 'ink' } } satisfies Meta<typeof ThemeMark>
export default meta
export const OneTheme: StoryObj<typeof meta> = {}
