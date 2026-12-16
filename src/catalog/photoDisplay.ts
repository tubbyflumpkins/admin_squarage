// Which address a page is given for a photo. The real one is the photo store's (`catalog_photos.url`), and every
// write uses and checks that. While the store is blocked (2026-12), `PHOTO_BACKUP=on` shows each imported photo
// from a light copy committed to this repo instead (`public/photo-backup/`, listed in `photoBackup.json` by the
// import's pathname, written by `scripts/backup-photos.ts`). Display only; pure, relative imports only.

/** The folder under `public/` that holds the backup, so a backup's site path starts `/photo-backup/`. */
export const BACKUP_FOLDER = 'photo-backup'

export type PhotoBackupEntry = { path: string; width: number; height: number; bytes: number }
/** Each import pathname (`catalog/shopify/<handle>/<file>`) with its backup file. */
export type PhotoBackupManifest = Record<string, PhotoBackupEntry>

/**
 * Where a photo's backup is served: the folder, the import's pathname, then the backup's own type, `.jpg` (a
 * `.png` name stays unique and honest), or `.png` for one the CDN keeps as a PNG.
 */
export function backupSitePath(pathname: string, type: 'jpg' | 'png'): string {
  return `/${BACKUP_FOLDER}/${pathname}.${type}`
}

// A segment of a backup's site path: the import's pathnames are lower case letters, digits, dot, hyphen and
// underscore, never starting with a dot (so never `.`, `..` or a hidden name)
const SEGMENT = /^[a-z0-9_-][a-z0-9._-]*$/

/**
 * Whether this is a backup file's site path: the folder, then safe segments, none empty or starting with a dot, ending
 * `.jpg` or `.png`. The one rule: `displayAddress` shows only such a path, and the backup script writes only one.
 */
export function isBackupPath(path: string): boolean {
  const [first, folder, ...rest] = path.split('/')
  if (first !== '' || folder !== BACKUP_FOLDER || rest.length === 0) return false
  if (!rest.every((segment) => SEGMENT.test(segment))) return false
  return /\.(?:jpg|png)$/.test(rest[rest.length - 1])
}

/**
 * The address a page shows for this photo: its backup's site path while the backup is on and the manifest has
 * an entry written for exactly this pathname (its own property, a backup file's path), and the stored address
 * otherwise. Off, always the stored address.
 */
export function displayAddress(photo: { url: string; pathname: string }, { backup }: { backup: boolean }, manifest: PhotoBackupManifest): string {
  if (!backup || !Object.hasOwn(manifest, photo.pathname)) return photo.url
  const entry = manifest[photo.pathname]
  return typeof entry?.path === 'string' && isBackupPath(entry.path) ? entry.path : photo.url
}

/** What the Photos card and the upload route say while the backup is on: the store is blocked, so nothing uploads. */
export const UPLOADS_PAUSED = 'Photo uploads are paused until the photo store is back.'

/** The switch: `PHOTO_BACKUP` is `on` (trimmed, without case). Anything else, or unset, is off. */
export function photoBackupOn(env: { PHOTO_BACKUP?: string }): boolean {
  return env.PHOTO_BACKUP?.trim().toLowerCase() === 'on'
}
