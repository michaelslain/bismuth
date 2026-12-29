// A made-up vault big enough to judge the knowledge graph on (dev-only, Storybook): a few areas of a
// life, each with index notes, topics and the notes under them, linked the way people link. Seeded, so
// every run draws the same graph. Laid out and clustered with the app's own code, like _graphFixtures.
import type { GraphData, GraphEdge, GraphNode } from '../../../core/src/graph'
import { computeLayout } from '../../../core/src/layout'
import { detailTargets, detectCommunityHierarchy } from '../../../core/src/community'
import { clusterNameNode } from '../../../core/src/clusterNames'

type Area = { folder: string; index: string; tag: string; topics: { name: string; notes: string[] }[] }

const t = (name: string, notes: string): { name: string; notes: string[] } => ({
    name,
    notes: notes.split(', '),
})

const AREAS: Area[] = [
    {
        folder: 'courses',
        index: 'Courses',
        tag: 'course',
        topics: [
            t('Linear Algebra', 'Vector spaces, Determinants, Eigenvalues, Orthogonality, Least squares, Singular values, Problem set 4, Midterm review'),
            t('Organic Chemistry', 'Alkanes, Chirality, Substitution, Elimination, Carbonyls, Aromatic rings, Lab 3 distillation, Reaction map'),
            t('Roman History', 'The Gracchi, Punic Wars, Cicero, Augustus, Pax Romana, Diocletian, Fall of the West, Essay on grain supply'),
            t('Statistics', 'Bayes rule, Confidence intervals, Regression, Sampling, P values, Bootstrapping, Central limit theorem'),
        ],
    },
    {
        folder: 'books',
        index: 'Reading List',
        tag: 'book',
        topics: [
            t('Middlemarch', 'Dorothea, Casaubon, Lydgate, Provincial life, Quotes from Middlemarch, On marriage plots'),
            t('The Dispossessed', 'Anarres, Shevek, Walls, Simultaneity, Property and language, Quotes from Le Guin'),
            t('Seeing Like a State', 'Legibility, Metis, High modernism, Scientific forestry, Brasilia, Planned cities'),
            t('Moby Dick', 'Ahab, Ishmael, Cetology, The whiteness of the whale, Nantucket, Quotes from Melville'),
        ],
    },
    {
        folder: 'kitchen',
        index: 'Recipes',
        tag: 'recipe',
        topics: [
            t('Bread', 'Sourdough starter, Focaccia, Rye loaf, Hydration table, Shaping, Oven notes, Bagels'),
            t('Ferments', 'Kimchi, Sauerkraut, Miso, Kombucha, Salt ratios, Hot sauce'),
            t('Weeknight dinners', 'Dal, Sheet pan salmon, Mushroom risotto, Lentil soup, Shakshuka, Fried rice, Pasta e ceci'),
        ],
    },
    {
        folder: 'projects',
        index: 'Projects',
        tag: 'project',
        topics: [
            t('Garden shed', 'Shed budget, Foundation, Timber order, Roof pitch, Permit, Paint colours, Tool wall'),
            t('Synth build', 'Oscillator board, Filter design, Power supply, Panel layout, Parts list, Calibration, Noise floor'),
            t('Family archive', 'Scanned letters, Photo index, Oral history, Grandfather, Migration timeline, Naming files'),
            t('Personal website', 'Domain, Typography, Static generator, Writing page, Colour tokens, Deploy notes'),
        ],
    },
    {
        folder: 'work',
        index: 'Work',
        tag: 'work',
        topics: [
            t('Quarterly planning', 'Roadmap draft, Headcount, Risks, Goals for spring, Retro notes, Budget review'),
            t('Search rewrite', 'Ranking, Index format, Latency numbers, Rollout plan, Query log, Open bugs, Design review'),
            t('Hiring', 'Interview loop, Question bank, Scorecards, Onboarding, Referral list'),
        ],
    },
    {
        folder: 'health',
        index: 'Health',
        tag: 'health',
        topics: [
            t('Running', 'Half marathon plan, Long runs, Shoes, Knee pain, Tempo sessions, Race day'),
            t('Sleep', 'Sleep log, Caffeine, Light in the morning, Naps, Insomnia notes'),
            t('Climbing', 'Finger strength, Route list, Belay check, Outdoor trips, Footwork'),
        ],
    },
    {
        folder: 'travel',
        index: 'Travel',
        tag: 'travel',
        topics: [
            t('Lisbon', 'Alfama, Tram 28, Pastries, Where to stay, Sintra day trip, Portuguese phrases'),
            t('Japan', 'Kyoto temples, Rail pass, Onsen, Tokyo food, Packing list, Naoshima'),
            t('Night trains', 'Vienna to Rome, Couchettes, Timetables, Station notes'),
        ],
    },
    {
        folder: 'ideas',
        index: 'Ideas',
        tag: 'idea',
        topics: [
            t('Attention', 'Boredom, Deep work, Notifications, Reading slowly, Walking, On screens'),
            t('Craft', 'Repair, Tacit knowledge, Workshop, Apprenticeship, Tools shape the hand'),
            t('Cities', 'Street trees, Benches, Fifteen minute city, Public squares, Zoning, Noise'),
        ],
    },
]

