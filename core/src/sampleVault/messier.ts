// core/src/sampleVault/messier.ts
// The facts the sample vault's object notes are built on: a slice of Messier's catalogue, bright and easy to find.

export const KINDS = {
    oc: 'open cluster',
    gc: 'globular cluster',
    sg: 'spiral galaxy',
    eg: 'elliptical galaxy',
    ig: 'irregular galaxy',
    pn: 'planetary nebula',
    dn: 'diffuse nebula',
    sr: 'supernova remnant',
} as const

export type Kind = keyof typeof KINDS
export type SkyObject = { id: string; kind: Kind; constellation: string; magnitude: number; name?: string }

/** Number, kind, constellation, visual magnitude, and the common name when it has one. */
const TABLE = `
1 sr Taurus 8.4 Crab Nebula
3 gc Canes_Venatici 6.2
8 dn Sagittarius 6.0 Lagoon Nebula
13 gc Hercules 5.8 Hercules Cluster
20 dn Sagittarius 6.3 Trifid Nebula
22 gc Sagittarius 5.1
27 pn Vulpecula 7.4 Dumbbell Nebula
31 sg Andromeda 3.4 Andromeda Galaxy
32 eg Andromeda 8.1
33 sg Triangulum 5.7 Triangulum Galaxy
35 oc Gemini 5.3
36 oc Auriga 6.3
37 oc Auriga 6.2
38 oc Auriga 7.4
42 dn Orion 4.0 Orion Nebula
43 dn Orion 9.0
44 oc Cancer 3.7 Beehive Cluster
45 oc Taurus 1.6 Pleiades
51 sg Canes_Venatici 8.4 Whirlpool Galaxy
57 pn Lyra 8.8 Ring Nebula
78 dn Orion 8.3
81 sg Ursa_Major 6.9 Bode's Galaxy
82 ig Ursa_Major 8.4 Cigar Galaxy
92 gc Hercules 6.4
101 sg Ursa_Major 7.9 Pinwheel Galaxy
110 eg Andromeda 8.5`

export const OBJECTS: SkyObject[] = TABLE.trim()
    .split('\n')
    .map(line => {
        const [n, kind, constellation, magnitude, ...name] = line.split(' ')
        return {
            id: `M${n}`,
            kind: kind as Kind,
            constellation: constellation!.replace('_', ' '),
            magnitude: Number(magnitude),
            ...(name.length ? { name: name.join(' ') } : {}),
        }
    })

/** Which of the constellations above are best placed on an evening of each month from mid-northern latitudes, January first. */
export const EVENING_SKY: string[][] = [
    ['Orion', 'Taurus', 'Auriga', 'Gemini'],
    ['Orion', 'Gemini', 'Auriga', 'Cancer'],
    ['Cancer', 'Gemini', 'Ursa Major'],
    ['Ursa Major', 'Cancer', 'Canes Venatici'],
    ['Canes Venatici', 'Ursa Major'],
    ['Hercules', 'Canes Venatici'],
    ['Sagittarius', 'Hercules', 'Lyra'],
    ['Sagittarius', 'Lyra', 'Vulpecula', 'Hercules'],
    ['Lyra', 'Vulpecula', 'Hercules'],
    ['Andromeda', 'Triangulum', 'Vulpecula'],
    ['Andromeda', 'Triangulum', 'Taurus'],
    ['Taurus', 'Orion', 'Auriga', 'Andromeda'],
]

/** Meteor showers that peak on about the same night every year, as month-day. */
export const SHOWERS: [name: string, peak: string][] = [
    ['Quadrantids', '01-03'],
    ['Lyrids', '04-22'],
    ['Eta Aquariids', '05-06'],
    ['Perseids', '08-12'],
    ['Orionids', '10-21'],
    ['Leonids', '11-17'],
    ['Geminids', '12-14'],
]
