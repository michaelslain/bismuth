import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import type { OldCopies } from '../../../core/src/oldCopies/types'
import OldCopiesDialog from './OldCopiesDialog'

const day = (month: number, date: number) => new Date(new Date().getFullYear(), month - 1, date, 12).toISOString()
const NOTE: OldCopies = {
    paths: ['Letter to Anna.md'],
    folder: false,
    total: 17,
    places: [
        { place: 'history', copies: 14, notes: 1, from: day(11, 3), to: day(12, 28) },
        { place: 'repairs', copies: 1, notes: 1, from: day(12, 12), to: day(12, 12) },
        { place: 'errors', copies: 2, notes: 1, from: day(12, 19), to: day(12, 19) },
    ],
}

const meta = {
    title: 'Old copies/OldCopiesDialog',
    component: OldCopiesDialog,
    args: { copies: NOTE, onKeep: () => {}, onDelete: () => {} },
} satisfies Meta<typeof OldCopiesDialog>

export default meta
type Story = StoryObj<typeof meta>

/** A note was hidden and has old copies in three places. */
export const Note: Story = {}

/** A whole folder is one question. */
export const Folder: Story = {
    args: {
        copies: {
            paths: ['journal'],
            folder: true,
            total: 212,
            places: [
                { place: 'history', copies: 209, notes: 38, from: new Date(new Date().getFullYear() - 2, 10, 3).toISOString(), to: day(12, 28) },
                { place: 'repairs', copies: 3, notes: 2, from: day(12, 12), to: day(12, 12) },
            ],
        },
    },
}

/** The vault is the person's own git repository, which a delete leaves as it is. */
export const OwnGit: Story = { args: { copies: { ...NOTE, total: 3, places: NOTE.places.map(p => (p.place === 'history' ? { ...p, stays: 'own' } : p)) } } }

/** A long name gives way, and the buttons do not. */
export const LongName: Story = { args: { copies: { ...NOTE, paths: ['Everything I never said about the summer by the lake and who was there.md'] } } }

/** A delete of a long history takes a while. */
export const Deleting: Story = { args: { deleting: true } }
