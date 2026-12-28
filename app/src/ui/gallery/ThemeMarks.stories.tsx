// The iridescent bismuth on every theme's background, moving as it does in the app.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import ThemeMarks from './ThemeMarks'

const meta = { title: 'Design system/ThemeMarks', component: ThemeMarks, parameters: { layout: 'fullscreen' } } satisfies Meta<typeof ThemeMarks>
export default meta
export const EveryTheme: StoryObj<typeof meta> = {}
