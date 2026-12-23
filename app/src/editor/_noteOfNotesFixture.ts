// app/src/editor/_noteOfNotesFixture.ts
// Story-only: a few notes, a page made of them, and what their buttons need.
import { setButtonRuntime } from '../buttons/buttonRuntime'
import { buttonKey, parseButtonBlock } from '../../../core/src/buttons/buttonBlock'
import { writeColumns } from '../../../core/src/noteColumns'

/** What a person's vault could hold: `This week` is made of three of the others. */
export const WEEK_FILES: Record<string, string> = {
    'This week.md': `![[Today]]\n\n${writeColumns(['![[Projects]]', '![[Money]]'], [5, 4])}\n\n`,
    'Today.md':
        '---\ntags: [daily]\n---\n\nDentist at 11, then the long stretch until dinner is free.\n\n- [ ] send Ana the flat contract [due 2026-12-24]\n- [ ] pick up the prints\n- [x] water the plants\n\n```button\n- label: Plan my day\n  kind: primary\n  prompt: Plan my day from these tasks.\n- label: What is late?\n  send: What is late?\n```\n',
    'Projects.md': 'What is open, soonest first.\n\n```query\nsource: notes\nview: table\norder: [file.name, note.status]\n```\n',
    'Money.md':
        'Under budget so far. The trip comes out of **January**.\n\n```vega-lite\nwidth: 260\nheight: 130\ndata:\n  values:\n    - {week: w1, euro: 210}\n    - {week: w2, euro: 164}\n    - {week: w3, euro: 238}\n    - {week: w4, euro: 120}\nmark: bar\nencoding:\n  x: {field: week, type: nominal, title: null}\n  y: {field: euro, type: quantitative, title: euro}\n```\n',
    'Trip.md': 'Lisbon with Ana, 12 to 19 April. The flat is two streets up from the river.\n\n| what | euro |\n| --- | --- |\n| flat | 540 |\n| train | 28 |\n',
}

/** Buttons draw; pressing one says it cannot run here. */
export function installStoryButtons(): void {
    setButtonRuntime({
        parse: parseButtonBlock,
        key: buttonKey,
        press: async () => {
            throw new Error('buttons only show their look in this story')
        },
        states: async () => ({}),
        runCommand: async () => {},
        commandLabel: () => undefined,
        daemonEnabled: () => true,
        notOwner: () => false,
        isTrusted: () => false,
        trust: () => {},
    })
}
