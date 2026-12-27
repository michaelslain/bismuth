import { For, createEffect, createMemo, type Component } from 'solid-js'
import { graticuleFor, type Size, type XY } from './mapCoords'
import { landPath, type Land } from './mapLand'
import { landAt, loadLand } from './mapLandStore'
import styles from './MapBasemap.module.css'

export type MapBasemapProps = {
    /** The map element's pixel size. */
    size: Size
    /** World-pixel coords of the view centre at `zoom` (`project(center, zoom)`). */
    centerWorld: XY
    zoom: number
    class?: string
}

/** The offline vector basemap: sea, a coarse graticule, the world's coasts and its larger lakes,
 *  drawn in screen space from the same projection the pins use so both pan and zoom together. It
 *  takes no input: it is a picture of (size, centre, zoom), on open sea until the coasts load. */
const MapBasemap: Component<MapBasemapProps> = props => {
    createEffect(() => loadLand(props.zoom))
    const land = createMemo(() => landAt(props.zoom))
    const outline = (kind: keyof Land) =>
        landPath(land()?.[kind] ?? [], props.size, props.centerWorld, props.zoom)
    const graticule = createMemo(() =>
        graticuleFor(props.size, props.centerWorld, props.zoom),
    )
    return (
        <svg
            class={`${styles.mapVector} ${props.class ?? ''}`.trim()}
            width={props.size.w}
            height={props.size.h}
        >
            <rect
                class={styles.mapSea}
                x="0"
                y="0"
                width={props.size.w}
                height={props.size.h}
            />
            <g>
                <For each={graticule()}>
                    {l => (
                        <line
                            class={l.bold ? styles.mapGridBold : styles.mapGrid}
                            x1={l.x1}
                            y1={l.y1}
                            x2={l.x2}
                            y2={l.y2}
                        />
                    )}
                </For>
            </g>
            <path class={styles.mapLand} data-map-land d={outline('land')} />
            <path class={styles.mapLake} d={outline('lakes')} />
        </svg>
    )
}

export default MapBasemap
