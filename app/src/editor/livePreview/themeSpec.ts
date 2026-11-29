// app/src/editor/livePreview/themeSpec.ts
import type { EditorView } from '@codemirror/view'

/** One slice of the live-preview EditorView.theme() spec. */
export type ThemeSpec = Parameters<typeof EditorView.theme>[0]
