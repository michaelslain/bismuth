// app/src/editor/livePreview/patterns.ts
import { MEMORY_REF_RE } from '../../../../core/src/memoryRef'
import { TAG_NAME_SRC } from '../../../../core/src/tags'

// Regex literals evaluated per visible line by buildDecorations() and its helpers
// (pushInline/pushWikilinks/pushMarkdownLinks/pushTags/computeBlockRegions/findCodeBlock).
// Hoisted to module scope so a fresh RegExp isn't allocated for every visible line on
// every keystroke/cursor-move/viewport change. Source + flags are unchanged from their
// former inline literals; every use below is via .match()/.matchAll()/.test()/.exec(),
// none of which leak lastIndex state across calls for these patterns.
export const HEADING_RE = /^(#{1,6})\s+/
export const TASK_LINE_RE = /^(\s*)([-*+])(\s+)\[([ xX/\\-])\](\s)/
export const BULLET_LINE_RE = /^(\s*)([-*+])(\s+)/
export const ORDERED_LINE_RE = /^(\s*)(\d+)([.)])(\s+)/
export const BLOCK_MATH_RE = /\$\$([^$]+)\$\$/g
export const INLINE_CODE_RE = /(`+)((?:(?!\1)[^\n])*?)\1/g
// The leading group swallows a sequence dash too, so `  - type: table` marks `type`.
export const FM_KEY_RE = /^(\s*(?:-\s+)?)([A-Za-z0-9_$.-]+)\s*:/
export const YAML_LANGS = new Set(['yaml', 'yml'])
// STRONG_STAR_RE / STRONG_UNDERSCORE_RE / EM_RE / STRIKE_RE live in ./inlineEmphasis.
export const WIKILINK_RE = /(?<!!)\[\[([^\]]+?)\]\]/g
export const MD_LINK_RE = /\[([^\]]+)\]\(([^)]+)\)/g
export const TAG_RE = new RegExp(`(^|\\s)(#${TAG_NAME_SRC})`, 'gu')
// Fresh instance: MEMORY_REF_RE is module-level + global, so scanning it directly here would share
// `lastIndex` with the renderer's passes.
export const MEMORY_REF_LINE_RE = new RegExp(MEMORY_REF_RE.source, 'g')
// Fenced-code-fence detection (FENCE_RE) is imported from ./blockRegions, shared with
// computeBlockRegions() (open + close) there and findCodeBlock() below.
