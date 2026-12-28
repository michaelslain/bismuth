// Why a source build could not check for an update, in words: core's update run and the app's
// palette command both say it. No node imports: the app's web bundle loads this.

/** The message for an `UpdateStatus.reason`. */
export function updateReasonMessage(reason: string): string {
    return reason === 'not-a-source-build'
        ? "This build can't self-update (not built from source)"
        : reason === 'access-denied'
          ? "Can't read the update source — grant Bismuth Files & Folders access in System Settings"
          : reason === 'no-upstream'
            ? 'No upstream configured to update from'
            : reason === 'fetch-failed'
              ? "Couldn't reach the update source to check for updates"
              : "Update source unavailable — couldn't check for updates"
}
