// app/src/ui/ImageViewer.tsx — ImageViewer.module.css is the ONLY importer of its module.
import type { Component } from 'solid-js'
import FormModal from './FormModal'
import ModalBody from './ModalBody'
import ModalHeader from './ModalHeader'
import styles from './ImageViewer.module.css'

export type ImageViewerProps = {
    src: string
    /** What the frame calls the image: its file name, or its description. */
    name?: string
    /** Its width over its height, when known: the frame then opens at its final size. */
    ratio?: number
    /** At least this wide, in px, also when the image then stands taller than the window and scrolls. */
    minWidth?: number
    onClose: () => void
    class?: string
}

/**
 * One image over the app, as large as the window holds: what a click on an image in a note or a
 * chat opens (openImage.ts). An image too tall to fit scrolls.
 */
const ImageViewer: Component<ImageViewerProps> = props => {
    let frame: HTMLDivElement | undefined
    const setRatio = (ratio?: number) => {
        if (ratio) frame?.style.setProperty('--image-ratio', String(ratio))
    }
    return (
        <FormModal
            class={`${styles.frame} ${props.class ?? ''}`}
            label={props.name ? `image: ${props.name}` : 'image'}
            onClose={() => props.onClose()}
            panelRef={el => {
                frame = el
                setRatio(props.ratio)
                if (props.minWidth) el.style.setProperty('--image-min', `${props.minWidth}px`)
            }}
        >
            <ModalHeader title="image" subtitle={props.name} onClose={() => props.onClose()} />
            <ModalBody>
                {/* Focus rests on the image, so the arrow keys scroll a tall one. Queued while rendering,
                    ahead of Modal's own choice, which would be the close button and its tooltip. */}
                <img
                    ref={el => queueMicrotask(() => el.focus())}
                    tabindex={-1}
                    class={styles.image}
                    src={props.src}
                    alt={props.name ?? ''}
                    onLoad={e => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
                />
            </ModalBody>
        </FormModal>
    )
}

export default ImageViewer
