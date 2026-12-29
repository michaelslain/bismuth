// core/src/aiTranscribe.ts
// Page transcription with one headless turn per page image on an agent backend chosen like chat's
// provider. The turn runs in an empty temp dir with only the page image attached, so the backend
// reads nothing else. Reached only through a dynamic import() from the book route.
import { readPlainBytesSync } from '@bismuth/memory'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { aiEngine, turnOn, type AiDeps } from './aiTurn'
import { AppError } from './error'
import { companionPathFor, inkSidecarFor } from './fileKinds'
import { readDeniedIn } from './readDenied'
import { runHeadlessTurn } from './chatProviders/headlessTurn'
import type { AiTarget } from './transcribe'
import type { PageText } from './transcript'
import { aiChecks } from './transcriptChecks'

/** Refuse a vault file hidden from ai chat, or whose companion or ink is: its pages are as hidden as its text.
 *  Rules that cannot be read refuse too. */
export async function refuseHiddenPage(root: string, file: string): Promise<void> {
    const { buildDenyPaths } = await import('./visibility')
    const deny = await buildDenyPaths(root, 'chat').catch(() => {
        throw new AppError('FORBIDDEN', 'cannot tell what is hidden from ai, so ai cannot read this file', 403)
    })
    if ([file, companionPathFor(file), inkSidecarFor(file)].some(p => readDeniedIn(root, deny, p)))
        throw new AppError('FORBIDDEN', `${file} is hidden from ai; another engine can read it`, 403)
}

export const TRANSCRIBE_PROMPT = [
    'Transcribe the text on the attached page image.',
    'Reply with the page text only, no commentary and no code fence.',
    'Transcribe faithfully: handwriting as written, do not correct, summarise or add words. Keep the original line breaks.',
    'Write mathematics as LaTeX in $...$. Mark any word you cannot read as [?].',
    'When you are not sure of a word, write your best guess followed by [?] with no space, like house[?].',
].join('\n')

const MEDIA_TYPES: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
}

export async function aiTranscribe(
    images: { page: number; path: string }[],
    target: AiTarget,
    deps: AiDeps = {},
): Promise<PageText[]> {
    const engine = await aiEngine({ ...target, images: true }, deps)
    const run = deps.runTurn ?? runHeadlessTurn
    const dir = await mkdtemp(join(tmpdir(), 'bismuth-transcribe-'))
    try {
        const out: PageText[] = []
        for (const img of images) {
            const media_type = MEDIA_TYPES[extname(img.path).toLowerCase()] ?? 'image/png'
            const data = readPlainBytesSync(img.path).toString('base64')
            const text = await run({
                ...turnOn(engine, target.vault),
                cwd: dir,
                text: TRANSCRIBE_PROMPT,
                images: [{ media_type, data }],
            })
            // The reader's guess marks become checks; an unreadable word's [?] stays in the text.
            const read = aiChecks(text.trim())
            out.push(read.checks.length ? { page: img.page, ...read } : { page: img.page, text: read.text })
        }
        return out
    } finally {
        await rm(dir, { recursive: true, force: true })
    }
}
