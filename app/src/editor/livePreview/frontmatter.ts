// app/src/editor/livePreview/frontmatter.ts
import { Decoration } from '@codemirror/view'
import type { Range, Line } from '@codemirror/state'
import { syntaxMark } from '../inlineEmphasis'
import { numberedLine } from '../codeLineNumbers'
import { FM_KEY_RE } from './patterns'
import {
    blockBottomRule,
    blockTopRule,
    fenceMark,
    fmKeyMark,
} from './fenceMarks'
import { pushBareUrls, pushMarkdownLinks, pushWikilinks } from './links'

/** frontmatter: dim lines and skip inline markdown — but still highlight any
 *  wikilinks, markdown links, and bare URLs (e.g. a `source: "[[Note]]"`,
 *  `link: "[x](url)"`, or `homepage: https://…` property) so they read as links.
 */
export function pushFrontmatterLine(
    deco: Range<Decoration>[],
    line: Line,
    text: string,
    onCursor: boolean,
    frontmatterOpen: number | null,
    frontmatterClose: number | null,
    revealsRange: (from: number, to: number) => boolean,
) {
    // The `---` delimiters ALWAYS render as the container's darker-grey fence band
    // (`cm-block-top` / `cm-block-bottom`: grey fill + grey left-line segment + that end's
    // rounded corners) — bug #10, 5th round: one homogeneous card whose fence rows alone go
    // grey (see the `blockTopRule` comment above). The literal dashes stay VISIBLE in very dim
    // mono (`fenceMark`) inside the band; a hidden line would collapse to zero height, erasing
    // the rounded corners (see the fenceMark comment). On the caret line they brighten
    // (`syntaxMark`) for editing.
    const isDelim =
        line.number === frontmatterOpen || line.number === frontmatterClose
    if (isDelim) {
        deco.push(
            (line.number === frontmatterOpen
                ? blockTopRule
                : blockBottomRule
            ).range(line.from),
        )
        if (line.to > line.from)
            deco.push(
                (onCursor ? syntaxMark : fenceMark).range(line.from, line.to),
            )
        return
    }
    // Property rows carry their 1-based in-block line number (the `---` delimiters never do),
    // matching fenced code, plus `cm-block-mid` for the container's uniform body tint.
    deco.push(
        numberedLine(
            'cm-frontmatter cm-block-mid',
            line.number - (frontmatterOpen ?? 0),
        ).range(line.from),
    )
    // Mark the `key:` portion (`.cm-fm-key` → a dimmed neutral grey, not accent), leaving values --fg.
    const km = FM_KEY_RE.exec(text)
    if (km) {
        const start = line.from + km[1].length
        deco.push(fmKeyMark.range(start, start + km[2].length))
    }
    pushWikilinks(deco, text, line.from, revealsRange)
    pushMarkdownLinks(deco, text, line.from, revealsRange)
    pushBareUrls(deco, text, line.from)
}
