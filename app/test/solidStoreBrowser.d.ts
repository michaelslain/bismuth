// Solid's browser store build ships no declarations; it exports what the public entry does.
// settingsDiff.test.ts imports it because Bun resolves `solid-js/store` to the server build.
declare module 'solid-js/store/dist/store.js' {
    export * from 'solid-js/store'
}
