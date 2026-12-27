// bench/readme/vault.ts — the made-up vault the README's pictures and clips are taken in.
//
// It belongs to nobody: an amateur astronomer who logs nights under the sky, works through Messier's
// catalogue and is grinding a telescope mirror. The subject was picked for what it puts on screen: a
// catalogue whose notes cluster by constellation, a log with a year of dates, math, a project board, a
// PDF, a deck of cards.
//
// PURE DATA, NO I/O, and nothing random: the same day gives the same vault, byte for byte.
import { shiftDay } from '../dogfood/vault'
import { EVENING_SKY, KINDS, MESSIER, type Messier } from './messier'

const jsonl = (config: object, rows: object[] = []) => [config, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n'

/** A small seeded generator (mulberry32), so a run never depends on Math.random. */
export const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const SITES = ['Fallow Hill', 'Reservoir Road', 'Back garden']
const LOOKS: Record<string, string[]> = {
    oc: ['Best at low power, a loose spray that fills the field.', 'Sharp pinpoints, two of them faintly orange.', 'Resolved all the way to the edge.'],
    gc: ['Grainy at 120x, a soft ball at 40x.', 'The core never resolved, the halo did.', 'Bright and round, stars popping at the rim.'],
    sg: ['A long glow with a brighter middle.', 'The disc came and went with the seeing.', 'Averted vision brought out the outer haze.'],
    eg: ['A small, smooth, featureless oval.', 'Round fuzz, brightest at the centre.'],
    lg: ['A thin streak, brighter in the middle.', 'Smooth and small, no arms to look for.'],
    ig: ['A bright splinter with a mottled middle.'],
    pn: ['Small, grey and clearly not a star.', 'The filter made it jump out.'],
    dn: ['Wings of grey light, best with the filter in.', 'Glow around the stars, more with averted vision.'],
    sr: ['A pale smudge, no filaments in this scope.'],
    st: ['Easy to find, less to look at.'],
}

export type Night = { day: string; hours: number; seeing: number; site: string; seen: Messier[] }

/** About sixty nights over the year before `today`, each looking at what that month's sky holds. */
export function nights(today: string): Night[] {
    const rnd = seeded(110)
    const out: Night[] = []
    for (let back = 358; back >= 1; back -= 2 + Math.floor(rnd() * 8)) {
        const day = shiftDay(today, -back)
        const up = EVENING_SKY[Number(day.slice(5, 7)) - 1]!
        const where = up[Math.floor(rnd() * up.length)]!
        const near = up[Math.floor(rnd() * up.length)]!
        const pool = MESSIER.filter(m => m.constellation === where || m.constellation === near)
        const seen: Messier[] = []
        for (let i = 0; i < 2 + Math.floor(rnd() * 3); i++) {
            const m = pool[Math.floor(rnd() * pool.length)]!
            if (!seen.includes(m)) seen.push(m)
        }
        out.push({
            day,
            hours: Math.round((0.75 + rnd() * 3.5) * 4) / 4,
            seeing: 1 + Math.floor(rnd() * 5),
            site: SITES[Math.floor(rnd() * SITES.length)]!,
            seen,
        })
    }
    return out
}

const objectNote = (m: Messier, seenOn: string[]) => `---
tags: [messier]
kind: ${KINDS[m.kind].toLowerCase()}
constellation: ${m.constellation}
magnitude: ${m.magnitude}
seen: ${seenOn.length > 0}
---
# ${m.id}${m.name ? `, the ${m.name}` : ''}

${/^[AEIOU]/.test(KINDS[m.kind]) ? 'An' : 'A'} ${KINDS[m.kind].toLowerCase()} of magnitude ${m.magnitude} in [[${m.constellation}]].

${seenOn.length ? `Seen on ${seenOn.map(d => `[[${d}]]`).join(', ')}.` : 'Not seen yet.'}
`

const nightNote = (n: Night) => `---
tags: [night]
date: ${n.day}
hours: ${n.hours}
seeing: ${n.seeing}
site: ${n.site}
---
# ${n.day}

${n.site}, seeing ${n.seeing} of 5, ${n.hours} hours out.

${n.seen.map((m, i) => `- [[${m.id}]]: ${LOOKS[m.kind]![(i + n.seeing) % LOOKS[m.kind]!.length]}`).join('\n')}
`

const OPTICS: Record<string, string> = {
    'Focal ratio': `The focal ratio is the focal length over the aperture:

$$N = \\frac{f}{D}$$

An f/5 mirror gives a wide, bright field. It also asks more of [[Collimation]] and of the [[Parabolic mirror]].
`,
    'Magnification': `Two focal lengths and one division:

$$M = \\frac{f_{\\text{scope}}}{f_{\\text{eyepiece}}}$$

Past twice the aperture in millimetres the view only gets dimmer. See [[Exit pupil]] and [[Seeing]].
`,
    'Exit pupil': `The width of the beam that leaves the eyepiece:

$$d = \\frac{D}{M}$$

Seven millimetres is all a dark-adapted eye takes in. It follows from [[Magnification]] and [[Focal ratio]].
`,
    'Resolving power': `The smallest angle a mirror of diameter $D$ can split:

$$\\theta = 1.22\\,\\frac{\\lambda}{D}$$

For a 200 mm mirror in green light that is about 0.7 arcseconds. On most nights [[Seeing]] sets the limit first.
`,
    'Seeing': `How steady the air is, from 1 (boiling) to 5 (still). It is the one number worth writing down every night, because it explains the rest. Compare [[Resolving power]].

Low in the sky it is always worse, so ==wait for things to climb==%%an hour makes the difference in summer%%.
`,
    'Collimation': `Lining up the two mirrors so the light comes down the middle of the eyepiece. Check it on a star every night out. A fast [[Focal ratio]] forgives less.
`,
}

const PARABOLIC = `---
tags: [optics]
---
# Parabolic mirror

A sphere brings light from its edge to a shorter focus than light from its middle. A parabola brings all of it to one point.

The curve of a mirror with focal length $f$ is

$$z(r) = \\frac{r^2}{4f}$$

and the glass to take off a sphere to get there is only

$$\\Delta z = \\frac{r^4}{64 f^3}$$

For the [[200 mm mirror]], with $f = 1000$ mm, that is **1.6 thousandths of a millimetre** at the edge.

## How to see it

- [x] Read chapter 3 of [[Grinding a Mirror.pdf]]
- [x] Sketch the light path
- [ ] Measure five zones with the [[Knife-edge test]] [due DUE]
`

/** Vault files keyed by vault-relative path, dated around `today` (`YYYY-MM-DD`). */
export function readmeVault(today: string): Record<string, string> {
    const d = (n: number) => shiftDay(today, n)
    const log = nights(today)
    const files: Record<string, string> = {}

    for (const m of MESSIER)
        files[`messier/${m.id}.md`] = objectNote(m, log.filter(n => n.seen.includes(m)).map(n => n.day))
    for (const c of [...new Set(MESSIER.map(m => m.constellation))]) {
        const own = MESSIER.filter(m => m.constellation === c)
        const months = EVENING_SKY.flatMap((up, i) => (up.includes(c) ? [new Date(Date.UTC(2000, i, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })] : []))
        files[`constellations/${c}.md`] = `---
tags: [constellation]
---
# ${c}

${own.length === 1 ? 'One object' : `${own.length} objects`} from the catalogue: ${own.map(m => `[[${m.id}]]`).join(', ')}.
${months.length ? `\nHigh in the evening in ${new Intl.ListFormat('en').format(months)}.\n` : ''}`
    }
    for (const n of log) files[`nights/${n.day}.md`] = nightNote(n)
    for (const [name, body] of Object.entries(OPTICS)) files[`optics/${name}.md`] = `---\ntags: [optics]\n---\n# ${name}\n\n${body}`
    files['optics/Parabolic mirror.md'] = PARABOLIC.replace('DUE', d(2))
    files['optics/Knife-edge test.md'] = `---
tags: [optics]
---
# Knife-edge test

A lamp, a blade and the mirror. Slide the blade across the returning light and the surface shows up as if lit from the side, with errors far smaller than a wavelength in plain sight.

| zone | radius (mm) | blade reading (mm) |
|---|---|---|
| 1 | 32 | 0.00 |
| 2 | 55 | 0.48 |
| 3 | 71 | 1.05 |
| 4 | 84 | 1.57 |
| 5 | 95 | 2.10 |

What the numbers should be comes from the [[Parabolic mirror]].
`
    files['mirror/200 mm mirror.md'] = `---
tags: [mirror]
---
# 200 mm mirror

A 200 mm f/5 mirror, ground by hand. The steps are on [[Mirror build]], the book is [[Grinding a Mirror.pdf]] and the optics are in [[Parabolic mirror]] and [[Knife-edge test]].

- [ ] Order cerium oxide for polishing [due ${d(1)}] [high]
- [ ] Pour the pitch lap [due ${d(4)}]
- [x] Reach the full curve with 80 grit
`

    files['Nights.base.jsonl'] = jsonl({ type: 'base', source: 'notes where file.hasTag("night")', view: 'heatmap', x: 'date', y: 'hours', aggregate: 'sum' })
    files['Nights table.base.jsonl'] = jsonl({
        type: 'base', source: 'notes where file.hasTag("night")', view: 'table', order: ['file.name', 'site', 'hours', 'seeing'],
        sort: [{ property: 'date', direction: 'DESC' }], summaries: { 'note.hours': 'Sum', 'note.seeing': 'Average' },
    })
    const kindRows = [
        ['galaxies', ['sg', 'eg', 'lg', 'ig']], ['globular clusters', ['gc']], ['open clusters', ['oc']], ['nebulae', ['pn', 'dn', 'sr']],
    ].map(([kind, codes]) => {
        const own = MESSIER.filter(m => codes!.includes(m.kind))
        return { kind, seen: own.filter(m => log.some(n => n.seen.includes(m))).length, total: own.length }
    })
    files['Progress.base.jsonl'] = jsonl({ type: 'base', view: 'bar', x: 'kind', y: 'seen', max: 'total' }, kindRows)
    files['Catalogue.base.jsonl'] = jsonl({
        type: 'base', source: 'notes where file.hasTag("messier")', view: 'table',
        order: ['file.name', 'constellation', 'magnitude', 'seen'], groupBy: { property: 'kind' }, sort: [{ property: 'magnitude', direction: 'ASC' }],
    })

    files['Mirror build.base.jsonl'] = jsonl(
        { type: 'base', view: 'kanban', groupBy: { property: 'stage' }, columns: ['to do', 'doing', 'waiting', 'done'], order: ['title', 'note'], hideLabels: true },
        [
            { id: 'k1', title: 'Pour the pitch lap', stage: 'to do', note: 'warm the tool first', hours: 2 },
            { id: 'k2', title: 'Polish to a clear surface', stage: 'to do', note: 'cerium oxide, short strokes', hours: 12 },
            { id: 'k3', title: 'Turn the sphere into a parabola', stage: 'to do', note: 'a few minutes at a time', hours: 6 },
            { id: 'k4', title: 'Build the tube', stage: 'to do', note: 'birch plywood', hours: 8 },
            { id: 'k5', title: 'Fine grind with 500 grit', stage: 'doing', note: 'no pits over 0.1 mm', hours: 5 },
            { id: 'k6', title: 'Make a knife-edge tester', stage: 'doing', note: 'lamp, slit, dial gauge', hours: 3 },
            { id: 'k7', title: 'Aluminium coating', stage: 'waiting', note: 'three week queue', hours: 1 },
            { id: 'k8', title: 'Rough grind with 80 grit', stage: 'done', note: 'curve is 2.5 mm deep', hours: 9 },
            { id: 'k9', title: 'Cut the tool', stage: 'done', note: 'plaster and tile', hours: 2 },
            { id: 'k10', title: 'Buy the glass blank', stage: 'done', note: '200 mm, 25 mm thick', hours: 1 },
        ],
    )

    const events: [number, string, string, string, string][] = [
        [-6, 'Club night', '19:30', '21:30', 'Club'], [1, 'Club night', '19:30', '21:30', 'Club'], [8, 'Club night', '19:30', '21:30', 'Club'], [15, 'Club night', '19:30', '21:30', 'Club'],
        [-13, 'Club night', '19:30', '21:30', 'Club'], [-20, 'Club night', '19:30', '21:30', 'Club'], [22, 'Club night', '19:30', '21:30', 'Club'],
        [0, 'Grind, 500 grit', '10:00', '12:30', 'Workshop'], [2, 'Knife-edge test', '14:00', '16:00', 'Workshop'], [3, 'Pour the pitch lap', '10:00', '12:00', 'Workshop'],
        [-1, 'Grind, 320 grit', '11:00', '13:00', 'Workshop'], [-3, 'Grind, 220 grit', '15:00', '17:00', 'Workshop'], [6, 'Polish, first spell', '13:00', '16:00', 'Workshop'],
        [9, 'Polish, second spell', '10:00', '13:00', 'Workshop'], [-9, 'Grind, 120 grit', '10:00', '12:00', 'Workshop'], [13, 'Test five zones', '15:00', '17:00', 'Workshop'],
        [0, 'Orion, Fallow Hill', '20:00', '23:00', 'Observing'], [2, 'Winter clusters', '19:00', '22:00', 'Observing'], [4, 'Deep sky, Reservoir Road', '20:30', '23:30', 'Observing'],
        [-2, 'Moon and planets', '18:00', '19:30', 'Observing'], [-5, 'Auriga clusters', '20:00', '22:30', 'Observing'], [5, 'Double stars', '18:30', '20:30', 'Observing'],
        [10, 'Galaxies in Leo', '21:00', '23:30', 'Observing'], [-11, 'Pleiades', '19:00', '21:00', 'Observing'], [17, 'New moon weekend', '19:00', '23:30', 'Observing'],
        [1, 'Return library books', '09:00', '09:30', 'Errands'], [4, 'Collect cerium oxide', '11:00', '11:30', 'Errands'], [-4, 'Eyepiece cases', '12:00', '12:30', 'Errands'],
        [3, 'Talk: reading star charts', '18:00', '19:30', 'Club'], [-7, 'Order grit', '09:00', '09:30', 'Errands'],
    ]
    files['Calendar.base.jsonl'] = jsonl(
        {
            type: 'base', view: 'calendar',
            categories: [{ name: 'Observing', color: 'blue' }, { name: 'Workshop', color: 'gold' }, { name: 'Club', color: 'violet' }, { name: 'Errands', color: 'green' }],
        },
        events.map(([n, title, startTime, endTime, category], i) => ({ id: `e${i}`, title, date: d(n), startTime, endTime, category })),
    )

    files['Star cards.md'] = `---
type: base
view: flashcards
frontField: front
backField: back
---
${[
    ['Which constellation holds M42?', '**Orion**, just below the belt'],
    ['What does the focal ratio $f/D$ tell you?', 'How bright and wide the view is. $f/5$ is fast, $f/10$ is slow'],
    ['How do you tell a planetary nebula from a star?', 'It stays a small disc at high power'],
    ['What limits resolving power on most nights?', 'The air, not the mirror. See Seeing'],
    ['Smallest angle a mirror of width $D$ can split?', '$$\\theta = 1.22\\,\\frac{\\lambda}{D}$$'],
    ['Which two galaxies sit beside M31?', 'M32 and M110'],
].map(([front, back]) => `- front: ${JSON.stringify(front)}\n  back: ${JSON.stringify(back)}`).join('\n')}
`

    const books: [string, string, string, number][] = [
        ['Grinding a Mirror', 'E. Harrow', 'reading', 5], ['A Year of Small Telescopes', 'Ines Valdo', 'finished', 4], ['Star Hopping by Season', 'T. Okonjo', 'reading', 5],
        ['The Quiet Sky', 'Marit Lund', 'finished', 3], ['Light and Its Errors', 'P. Desrosiers', 'to read', 0], ['Charts for the Naked Eye', 'Wen Aldous', 'finished', 5],
        ['Notes from a Cold Dome', 'R. Tamsin', 'to read', 0], ['The Pitch Lap', 'E. Harrow', 'to read', 0],
    ]
    for (const [title, author, status, rating] of books)
        files[`library/${title}.md`] = `---\ntags: [book]\nauthor: ${author}\nstatus: ${status}\n${rating ? `rating: ${rating}\n` : ''}---\n# ${title}\n\n${status === 'finished' ? 'Notes to keep, and what to try next in [[200 mm mirror]].' : 'On the shelf for this winter.'}\n`
    files['Library.base.jsonl'] = jsonl({
        type: 'base', source: 'notes where file.hasTag("book")', view: 'cards', cardContent: 'properties',
        order: ['file.name', 'author', 'status', 'rating'], groupBy: { property: 'status' }, columns: ['reading', 'to read', 'finished'],
    })

    files['To do.base.jsonl'] = jsonl({ type: 'base', source: 'tasks', view: 'list', filters: '!note.resolved', sort: [{ property: 'note.due', direction: 'ASC' }] })

    // the five zones of the knife-edge test, with the last column left to fill in
    const zones = [['zone', 'radius', 'reading', 'ideal', 'error'], ...[[32, 0], [55, 0.48], [71, 1.05], [84, 1.57], [95, 2.1]].map(([r, b], i) => [i + 1, r!, b!, Math.round((r! ** 2 - 1024) / 40) / 100])]
    files['Zones.sheet'] = JSON.stringify({
        id: 'zones', name: 'Zones', sheetOrder: ['s1'],
        sheets: { s1: { id: 's1', name: 'Zones', cellData: Object.fromEntries(zones.map((row, r) => [r, Object.fromEntries(row.map((v, c) => [c, { v }]))])) } },
    }, null, 2)

    files['Home.md'] = `---
page-width: full
---
# The night sky

\`\`\`query
of: [[Nights]]
title: hours outside, night by night
toolbar: false
\`\`\`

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
of: [[Progress]]
title: Messier's list
frame: true
toolbar: false
\`\`\`

\`\`\`query
tasks:
where: !note.resolved
sort: note.due
title: to do
toolbar: false
\`\`\`

<!-- /columns -->
`
    files['.settings'] = `appearance:
  theme: ink
  textSize: 110
layout:
  statusBar: false
vault:
  backupOnSave: false
transcription:
  auto: false
editor:
  spellcheck: false
properties:
  date: date
  kind: string
  constellation: string
  magnitude: number
  seen: boolean
  hours: number
  seeing: number
  site: string
  author: string
  status: string
  rating: number
`
    return files
}
