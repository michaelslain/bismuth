// core/src/theme/fontMetrics.ts
// How tall each face's letters are, in em, from the top of an ascender to the foot of a descender,
// measured in Chrome over `Hbdfhklgjpqy`. A row shorter than this at its text size cuts letters. Pure data.

const INK_HEIGHT: Readonly<Record<string, number>> = {
    'Chivo Mono': 0.95,
    'Anonymous Pro': 0.96,
    'IBM Plex Mono': 0.99,
    'Azeret Mono': 0.93,
    'Monaspace Xenon': 0.99,
    'Monaspace Neon': 1.01,
    'Monaspace Argon': 1.03,
    'Monaspace Krypton': 0.99,
    'Monaspace Radon': 0.99,
    Libron: 1.06,
    'Brygada 1918': 1.15,
    Besley: 1.07,
    'Shantell Sans': 1.02,
    'IBM Plex Serif': 0.97,
    Lora: 1.03,
    'Share Tech Mono': 0.87,
}

/** The tallest measured, for a family with no entry. */
export const inkHeight = (family: string): number => INK_HEIGHT[family] ?? 1.2
