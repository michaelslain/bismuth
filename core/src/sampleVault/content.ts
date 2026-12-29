// core/src/sampleVault/content.ts
// The notes and bases of the sample vault a person can open from the first-run setup: someone learning the night
// sky, one object at a time. The subject gives every part of the app something real to hold: notes that cluster by
// constellation, a board over those notes, evenings with dates, a deck, and a PDF (chartPdf.ts).
//
// PURE DATA, NO I/O, nothing random: the same day gives the same vault. Every date hangs on `today`, so the
// calendar and the tasks are current on the day the vault is made.
import { addDaysISO } from '../dates'
import { DEFAULT_THEME, type ThemeName } from '../theme/tokens'
import { EVENING_SKY, KINDS, OBJECTS, SHOWERS, type Kind, type SkyObject } from './messier'

export const CHART_PDF = 'library/Reading a star chart.pdf'

const jsonl = (config: object, rows: object[] = []) => [config, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n'
const list = (parts: string[]) => new Intl.ListFormat('en').format(parts)
const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1)
const a = (word: string) => `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`

const SITES = ['Fallow Hill', 'Reservoir Road', 'Back garden']
/** What each kind looks like in a small telescope. */
const LOOKS: Record<Kind, [string, string]> = {
    oc: ['Sharp pinpoints that fill the field at low power.', 'Better in binoculars than at high power.'],
    gc: ['A soft ball at 40x, grainy at the rim at 120x.', 'Bright in the middle, and the edge breaks into stars.'],
    sg: ['A long glow with a brighter middle.', 'Looking a little to the side brought out the outer haze.'],
    eg: ['Small, smooth and round, easy to take for a star.', 'A faint oval that never changes with power.'],
    ig: ['A bright splinter with a mottled middle.', 'Thin and uneven, like a scratch.'],
    pn: ['A small grey disc, clearly not a star.', 'It takes high power well.'],
    dn: ['Wings of grey light around the stars.', 'Faint at first, and wider the longer you look.'],
    sr: ['A pale smudge, no threads in this telescope.', 'Hard to hold. It needs a darker site.'],
}

type Night = { day: string; hours: number; seeing: number; site: string; seen: SkyObject[] }

const upIn = (day: string) => EVENING_SKY[Number(day.slice(5, 7)) - 1]!

/** What is up this month and not seen yet, two or three of it. */
function upNext(today: string): SkyObject[] {
    const up = OBJECTS.filter(o => o.id !== 'M42' && upIn(today).includes(o.constellation))
    return up.filter((_, i) => i % 2 === 0).slice(0, Math.min(3, up.length - 2))
}

/** A dozen evenings over the last twelve weeks, each on two or three objects that stood high that month. */
function nights(today: string, next: SkyObject[]): Night[] {
    return Array.from({ length: 12 }, (_, i) => {
        const day = addDaysISO(today, -(2 + i * 7 - (i % 3)))
        const up = OBJECTS.filter(o => !next.includes(o) && upIn(day).includes(o.constellation))
        const seen = [...new Set([0, 1, 2].slice(0, 2 + (i % 2)).map(k => up[(i * 2 + k) % up.length]!))].sort((x, y) => OBJECTS.indexOf(x) - OBJECTS.indexOf(y))
        return { day, hours: Math.min(1 + ((i * 3) % 4) / 2, (24 - darkAt(day)) / 2), seeing: 1 + ((i * 2 + 2) % 5), site: SITES[i % SITES.length]!, seen }
    }).reverse()
}

const nightNote = (n: Night) => `---
tags: [night]
date: ${n.day}
site: ${n.site}
hours: ${n.hours}
seeing: ${n.seeing}
---

# ${n.day}

${n.site}, ${n.hours === 1 ? 'an hour' : `${n.hours} hours`} out, [[Seeing]] ${n.seeing} of 5.

${n.seen.map((o, i) => `- [[${o.id}]]: ${LOOKS[o.kind][(i + n.seeing) % 2]}`).join('\n')}
`

const objectNote = (o: SkyObject, status: string, seenOn: string[]) => `---
tags: [object]
${o.name ? `name: ${o.name}\n` : ''}kind: ${KINDS[o.kind]}
constellation: ${o.constellation}
magnitude: ${o.magnitude}
status: ${status}
---

# ${o.id}

${o.name ? `The ${o.name}, ${a(KINDS[o.kind])}` : capital(a(KINDS[o.kind]))} of [[Magnitude|magnitude]] ${o.magnitude.toFixed(1)} in [[${o.constellation}]].

${seenOn.length ? `Seen on ${list(seenOn.map(d => `[[${d}]]`))}.` : 'Not seen yet.'}
`

