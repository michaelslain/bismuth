// Visual spec for <MapBasemap> — the offline vector world map: sea, graticule, coasts, lakes.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { project } from './mapCoords'
import MapBasemap from './MapBasemap'

const meta = {
    title: 'Bases/MapBasemap',
    component: MapBasemap,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof MapBasemap>

export default meta
type Story = StoryObj<typeof meta>

const SIZE = { w: 640, h: 360 }

function frame(props: { zoom: number; lat: number; lng: number }) {
    return (
        <div
            style={{
                position: 'relative',
                width: `${SIZE.w}px`,
                height: `${SIZE.h}px`,
            }}
        >
            <MapBasemap
                size={SIZE}
                zoom={props.zoom}
                centerWorld={project(props.lat, props.lng, props.zoom)}
            />
        </div>
    )
}

/** Whole-world framing, the map's reset view. */
export const World: Story = {
    args: { size: SIZE, zoom: 2, centerWorld: project(20, 0, 2) },
    render: () => frame({ zoom: 2, lat: 20, lng: 0 }),
}

/** The lowest zoom: the whole world fits inside the frame, sea past both edges. */
export const FullWorld: Story = {
    args: { size: SIZE, zoom: 1, centerWorld: project(0, 0, 1) },
    render: () => frame({ zoom: 1, lat: 0, lng: 0 }),
}

/** A continent's coasts, at the deepest zoom the coarse outlines are drawn at. */
export const Continent: Story = {
    args: { size: SIZE, zoom: 5, centerWorld: project(56, 5, 5) },
    render: () => frame({ zoom: 5, lat: 56, lng: 5 }),
}

/** The lakes are water, with the sea's fill and the coast's line. */
export const Lakes: Story = {
    args: { size: SIZE, zoom: 5, centerWorld: project(45, -84, 5) },
    render: () => frame({ zoom: 5, lat: 45, lng: -84 }),
}

/** One city's coast, at the zoom a map with a single pin opens at: the fine outlines. */
export const City: Story = {
    args: { size: SIZE, zoom: 10, centerWorld: project(37.75, -122.35, 10) },
    render: () => frame({ zoom: 10, lat: 37.75, lng: -122.35 }),
}
