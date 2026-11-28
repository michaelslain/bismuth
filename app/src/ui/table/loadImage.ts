// app/src/ui/table/loadImage.ts — load an image for an export to draw from. A failed load rejects
// with an Error naming what failed (never the DOM `error` event, which reads as "Unknown error" by
// the time it reaches a resource), so a caller can skip that image and say which one it was.

/** What a failed load names: `label` when the caller has one (an edge key), else the start of
 *  the URL. */
export const imageLabel = (src: string, label?: string) =>
    label ?? (src.length > 40 ? src.slice(0, 40) + '…' : src)

export const loadImage = (src: string, doc: Document, label?: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
        const img = doc.createElement('img')
        img.onload = () => resolve(img)
        img.onerror = () =>
            reject(new Error(`image failed to load: ${imageLabel(src, label)}`))
        img.src = src
    })
