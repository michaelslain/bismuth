// Swaps a folder for a link and back, over and over, as an agent's script could: `linkSwapper.ts <folder> <target>`.
// It prints one line when it begins and runs until it is killed.
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'

const [folder, target] = process.argv.slice(2) as [string, string]
const aside = `${folder}.aside`
const attempt = (step: () => void) => {
    try {
        step()
    } catch {
        // the other side made or took something meanwhile
    }
}
/** Stays as it is for up to 0.2 ms, so that each state meets every step of the other side. */
const rest = () => {
    for (const end = performance.now() + Math.random() * 0.2; performance.now() < end; );
}
mkdirSync(folder, { recursive: true })
console.log('ready')
for (;;) {
    attempt(() => (existsSync(aside) ? rmSync(folder, { recursive: true, force: true }) : renameSync(folder, aside)))
    attempt(() => symlinkSync(target, folder))
    rest()
    attempt(() => unlinkSync(folder))
    attempt(() => renameSync(aside, folder))
    rest()
}
