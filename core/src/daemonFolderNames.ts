// core/src/daemonFolderNames.ts
/** The folders of a vault, by their path in it, where its daemon keeps what it goes by, the outer folder before what is
 *  in it. */
export const DAEMON_FOLDERS = [
    '.daemon',
    '.daemon/crons',
    '.daemon/processes',
    '.daemon/processes/.pids',
    '.daemon/logs',
    '.daemon/logs/runs',
    '.daemon/logs/sessions',
    '.daemon/state',
    '.daemon/state/recording',
    '.daemon/pages',
    '.daemon/pages/.state',
    '.daemon/pages/.email',
    '.daemon/buttons',
    '.daemon/buttons/.state',
] as const
