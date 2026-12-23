/** A page expression that presses every `mode` option of the graph's 2d/3d toggle and returns false
 *  when it finds none. */
export const pickGraphMode = (mode: '2d' | '3d') => `(() => {
  const named = b => [b.textContent, b.getAttribute('title'), b.getAttribute('aria-label')].some(s => s?.trim().toLowerCase() === '${mode}');
  const hits = [...document.querySelectorAll('button,[role=button]')].filter(named);
  hits.forEach(b => b.click());
  return hits.length > 0;
})()`
