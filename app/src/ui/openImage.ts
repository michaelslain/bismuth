// app/src/ui/openImage.ts
// Opens one image large over the app. Callable from anywhere, a CodeMirror handler included: it
// needs no Solid owner and no host in the tree (mountModal.ts).
import { createComponent } from 'solid-js'
import ImageViewer, { type ImageViewerProps } from './ImageViewer'
import { mountModal } from './mountModal'

export type OpenImageOptions = Pick<ImageViewerProps, 'src' | 'name' | 'ratio' | 'minWidth'>

export function openImage(image: OpenImageOptions): void {
    mountModal(close => createComponent(ImageViewer, { ...image, onClose: close }))
}

/** Open the image `img` draws. `name` stands in for its `alt`; a path is shown by its file name. */
export function openDrawnImage(img: HTMLImageElement, name = img.alt): void {
    const ratio = img.naturalWidth / img.naturalHeight || undefined
    // Fitted to the window, an image this tall would be a sliver, or smaller than it is on the page.
    const tall = !!ratio && (ratio < 1 / 3 || ratio * window.innerHeight < img.clientWidth)
    openImage({
        src: img.currentSrc || img.src,
        name: (/\.\w+$/.test(name) ? name.split('/').pop() : name) || undefined,
        ratio,
        minWidth: tall ? Math.max(img.clientWidth, img.naturalWidth) : img.clientWidth,
    })
}
