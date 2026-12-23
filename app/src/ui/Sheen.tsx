import { createUniqueId, For, Index, Show, type Component } from 'solid-js'
import styles from './Sheen.module.css'

export type SheenPart = {
    text: string
    /** CSS letter-spacing for this run (it lands after each glyph). Omit to inherit the host's. */
    spacing?: string
}

/** A 1px outline in the host's own px, or a filled one (even-odd, so a second square in `d` is a hole); `alpha` is how much of the sheen it shows.
 *  `x`, `y` and `size` are the square it lies in, which takes one colour of the ramp at a time. */
export type SheenLine = { d: string; x: number; y: number; size: number; alpha: number; solid: boolean }

export type SheenProps =
    /** The host's text, in runs, exactly as the host sets it: the mask redraws these glyphs. */
    | { parts: SheenPart[]; lines?: undefined }
    /** A drawing of nested squares in place of text, outermost first, for a host with none (the daemon's
     *  crystal). Its colours come out of the innermost square instead of sliding across. */
    | { lines: SheenLine[]; parts?: undefined }

/**
 * The `--grad` sheen inside its host's glyphs or nested squares, moved by the compositor (see Sheen.module.css).
 * Render it as the FIRST child of a host that is `position: relative` and sets
 * `color: transparent` (`.asc-wordmark` is both); the host keeps the real text for layout,
 * selection and accessibility, and this paints the gradient through a mask copy of it.
 *
 * Host knobs, all optional custom properties: `--sheen-baseline` (baseline offset from the host's
 * top edge, for a trimmed or padded box), `--sheen-play` (`paused` freezes the slide).
 */
const Sheen: Component<SheenProps> = props => {
    const id = createUniqueId()
    return (
        <>
            <span
                class={styles.sheen}
                aria-hidden="true"
                style={{ '-webkit-mask': `url(#${id})`, mask: `url(#${id})` }}
            >
                <Show when={props.lines} fallback={<span class={styles.layer} />}>
                    {lines => (
                        <Index each={lines()}>
                            {(line, i) => (
                                <span
                                    class={styles.ring}
                                    style={{
                                        left: `${line().x}px`,
                                        top: `${line().y}px`,
                                        width: `${line().size}px`,
                                        height: `${line().size}px`,
                                        // How far this square trails the innermost, in ramps.
                                        '--ring-lag': `${1 - (i + 1) / lines().length}`,
                                    }}
                                >
                                    <span class={styles.ringLayer} />
                                </span>
                            )}
                        </Index>
                    )}
                </Show>
            </span>
            {/* The mask region is in absolute px, never %: Chrome resolves a userSpaceOnUse
                percentage against THIS svg's viewport, which is 0x0, so `width="100%"` made a
                zero-size mask and the glyphs vanished. The `.sheen` box clips the layer anyway. */}
            <svg class={styles.defs} aria-hidden="true">
                <defs>
                    <mask
                        id={id}
                        mask-type="alpha"
                        maskUnits="userSpaceOnUse"
                        x="-10000"
                        y="-10000"
                        width="20000"
                        height="20000"
                    >
                        <Show when={props.parts}>
                            <text class={styles.text} x="0" y="0">
                                <For each={props.parts}>
                                    {part => (
                                        <tspan
                                            style={
                                                part.spacing
                                                    ? { 'letter-spacing': part.spacing }
                                                    : undefined
                                            }
                                        >
                                            {part.text}
                                        </tspan>
                                    )}
                                </For>
                            </text>
                        </Show>
                        <Index each={props.lines}>
                            {line => (
                                <path
                                    class={styles.line}
                                    classList={{ [styles.solid]: line().solid }}
                                    d={line().d}
                                    opacity={line().alpha}
                                />
                            )}
                        </Index>
                    </mask>
                </defs>
            </svg>
        </>
    )
}

export default Sheen
