// bench/readme/messier.ts — Messier's catalogue, the facts the picture vault is built on.
//
// One line per object: number, kind, constellation, visual magnitude, and its common name when it has one.

export const KINDS = {
    oc: 'Open cluster',
    gc: 'Globular cluster',
    sg: 'Spiral galaxy',
    eg: 'Elliptical galaxy',
    lg: 'Lenticular galaxy',
    ig: 'Irregular galaxy',
    pn: 'Planetary nebula',
    dn: 'Diffuse nebula',
    sr: 'Supernova remnant',
    st: 'Star group',
} as const

export type Kind = keyof typeof KINDS
export type Messier = { id: string; kind: Kind; constellation: string; magnitude: number; name?: string }

const TABLE = `
1 sr Taurus 8.4 Crab Nebula
2 gc Aquarius 6.3
3 gc Canes_Venatici 6.2
4 gc Scorpius 5.9
5 gc Serpens 5.6
6 oc Scorpius 4.2 Butterfly Cluster
7 oc Scorpius 3.3 Ptolemy Cluster
8 dn Sagittarius 6.0 Lagoon Nebula
9 gc Ophiuchus 7.7
10 gc Ophiuchus 6.6
11 oc Scutum 6.3 Wild Duck Cluster
12 gc Ophiuchus 6.7
13 gc Hercules 5.8 Hercules Cluster
14 gc Ophiuchus 7.6
15 gc Pegasus 6.2
16 oc Serpens 6.4 Eagle Nebula
17 dn Sagittarius 6.0 Omega Nebula
18 oc Sagittarius 7.5
19 gc Ophiuchus 6.8
20 dn Sagittarius 6.3 Trifid Nebula
21 oc Sagittarius 6.5
22 gc Sagittarius 5.1
23 oc Sagittarius 6.9
24 st Sagittarius 4.6 Sagittarius Star Cloud
25 oc Sagittarius 4.6
26 oc Scutum 8.0
27 pn Vulpecula 7.4 Dumbbell Nebula
28 gc Sagittarius 6.8
29 oc Cygnus 7.1
30 gc Capricornus 7.2
31 sg Andromeda 3.4 Andromeda Galaxy
32 eg Andromeda 8.1
33 sg Triangulum 5.7 Triangulum Galaxy
34 oc Perseus 5.5
35 oc Gemini 5.3
36 oc Auriga 6.3
37 oc Auriga 6.2
38 oc Auriga 7.4
39 oc Cygnus 4.6
40 st Ursa_Major 8.4
41 oc Canis_Major 4.6
42 dn Orion 4.0 Orion Nebula
43 dn Orion 9.0
44 oc Cancer 3.7 Beehive Cluster
45 oc Taurus 1.6 Pleiades
46 oc Puppis 6.0
47 oc Puppis 5.2
48 oc Hydra 5.5
49 eg Virgo 8.4
50 oc Monoceros 6.3
51 sg Canes_Venatici 8.4 Whirlpool Galaxy
52 oc Cassiopeia 7.3
53 gc Coma_Berenices 7.6
54 gc Sagittarius 7.6
55 gc Sagittarius 6.3
56 gc Lyra 8.3
57 pn Lyra 8.8 Ring Nebula
58 sg Virgo 9.7
59 eg Virgo 9.6
60 eg Virgo 8.8
61 sg Virgo 9.7
62 gc Ophiuchus 6.5
63 sg Canes_Venatici 8.6 Sunflower Galaxy
64 sg Coma_Berenices 8.5 Black Eye Galaxy
65 sg Leo 9.3
66 sg Leo 8.9
67 oc Cancer 6.1
68 gc Hydra 7.8
69 gc Sagittarius 7.6
70 gc Sagittarius 7.9
71 gc Sagitta 8.2
72 gc Aquarius 9.3
73 st Aquarius 9.0
74 sg Pisces 9.4
75 gc Sagittarius 8.5
76 pn Perseus 10.1 Little Dumbbell Nebula
77 sg Cetus 8.9
78 dn Orion 8.3
79 gc Lepus 7.7
80 gc Scorpius 7.3
81 sg Ursa_Major 6.9 Bode's Galaxy
82 ig Ursa_Major 8.4 Cigar Galaxy
83 sg Hydra 7.6 Southern Pinwheel
84 lg Virgo 9.1
85 lg Coma_Berenices 9.1
86 lg Virgo 8.9
87 eg Virgo 8.6 Virgo A
88 sg Coma_Berenices 9.6
89 eg Virgo 9.8
90 sg Virgo 9.5
91 sg Coma_Berenices 10.2
92 gc Hercules 6.4
93 oc Puppis 6.0
94 sg Canes_Venatici 8.2
95 sg Leo 9.7
96 sg Leo 9.2
97 pn Ursa_Major 9.9 Owl Nebula
98 sg Coma_Berenices 10.1
99 sg Coma_Berenices 9.9
100 sg Coma_Berenices 9.3
101 sg Ursa_Major 7.9 Pinwheel Galaxy
102 lg Draco 9.9 Spindle Galaxy
103 oc Cassiopeia 7.4
104 sg Virgo 8.0 Sombrero Galaxy
105 eg Leo 9.3
106 sg Canes_Venatici 8.4
107 gc Ophiuchus 7.9
108 sg Ursa_Major 10.0
109 sg Ursa_Major 9.8
110 eg Andromeda 8.5`

export const MESSIER: Messier[] = TABLE.trim()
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

/** What stands high on an evening of each month from mid-northern latitudes, January first. */
export const EVENING_SKY: string[][] = [
    ['Orion', 'Taurus', 'Auriga', 'Gemini', 'Lepus'],
    ['Canis Major', 'Puppis', 'Monoceros', 'Gemini', 'Orion'],
    ['Cancer', 'Leo', 'Hydra', 'Ursa Major'],
    ['Leo', 'Coma Berenices', 'Ursa Major', 'Canes Venatici'],
    ['Virgo', 'Canes Venatici', 'Coma Berenices', 'Draco'],
    ['Hercules', 'Serpens', 'Scorpius', 'Ophiuchus'],
    ['Sagittarius', 'Scorpius', 'Ophiuchus', 'Scutum', 'Lyra'],
    ['Sagittarius', 'Lyra', 'Cygnus', 'Vulpecula', 'Sagitta'],
    ['Cygnus', 'Pegasus', 'Aquarius', 'Capricornus'],
    ['Andromeda', 'Pegasus', 'Triangulum', 'Cassiopeia'],
    ['Andromeda', 'Cassiopeia', 'Perseus', 'Pisces', 'Cetus'],
    ['Taurus', 'Perseus', 'Auriga', 'Orion'],
]
