/** Whether nobody can see this window. The page runs on while its window is hidden or covered, so work
 *  that only matters to someone looking asks here first. */
export const pageHidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden'
