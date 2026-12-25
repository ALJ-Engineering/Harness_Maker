import type { LibraryCatalog } from '@shared/parts/catalog'

/**
 * An opened parts library: what the rails, `check` and the op runner read. Kept
 * apart from `session.ts` (which builds one from disk) so the app's renderer can
 * build one from its own listing without type-importing an fs module.
 */
export interface LibraryContext {
  dir: string
  catalog: LibraryCatalog
  /** File stems (sanitisePartNumber) that have a datasheets/<stem>.pdf. */
  datasheets: Set<string>
  /** Record files under `parts/` that exist but did not load (file name, error) — never dropped. */
  errors: { file: string; error: string }[]
}

/**
 * Why the records of a library folder could not be listed at all, if so: it would pass for an empty
 * library, and every device for a plain box. A folder without `parts/` IS an empty one, so ask first
 * whether the folder is there.
 */
export function listingError(errors: LibraryContext['errors']): string | undefined {
  // Of a record file only the name is given, of the folder its path.
  const folder = errors.find((e) => /[\\/]/.test(e.file))
  return folder?.error.startsWith('ENOENT') ? undefined : folder?.error
}

export const cannotOpenLibrary = (dir: string, error: string): string => `cannot open parts library ${dir}: ${error}`