/** Mulberry32: a small seeded generator, so the graph is the same on every load. */
function seeded(seed: number): () => number {
    let a = seed
    return () => {
        a = (a + 0x6d2b79f5) | 0
        let x = Math.imul(a ^ (a >>> 15), 1 | a)
        x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296
    }
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** Notes and links before any layout. `days` journal notes each link a few things from the areas;
 *  `drafts` copies of each topic's notes (`Kimchi 2`) make the vault larger without new words. */
export function vaultGraphInput(days = 120, drafts = 1): GraphData {
    const rand = seeded(7)
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!
    const nodes: GraphNode[] = []
    const edges: GraphEdge[] = []
    const link = (from: string, to: string) => {
        if (from !== to) edges.push({ from, to, kind: 'link' })
    }
    const note = (folder: string, label: string): string => {
        const id = `${folder}/${label}`
        nodes.push({ id, label, kind: 'note', folder: folder.split('/')[0]! })
        return id
    }
    const topicIds: string[] = []
    const leafIds: string[] = []
    for (const area of AREAS) {
        const index = note(area.folder, area.index)
        nodes.push({ id: `tag:${area.tag}`, label: `#${area.tag}`, kind: 'tag' })
        for (const topic of area.topics) {
            const hub = note(`${area.folder}/${topic.name}`, topic.name)
            topicIds.push(hub)
            link(index, hub)
            edges.push({ from: hub, to: `tag:${area.tag}`, kind: 'tag' })
            const own: string[] = []
            for (let d = 0; d < drafts; d++)
                for (const name of topic.notes) {
                    const id = note(`${area.folder}/${topic.name}`, d ? `${name} ${d + 1}` : name)
                    link(id, hub)
                    if (own.length && rand() < 0.55) link(id, pick(own))
                    if (rand() < 0.2) edges.push({ from: id, to: `tag:${area.tag}`, kind: 'tag' })
                    own.push(id)
                    leafIds.push(id)
                }
        }
    }
    // Links across areas: few, as in a real vault, and what makes the picture worth reading.
    for (let i = 0; i < leafIds.length * 0.12; i++) link(pick(leafIds), pick(topicIds))
    const journal = note('journal', 'Journal')
    for (let d = 0; d < days; d++) {
        const id = note('journal', `${1 + (d % 28)} ${MONTHS[Math.floor(d / 28) % 12]}${d >= 336 ? ` ${Math.floor(d / 336) + 1}` : ''}`)
        if (d % 7 === 0) link(journal, id)
        const n = rand() < 0.35 ? 0 : 1 + Math.floor(rand() * 2)
        for (let k = 0; k < n; k++) link(id, rand() < 0.5 ? pick(topicIds) : pick(leafIds))
    }
    return { nodes, edges }
}

/** The made-up vault, clustered and laid out as core does it. */
export function sampleVaultGraph(days = 120, drafts = 1): GraphData {
    const { nodes, edges } = vaultGraphInput(days, drafts)
    const groups = detectCommunityHierarchy(nodes.map(clusterNameNode), edges, {
        targets: detailTargets(new Set(edges.flatMap(e => [e.from, e.to])).size),
    })
    for (const n of nodes) {
        const a = groups.get(n.id)
        if (!a) continue
        n.community = a.community
        n.communityLabel = a.label
        n.communityPath = a.path
        n.communityPathLabels = a.labels
    }
    const input = {
        nodes: nodes.map(n => ({ id: n.id, community: n.community, communityPath: n.communityPath })),
        edges: edges.map(e => ({ from: e.from, to: e.to })),
    }
    const pos3d = computeLayout(input, { dimensions: 3 })
    const pos2d = computeLayout(input, { dimensions: 2, initialPositions: pos3d })
    for (const n of nodes) {
        n.position = pos3d[n.id]
        const p = pos2d[n.id]
        if (p) n.position2d = [p[0], p[1]]
    }
    return { nodes, edges }
}
