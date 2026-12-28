// core/src/theme/looks.ts
// What a theme gives besides its colours: its fonts by role, how its typed lines are drawn and the paper
// under the page. `sizes` is for a theme drawn on another cell than ink's, and holds what follows from it. A custom theme takes the look of the theme it extends.
import type { ThemeName } from './tokens'

export type ThemeLook = {
    /** Family names from fontFamilies.ts. The UI font also sets code. */
    uiFont: string
    proseFont: string
    /** Titles and headings; the prose font when absent. */
    headingFont?: string
    /** Equations; KaTeX's own when absent. */
    mathFont?: string
    lines: 'dashed' | 'joined'
    paper: 'none' | 'grid' | 'grain'
    /** `:root` custom properties by name, without the dashes. */
    sizes?: Readonly<Record<string, string>>
}

/** 0.62em a letter in every mono face, so this size puts a letter on exactly 8px. */
const CELL_FS = '12.9033px'

/** The sizes of a theme whose letters are 8px wide and whose rows are `row` px tall: every width is whole
 *  letters, every height whole rows, and chrome has one size of letter. */
const onCells = (row: number): Record<string, string> => ({
    'fs-nano': CELL_FS,
    'fs-micro': CELL_FS,
    'fs-ui': CELL_FS,
    'fs-ui-prose': CELL_FS,
    'fs-body': CELL_FS,
    'fs-body-lg': CELL_FS,
    'fs-lead': CELL_FS,
    'cell-w': '8px',
    'row-h': `${row}px`,
    'h-row': `${row}px`,
    'h-band': '32px',
    'h-table-row': '32px',
    'code-row': 'var(--row-h)',
    'pair-gap': '8px',
    'h-status': '24px',
    'list-lead': '16px',
    'card-gap': '0px',
    'card-lead': '2px',
    'lh-ui': String(Math.ceil((row / 12.9033) * 1e4) / 1e4),
    'lh-tight': String(Math.ceil((row / 12.9033) * 1e4) / 1e4),
    'sp-1': '0px',
    'sp-2': '0px',
    'sp-3': '8px',
    'sp-5': '8px',
    'view-gutter': '16px',
    'popover-row-pad-x': '8px',
    'popover-row-gap': '8px',
    'popover-gap': '8px',
    'note-column': '656px',
    // a dash fills every cell
    'ascii-dash-pitch': '1',
    // a section keeps its marks in view, faint
    'h2-mark': "'## '",
    'h3-mark': "'### '",
})

/** The headings of a theme that sizes its own: the title `h1` on a 32px line, a section at 20px on 24px,
 *  and ### and below at the text's size, all bold. */
const headings = (h1: string, w1: string, w2: string): Record<string, string> => ({
    'fs-h1': h1,
    'fs-h2': '20px',
    'lh-h1': '32px',
    'lh-h2': '24px',
    'fw-h1': w1,
    'fw-h2': w2,
    'fw-h3': '700',
    'fw-h4': '700',
    'fw-h5': '700',
    'fw-h6': '700',
})

export const THEME_LOOKS: Record<ThemeName, ThemeLook> = {
    ink: { uiFont: 'Chivo Mono', proseFont: 'Libron', lines: 'dashed', paper: 'none' },
    paper: { uiFont: 'Anonymous Pro', proseFont: 'Brygada 1918', lines: 'dashed', paper: 'none' },
    cathode: { uiFont: 'IBM Plex Mono', proseFont: 'IBM Plex Mono', lines: 'dashed', paper: 'none' },
    riso: { uiFont: 'Azeret Mono', proseFont: 'Besley', lines: 'dashed', paper: 'none' },
    blueprint: {
        uiFont: 'Monaspace Krypton',
        proseFont: 'Monaspace Krypton',
        headingFont: 'Share Tech Mono',
        mathFont: 'Monaspace Krypton',
        lines: 'joined',
        paper: 'grid',
        // note lines are 24px, a row and a half
        sizes: {
            ...onCells(16),
            'editor-font-size': CELL_FS,
            'prose-line-height': '1.5',
            'prose-scale': '1',
            'code-scale': '1',
            // the title two cells to a letter, a section between it and the text; the face has one weight
            ...headings('29.6px', '400', '400'),
            // big signs are Krypton's thinnest weight drawn larger, so their strokes match the letters'
            'math-sum-font': 'Krypton Sum',
            'math-bracket-1-font': 'Krypton Bracket 1',
            'math-bracket-2-font': 'Krypton Bracket 2',
            'math-size': '1em',
            'math-display-size': '1.2em',
            'math-sum-shift': '0.15em',
            'math-bracket-1-shift': '0.11em',
            'math-bracket-2-shift': '0.29em',
            'math-bracket-1-margin': '-0.1em',
            'math-bracket-2-margin': '-0.22em',
        },
    },
    chalkboard: {
        uiFont: 'Monaspace Radon',
        proseFont: 'Shantell Sans',
        mathFont: 'Shantell Sans',
        lines: 'joined',
        paper: 'grain',
        // a hand has long tails, so its rows are taller and its letters larger; code stays the size of the interface
        sizes: {
            ...onCells(20),
            'editor-font-size': '14px',
            'fs-ui-prose': '14px',
            'prose-line-height': '1.2',
            'prose-scale': '1',
            'code-scale': '0.9217',
            'code-bg': 'transparent',
            ...headings('30px', '600', '700'),
            'math-sum-font': 'Playpen Sum',
            'math-bracket-1-font': 'Playpen Big 1',
            'math-bracket-2-font': 'Playpen Big 2',
            'math-size': '0.92em',
            'math-display-size': '1.15em',
            'math-sum-shift': '0.17em',
            'math-bracket-1-shift': '0.1em',
            'math-bracket-2-shift': '0.26em',
            // a hand's letters lean into the words beside an inline equation
            'math-inline-pad': '2px',
        },
    },
}
