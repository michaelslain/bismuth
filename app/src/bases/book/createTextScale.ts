// app/src/bases/book/createTextScale.ts
// Text mode's type size: `reader.textScale`, kept on the steps `A-` and `A+` move between.

import { settings, setSettings } from '../../settings'
import { clamp } from '../../math'
import { TEXT_SCALES } from '../bookText'

export default function createTextScale() {
    const textScale = () => {
        const v = settings.reader?.textScale
        return typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0.8, 1.75) : 1
    }
    const stepText = (dir: 1 | -1) => {
        const now = textScale()
        const at = TEXT_SCALES.reduce((best, s, i) => (Math.abs(s - now) < Math.abs(TEXT_SCALES[best] - now) ? i : best), 0)
        const next = TEXT_SCALES[clamp(at + dir, 0, TEXT_SCALES.length - 1)]
        if (next !== now) setSettings('reader', 'textScale', next)
    }
    return { textScale, stepText }
}