const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2000, i, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }))

const constellationNote = (name: string) => {
    const own = OBJECTS.filter(o => o.constellation === name)
    return `---
tags: [constellation]
---

# ${name}

Best in the evening in ${list(MONTHS.filter((_, i) => EVENING_SKY[i]!.includes(name)))}.

On the [[Observing list]]: ${list(own.map(o => `[[${o.id}]]`))}.
`
}

const IDEAS: Record<string, string> = {
    Magnitude: `How bright something looks. Smaller is brighter, and five steps are a factor of a hundred:

$$m_1 - m_2 = -2.5\\,\\log_{10}\\frac{F_1}{F_2}$$

From a dark site the eye reaches about magnitude 6. [[M45]] is easy, and [[M1]] needs a telescope.

A cluster's number adds up all of its light, so a large one looks fainter than its number says.
`,
    Seeing: `How steady the air is, from 1 (boiling) to 5 (still). It is worth writing down every night, because it explains the rest.

It is always worse near the horizon, so ==wait for things to climb==.

Compare [[Magnification]].
`,
    Magnification: `Two focal lengths and one division:

$$M = \\frac{f_{\\text{telescope}}}{f_{\\text{eyepiece}}}$$

A 1000 mm telescope with a 25 mm eyepiece gives 40x. More power makes the view dimmer, and past what the [[Seeing]] allows it only makes the blur bigger.
`,
    'Star hopping': `Finding something faint by walking to it from something bright, one field of view at a time.

1. Find the bright star on the chart and in the sky.
2. Hold the chart the way the sky is turned.
3. Move one field, match the pattern, move again.

A good first hop is from the belt of [[Orion]] down to [[M42]]. The chart for it is in [[Reading a star chart.pdf]].
`,
}

const CARDS: [front: string, back: string][] = [
    ['Which constellation holds M42?', '**Orion**, just below the belt'],
    ['Which is brighter, magnitude 2 or magnitude 5?', 'Magnitude 2. Smaller is brighter'],
    ['What is M45 better known as?', 'The **Pleiades**'],
    ['How many times brighter is five magnitudes?', 'A hundred times'],
    ['What is star hopping?', 'Finding something faint by moving from a bright star, one field of view at a time'],
    ['How do you work out magnification?', '$$M = \\frac{f_{\\text{telescope}}}{f_{\\text{eyepiece}}}$$'],
    ['Which two galaxies sit beside M31?', 'M32 and M110'],
    ['On a star chart with north at the top, which side is east?', 'The left, because you look up at it'],
]

/** When it is dark enough to begin in each month, January first, clock change and summer dusk allowed for. In half hours past noon. */
const DARK = [15, 15, 18, 19, 20, 20, 20, 20, 18, 17, 14, 14]
const clock = (half: number) => (half >= 24 ? '23:59' : `${12 + Math.floor(half / 2)}:${half % 2 ? '30' : '00'}`)
const darkAt = (day: string) => DARK[Number(day.slice(5, 7)) - 1]!

/** The next time a yearly date falls on or after `today`. */
const nextYearly = (today: string, monthDay: string) => {
    const year = Number(today.slice(0, 4))
    return monthDay >= today.slice(5) ? `${year}-${monthDay}` : `${year + 1}-${monthDay}`
}

export type SampleOptions = {
    theme?: ThemeName
    /** Whether the keys on the first page are named the way a Mac has them. */
    mac?: boolean
}

