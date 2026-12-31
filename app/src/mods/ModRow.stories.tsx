// Visual spec for <ModRow>: one mod on the mods page, one story per state (on, off, limited, crashed, invalid).
// A row subgrids its list, so each story draws it inside the page's columns; the switch is live.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import type { ModListEntry } from '../../../core/src/mods/types'
import ModRow from './ModRow'
import { MODS_FIXTURE } from '../ui/_modsFixtures'

const meta = {
    title: 'Mods/ModRow',
    component: ModRow,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ModRow>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}
const byId = (id: string) => MODS_FIXTURE.find(m => m.id === id)!
/** The page's list columns (ModsPage.module.css `.list`), so the row's subgrid has tracks to take. */
const columns = {
    display: 'grid',
    'grid-template-columns': 'max-content minmax(12ch, max-content) minmax(0, max-content) max-content',
    'column-gap': 'var(--sp-5)',
    'justify-content': 'start',
} as const

const state = (id: string, extra: Partial<ModListEntry> = {}): Story => ({
    args: { mod: { ...byId(id), ...extra }, onSwitch: noop, onOpenManifest: noop },
    render: args => {
        const [mod, setMod] = createSignal<ModListEntry>(args.mod)
        const onSwitch = (on: boolean) =>
            setMod(m => ({ ...m, enabled: on, state: on ? 'on' : 'off', lastFault: null, reason: undefined }))
        return (
            <div style={columns}>
                <ModRow {...args} mod={mod()} onSwitch={onSwitch} />
            </div>
        )
    },
})

/** Switched on: `[x]` in accent, the name in full ink. */
export const On: Story = state('daily-word-count')
/** Switched off: `[ ]`, the name muted. A click turns it on. */
export const Off: Story = state('quick-capture')
/** On, and changed since: `[x]`; hover says that it leaves out the hidden notes, and how to give it them. */
export const Limited: Story = state('daily-word-count', {
    limited: true,
    reason: 'skips hidden notes until you switch it off and on: it was changed',
})
/** Switched off by a fault: `[!]` in danger; hover says why, the tooltip says when and how. */
export const Crashed: Story = state('weather')
/** Manifest problems: `[!]`, the switch locked; hover says how many, the tooltip lists them. */
export const Invalid: Story = state('broken-mod')
