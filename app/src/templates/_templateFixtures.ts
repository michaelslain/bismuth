// Story data for the template browser: the daemon's real crons, a kind with no instructions, and a few
// note templates standing in for the notes tab until it has its own.
import type { TemplateItem } from './templateItems'

export { CRON_TEMPLATE_ITEMS as CRON_ITEMS } from '../daemon/cronTemplateItems'
export { CRON_TEMPLATE_GROUPS as CRON_GROUPS } from '../../../core/src/cronTemplates'

export const PLAIN_ITEM: TemplateItem = {
    id: 'meeting',
    name: 'meeting',
    group: 'work',
    does: 'A page for one meeting.',
    uses: ['keep what was decided in one place'],
}

export const NOTE_GROUPS = ['school', 'work', 'life'] as const

export const NOTE_ITEMS: TemplateItem[] = [
    {
        id: 'lecture',
        name: 'lecture',
        group: 'school',
        does: 'A page for one class, with room for questions you want to ask next time.',
        uses: ['take notes in class', 'turn a lecture into flashcards later', 'see what you missed'],
        examplePage: true,
        example: '# Cell division\n\n**questions**\n- why does mitosis need four phases?\n\n**notes**\n- prophase: chromosomes condense',
    },
    {
        id: 'reading',
        name: 'reading',
        group: 'school',
        does: 'A page for a book or paper: what it says, and what you think of it.',
        uses: ['keep a quote with its page', 'write a summary as you go'],
        examplePage: true,
        example: '# The selfish gene\n\n> "We are survival machines"  p. 19\n\n**my take**\n- the gene, not the animal, is what is selected',
    },
    { ...PLAIN_ITEM, examplePage: true, example: '# Planning, monday\n\n**decided**\n- launch moves to friday\n\n**to do**\n- [ ] tell support' },
    {
        id: 'trip',
        name: 'trip',
        group: 'life',
        does: 'A page for a trip: where you stay, what to pack, what to see.',
        uses: ['pack without forgetting the charger', 'keep bookings in one place'],
        examplePage: true,
        example: '# Lisbon\n\n**stay**\n- Alfama, 3 nights\n\n**pack**\n- [ ] adapter',
    },
]