/** The vault's text files, keyed by vault-relative path. */
export function sampleVaultFiles(today: string, { theme = DEFAULT_THEME, mac = false }: SampleOptions = {}): Record<string, string> {
    const d = (n: number) => addDaysISO(today, n)
    const next = upNext(today)
    const target = next[0]!
    const log = nights(today, next)
    const seenOn = (o: SkyObject) => log.filter(n => n.seen.includes(o)).map(n => n.day)
    const statusOf = (o: SkyObject) => (seenOn(o).length ? 'seen' : next.includes(o) ? 'next' : 'to find')
    const key = mac ? 'Cmd' : 'Ctrl'

    const files: Record<string, string> = {}
    for (const o of OBJECTS) files[`objects/${o.id}.md`] = objectNote(o, statusOf(o), seenOn(o))
    for (const c of new Set(OBJECTS.map(o => o.constellation))) files[`constellations/${c}.md`] = constellationNote(c)
    for (const n of log) files[`nights/${n.day}.md`] = nightNote(n)
    for (const [name, body] of Object.entries(IDEAS)) files[`ideas/${name}.md`] = `---\ntags: [idea]\n---\n\n# ${name}\n\n${body}`

    files['Observing list.base.jsonl'] = jsonl({
        type: 'base', source: 'notes where file.hasTag("object")', view: 'kanban', groupBy: { property: 'status' },
        columns: ['to find', 'next', 'seen'], order: ['name', 'kind', 'constellation'], hideLabels: true,
    })
    files['Nights.base.jsonl'] = jsonl({
        type: 'base', source: 'notes where file.hasTag("night")', view: 'table', order: ['file.name', 'site', 'hours', 'seeing'],
        sort: [{ property: 'date', direction: 'DESC' }], summaries: { 'note.hours': 'Sum', 'note.seeing': 'Average' },
    })

    const club = d(-26)
    const saturday = d([6, 5, 11, 10, 9, 8, 7][new Date(`${today}T00:00Z`).getUTCDay()]!)
    const events = [
        {
            title: 'Club night', date: club, startTime: '19:30', endTime: '21:30', category: 'Club', location: 'Library, room 2',
            recurrence: JSON.stringify({ type: 'weekly', startDate: club, seriesId: 'club' }),
        },
        ...log.map(n => ({ title: list(n.seen.map(o => o.id)), date: n.day, startTime: clock(darkAt(n.day)), endTime: clock(darkAt(n.day) + n.hours * 2), category: 'Observing', location: n.site })),
        { title: `Find ${target.id}`, date: d(1), startTime: clock(darkAt(d(1))), endTime: clock(darkAt(d(1)) + 4), category: 'Observing', location: 'Fallow Hill' },
        { title: 'Dark sky weekend', date: saturday, startTime: clock(darkAt(saturday)), endTime: '23:59', category: 'Observing', location: 'Reservoir Road' },
        { title: 'Collect the new eyepiece', date: d(0), startTime: '11:00', endTime: '11:30', category: 'Errands' },
        { title: 'Print charts for the club', date: d(2), startTime: '10:00', endTime: '10:30', category: 'Errands' },
        ...SHOWERS.map(([name, peak]) => ({ title: `${name} peak`, date: nextYearly(today, peak), category: 'Sky' })),
    ]
    files['Calendar.base.jsonl'] = jsonl(
        {
            type: 'base', view: 'calendar',
            categories: [{ name: 'Observing', color: 'blue' }, { name: 'Club', color: 'violet' }, { name: 'Sky', color: 'gold' }, { name: 'Errands', color: 'green' }],
        },
        events.map((e, i) => ({ id: `sample-${i}`, ...e })),
    )
    files['Star cards.base.jsonl'] = jsonl(
        { type: 'base', view: 'flashcards', frontField: 'front', backField: 'back' },
        CARDS.map(([front, back]) => ({ front, back })),
    )

    files['Club talk.md'] = `---
tags: [club]
---

# Club talk

Ten minutes on [[Star hopping]] for people with a new telescope.

- [x] Pick the hop: the belt of [[Orion]] to [[M42]]
- [x] Mark up [[Reading a star chart.pdf]]
- [ ] Say it out loud once, with a clock [due ${d(1)}] [high]
- [ ] Print twelve charts [due ${d(2)}]
- [ ] Find a second hop, to [[${target.id}]] [due ${d(5)}]
`

    files['Start here.md'] = `---
page-width: wide
---

# Start here

This is a sample vault: the notes of someone learning the night sky. Click, change and move anything in it. It is a folder of plain files, and your own notes are not in it.

<!-- columns 1:1 -->

## Look around

- [[Observing list]] is a board. Drag a card, and the note behind it changes.
- [[Calendar]] holds club nights, evenings out and meteor showers.
- [[Reading a star chart.pdf]] has highlights and pen marks. Add your own.
- [[Star cards]] are flashcards. Each one comes back just before you forget it.
- [[M42]] is a note. Its links are the lines in the graph.

<!-- column -->

\`\`\`live-graph
height: 280
\`\`\`

<!-- /columns -->

<!-- columns 2:1 -->

\`\`\`query
of: [[Calendar]]
days: 4
look: columns
title: the next four days
toolbar: false
\`\`\`

<!-- column -->

\`\`\`query
tasks:
where: !note.resolved
sort: note.due
title: to do
toolbar: false
\`\`\`

<!-- /columns -->

## Your own vault

Press \`${key}+Shift+O\` and pick a folder: an empty one, or one that already holds markdown notes. Bismuth opens it from then on, with its own theme and settings. When you are done with the sample, delete its folder.
`

    files['.settings'] = `appearance:
  theme: ${theme}
editor:
  spellcheck: false
homePage: Start here.md
properties:
  name: string
  kind: string
  constellation: string
  magnitude: number
  status: string
  date: date
  site: string
  hours: number
  seeing: number
  order: number
`
    return files
}
