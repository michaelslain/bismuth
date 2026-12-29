// What a `.tsx` module finds where it asks for React's JSX runtime. Bun compiles every `.tsx` of a run from the repo
// root as React JSX, so a test that reaches one, however far down its imports, asks for `react/jsx-dev-runtime`. React
// is no dependency here: whether it is there depends on what a package manager happened to install and hoist.
//
// The stand-in lets such a module load. Elements made with it are empty objects: a test that mounts a component calls
// `installSolidRuntime()` (app/src/editor/_solidTestRuntime.ts), which compiles `.tsx` for Solid, and never gets here.

/** Answers `react/jsx-dev-runtime` and `react/jsx-runtime` with a stand-in, also where React is installed. */
export function useJsxStandIn(): void {
    const element = () => ({})
    const exports = { Fragment: 'fragment', jsx: element, jsxs: element, jsxDEV: element }
    Bun.plugin({
        name: 'jsx-stand-in',
        setup(build) {
            for (const name of ['react/jsx-dev-runtime', 'react/jsx-runtime']) build.module(name, () => ({ exports, loader: 'object' }))
        },
    })
}
