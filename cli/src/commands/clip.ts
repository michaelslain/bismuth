// `bismuth clip <url>`: save a web page as a note.
import type { CommandMap } from '../types'
import { flag, positionals, requireVault, out, fail } from '../args'

export const commands: CommandMap = {
    clip: {
        summary: 'Save a web page as a note in the vault',
        usage: '<url> [--title <text>] [--folder <dir>] [--images link|download] [--vault <dir>] [--pretty]',
        args: {
            positionals: ['url'],
            flags: {
                title: 'value',
                folder: 'value',
                images: 'value',
                vault: 'value',
                pretty: 'bool',
            },
        },
        async run(args) {
            const vault = requireVault(args)
            const [url] = positionals(args)
            if (!url) fail(`usage: clip ${commands.clip.usage}`)
            const images = flag(args, 'images')
            if (images !== undefined && images !== 'link' && images !== 'download')
                fail('--images is link or download')
            // Loaded here, not at the top: the page converter is heavy and most commands never need it.
            const { saveClip } = await import('../../../core/src/webClip/saveClip')
            out(
                await saveClip(vault, {
                    url,
                    title: flag(args, 'title'),
                    folder: flag(args, 'folder'),
                    images,
                }),
                args,
            )
        },
    },
}
