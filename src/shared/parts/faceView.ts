import type { PartImage, PartImages } from '../print/picture'
import { faceImageKey, sanitisePartNumber } from './images'
import type { LibraryFaceView } from './librarySchema'

/**
 * The picture map the planner takes, built from the raw image listing (keyed by
 * file STEM) for the part numbers a document uses: each part's photo, with its
 * face view attached when the library has BOTH the face picture
 * (`<stem>.face.<ext>`) and a record naming the side it shows.
 *
 * A face picture with no side in the record is left off on purpose — the two
 * sides are mirror images, so an unlabelled view would mislead. A face view is
 * drawn inside the photo's block, so a part with no photo shows no face view
 * either.
 */
export function partImagesFor(
  partNumbers: readonly string[],
  byStem: Record<string, PartImage>,
  faceViews: Record<string, LibraryFaceView> = {}
): PartImages {
  const out: PartImages = {}
  for (const pn of partNumbers) {
    const photo = byStem[sanitisePartNumber(pn)]
    if (!photo) continue
    const spec = faceViews[pn]
    const face = spec ? byStem[sanitisePartNumber(faceImageKey(pn))] : undefined
    out[pn] =
      spec && face
        ? {
            ...photo,
            face: {
              href: face.href,
              pxW: face.pxW,
              pxH: face.pxH,
              side: spec.side,
              ...(spec.widthMm !== undefined ? { widthMm: spec.widthMm } : {})
            }
          }
        : photo
  }
  return out
}
