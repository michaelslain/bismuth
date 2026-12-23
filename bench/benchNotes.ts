/** The task lines of note `i` in bench.ts's synthetic vault. The first line matches the benchmark's query. */
export const benchTaskLines = (i: number): string =>
    `- [ ] task ${i} [due 2026-0${(i % 8) + 1}-15] [scheduled 2026-05-2${i % 9}]\n- [x] done ${i} [done 2026-01-0${(i % 9) + 1}]\n- [ ] scheduled [scheduled 2026-05-2${i % 9}]\n`
