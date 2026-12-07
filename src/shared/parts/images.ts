/**
 * Naming rules for the parts-image library, shared by main and the renderer.
 *
 * A library file is `<sanitisePartNumber(partNumber)>.<png|jpg|jpeg>`, so a part
 * number can never escape the folder and `39-01-3045` still reads as itself.
 * The renderer needs the same two functions to key its `PartImages` map and to
 * build `<image href>` values, hence a shared module rather than `src/main`.
 */
export const PARTS_IMAGE_SCHEME = 'parts-image'

/** Everything outside `[A-Za-z0-9._-]` becomes `_` — the on-disk file stem. */
export function sanitisePartNumber(pn: string): string {
  return pn.replace(/[^A-Za-z0-9._-]/g, '_')
}

/** URL the custom protocol serves this part's picture from. */
export function imageHref(pn: string): string {
  return `${PARTS_IMAGE_SCHEME}://img/${encodeURIComponent(pn)}`
}

/**
 * Suffix of a connector's FACE VIEW in the same images folder:
 * `<stem>.face.<png|jpg|jpeg>`, beside the photo `<stem>.<ext>`. Riding on the
 * photo's naming means the listing, the `parts-image://` protocol, the import
 * and the export's data URIs all serve it unchanged — it is just another key.
 * The side it shows lives in the part RECORD (`connector.faceView.side`), not in
 * the file name.
 */
export const FACE_SUFFIX = '.face'

/** The image key (a pseudo part number) of `pn`'s face view. */
export function faceImageKey(pn: string): string {
  return pn + FACE_SUFFIX
}
