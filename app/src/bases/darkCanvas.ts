// The dark-page recipe on a canvas: its pixels through darkPage.ts, then its photos drawn back.
import { darkenPixels } from './darkPage'
import { drawPhotos } from '../preview/pdfDarkImages'

/** Turn `target` dark in place. `photos` are drawn back from `original`, an untouched picture of the
 *  same page, so they keep their own colours. */
export function darkenCanvas(
    target: HTMLCanvasElement,
    original: CanvasImageSource,
    photos: Parameters<typeof drawPhotos>[2],
): void {
    const g = target.getContext('2d', { willReadFrequently: true })!
    const px = g.getImageData(0, 0, target.width, target.height)
    darkenPixels(px.data)
    g.putImageData(px, 0, 0)
    drawPhotos(g, original, photos, target.width, target.height)
}
