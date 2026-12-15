import { hearPhrase, speechState } from '../voice/speech'
import { resolveVoiceLanguage, settingLanguage } from '../voice/voiceLanguage'
import { MAX_PHRASE_BYTES } from '../voice/voiceTypes'
import { error, ok, type Handler, type RouteContext } from './context'
import { ownerOnly } from './ownerOnly'

/** Dictation: the app sends each phrase a person says and gets its words back. Nothing is kept. */
export default function voiceRoutes(ctx: RouteContext): Record<string, Handler> {
    return {
        'GET /voice/speech': ownerOnly(ctx, async () => ok(speechState())),
        // The body is raw 16 kHz mono 16-bit sound; an empty one only gets the model ready.
        'POST /voice/hear': ownerOnly(ctx, async req => {
            const tooLong = () => error('a phrase is at most 30 seconds', 413)
            if (Number(req.headers.get('content-length') ?? 0) > MAX_PHRASE_BYTES) return tooLong()
            const body = await req.arrayBuffer()
            if (body.byteLength > MAX_PHRASE_BYTES) return tooLong()
            if (body.byteLength % 2) return error('sound is 16-bit samples', 400)
            const language = resolveVoiceLanguage(await settingLanguage(ctx.cfg.vault))
            try {
                return ok({ text: await hearPhrase(new Int16Array(body), { language, signal: req.signal }) })
            } catch (e) {
                // The app gave up on these words: nobody reads the answer, and it is not a fault.
                if (req.signal.aborted) return error('cancelled', 408)
                throw e
            }
        }),
    }
}
