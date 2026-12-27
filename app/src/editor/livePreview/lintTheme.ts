// app/src/editor/livePreview/lintTheme.ts
import type { ThemeSpec } from './themeSpec'
import { squiggleBackground } from '../squiggle'

export const lintTheme: ThemeSpec = {
    '.cm-diagnostic-error': { 'border-left': '3px solid var(--danger)' },
    '.cm-diagnostic-warning': { 'border-left': '3px solid var(--warning)' },
    // Squiggles are colored by CATEGORY (via each diagnostic's markClass), not by
    // severity — so the severity-based cm-lintRange backgrounds are neutralized and
    // the smooth pastel sine wave is drawn per mark: red=spelling, blue=grammar,
    // purple=properties/settings (3rd-brain).
    '.cm-lintRange-error': { background: 'none' },
    '.cm-lintRange-warning': { background: 'none' },
    '.cm-lintRange-info': { background: 'none' },
    '.spell-mark': { background: squiggleBackground('spelling') },
    '.grammar-mark': { background: squiggleBackground('grammar') },
    '.property-mark': { background: squiggleBackground('property') },
}
