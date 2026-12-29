// Visual spec for <ChatFullAutoHint>: why an agent still asks while agents.fullAuto is on.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import ChatFullAutoHint from './ChatFullAutoHint'

const meta = { title: 'Chat/ChatFullAutoHint', component: ChatFullAutoHint } satisfies Meta<typeof ChatFullAutoHint>

export default meta

export const Default: StoryObj<typeof meta> = {}
