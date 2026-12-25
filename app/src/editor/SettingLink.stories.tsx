// Visual spec for <SettingLink>: on while a text size moves with the others, off while it has its own number.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import SettingLink from './SettingLink'
import { storySetting } from './_findStory'

const meta = {
    title: 'Editor/SettingLink',
    component: SettingLink,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof SettingLink>

export default meta
type Story = StoryObj<typeof meta>

const Live = (p: { linked: boolean }) => {
    const [linked, setLinked] = createSignal(p.linked)
    return (
        <SettingLink
            setting={storySetting('appearance.editorFontSize')}
            linked={linked()}
            onToggle={() => setLinked(l => !l)}
        />
    )
}

const args = { setting: storySetting('appearance.editorFontSize'), linked: true, onToggle: () => {} }

export const Linked: Story = { args, render: () => <Live linked /> }
export const Unlinked: Story = { args: { ...args, linked: false }, render: () => <Live linked={false} /> }
