// app/src/preview/ReadingPlace.tsx
// Where the reader is, beside the file's name: the chapter, the page (or an image's size), and how
// far a transcription has come. One line for every reading bar, so it sits in one place whichever way
// the file is read. A narrow bar
// drops the chapter first and the page last, before the name is cut.
import { children, Show, type Component, type JSX } from 'solid-js'
import Readout from '../ui/Readout'
import Text from '../ui/Text'
import TranscribeProgress, { type TranscribeProgressProps } from '../bases/TranscribeProgress'

export type ReadingPlaceProps = {
    /** The page readout, or an image's size. */
    place?: JSX.Element
    /** The place's row in the bar's `[≡]` panel. */
    menuLabel?: string
    /** An epub's chapter, before the page. */
    chapter?: string
    transcription?: TranscribeProgressProps['transcription']
    className?: string
}

const ReadingPlace: Component<ReadingPlaceProps> = props => {
    const place = children(() => props.place)
    const transcribing = () => !!props.transcription && !!(props.transcription.progress() || props.transcription.installing())
    return (
        <Show when={place() || transcribing()}>
            <Readout
                class={props.className}
                parts={[
                    <>
                        <Show when={place() && props.chapter}>
                            <Text as="span" inherit data-bar-drop="2" data-bar-menu-label="chapter">
                                {props.chapter}
                                {' // '}
                            </Text>
                        </Show>
                        <Show when={place()}>
                            <Text as="span" inherit data-bar-drop="1" data-bar-menu-label={props.menuLabel ?? 'page'}>
                                {place()}
                            </Text>
                        </Show>
                        <Show when={transcribing()}>
                            {/* its own element, with no panel row: it goes with the page it follows */}
                            <Show when={place()}>
                                <Text as="span" inherit data-bar-drop="1">
                                    {' // '}
                                </Text>
                            </Show>
                            <TranscribeProgress transcription={props.transcription!} lead={false} />
                        </Show>
                    </>,
                ]}
            />
        </Show>
    )
}

export default ReadingPlace
