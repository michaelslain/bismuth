// Loads the map's coastlines (assets/map/land-*.json, written by app/scripts/build-map-land.ts) when a
// map first needs them: they are too big for the app's first download, and most vaults hold no map.
// The coarse level draws the world, the fine one every zoom past `COARSE_ZOOM`.
import { createSignal } from 'solid-js'
import { recordError } from '../recordError'
import { readLand, type Land, type LandJson } from './mapLand'

/** The deepest zoom the coarse level is drawn at. */
const COARSE_ZOOM = 5

type Level = 'coarse' | 'fine'

const files: Record<Level, () => Promise<{ default: LandJson }>> = {
    coarse: () => import('../assets/map/land-coarse.json'),
    fine: () => import('../assets/map/land-fine.json'),
}

const [loaded, setLoaded] = createSignal<Partial<Record<Level, Land>>>({})
const inflight = new Set<Level>()

function load(level: Level): void {
    if (inflight.has(level)) return
    inflight.add(level)
    files[level]()
        .then(mod => setLoaded(all => ({ ...all, [level]: readLand(mod.default) })))
        .catch(err => {
            console.error('[map] could not load the coastlines', err)
            recordError('[map] could not load the coastlines', err)
            // The next map to ask tries again.
            inflight.delete(level)
        })
}

/** Start loading what `zoom` needs: the coarse level always, so there is a coast to show meanwhile. */
export function loadLand(zoom: number): void {
    load('coarse')
    if (zoom > COARSE_ZOOM) load('fine')
}

/** The best outlines loaded for `zoom`, or null before any are. Reactive. */
export function landAt(zoom: number): Land | null {
    const { coarse, fine } = loaded()
    return (zoom > COARSE_ZOOM ? (fine ?? coarse) : (coarse ?? fine)) ?? null
}
