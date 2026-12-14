// Pure: takes the audio embeds (`![[x.mp3]]`) out of one card side, so the face reads as text and the
// card's play button owns the sound. No framework imports (cardSounds.test.ts).
import { kindForTarget } from '../editor/embedSpec'

// Fenced blocks and inline code spans, captured so `split` hands them back at odd indexes: an
// embed written inside code is literal text, never a sound.
const CODE_RE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/
const EMBED_RE = /!\[\[([^\]\n]+?)\]\]/g

/** The vault path inside an embed (`x.mp3|alias` and `x.mp3#t=2` shed their suffix), or null when
 *  the embed is not audio. */
function soundTarget(inner: string): string | null {
    const target = inner.split('|')[0].split('#')[0].trim()
    return target && kindForTarget(target) === 'audio' ? target : null
}

/** `markdown` without its audio embeds, and the embeds' vault paths in order. Text with no sound in
 *  it comes back untouched. */
export function splitSounds(markdown: string): {
    text: string
    sounds: string[]
} {
    const sounds: string[] = []
    const parts = markdown.split(CODE_RE).map((part, i) =>
        i % 2 === 1
            ? part
            : part.replace(EMBED_RE, (raw, inner: string) => {
                  const target = soundTarget(inner)
                  if (!target) return raw
                  sounds.push(target)
                  return ''
              }),
    )
    if (sounds.length === 0) return { text: markdown, sounds }
    const text = parts
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    return { text, sounds }
}
