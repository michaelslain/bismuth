import { createError } from '../error'
import { readSettings } from '../settings'

/** Whisper's language codes: the only ones the speech model can be told. */
export const VOICE_LANGUAGES: readonly string[] = (
    'en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ' +
    'ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd ' +
    'gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue'
).split(' ')

/** `auto`, empty or absent means let the model listen for the language (`undefined`); anything
 *  else must be one of the model's codes. */
export function resolveVoiceLanguage(raw: string | undefined | null): string | undefined {
    const code = (raw ?? '').trim().toLowerCase()
    if (code === '' || code === 'auto') return undefined
    if (!VOICE_LANGUAGES.includes(code))
        throw createError(
            'EINVAL',
            `unknown language "${raw}" // use auto or a code such as en, es or de`,
        )
    return code
}

/** The vault's `voice.language` setting, `auto` when unset. */
export async function settingLanguage(root: string): Promise<string | undefined> {
    const voice = (await readSettings(root))?.data?.voice as { language?: unknown } | undefined
    return typeof voice?.language === 'string' ? voice.language : undefined
}
