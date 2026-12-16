import { isBackupPath, type PhotoBackupManifest } from '@/catalog/photoDisplay'

/** An id as the photo route accepts it: a uuid (every photo is given one), and nothing else may reach a lookup. */
export const PHOTO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Which backup file serves a photo, by its import pathname: the manifest's own entry, a valid backup site path,
 * and its type from the extension. Null when the backup is off or the manifest has no entry (a photo that lives
 * in the photo store is not served here). The file is under `public/`: the caller reads it.
 */
export function backupFileFor(
  pathname: string,
  { backup, manifest }: { backup: boolean; manifest: PhotoBackupManifest },
): { sitePath: string; contentType: 'image/jpeg' | 'image/png' } | null {
  if (!backup || !Object.hasOwn(manifest, pathname)) return null
  const path = manifest[pathname]?.path
  if (typeof path !== 'string' || !isBackupPath(path)) return null
  return { sitePath: path, contentType: path.endsWith('.png') ? 'image/png' : 'image/jpeg' }
}
