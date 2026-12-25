import { join } from 'path'
import type { HarnessDocument } from '../shared/model/schema'
import { partImagesFor } from '../shared/parts/faceView'
import { imageHref } from '../shared/parts/images'
import type { LibraryFaceView } from '../shared/parts/librarySchema'
import { bodyPartNumbers } from '../shared/print/exportSet'
import type { PartImage, PartImages } from '../shared/print/picture'
import { listImages } from './partsImages'
import { listParts } from './partsLibrary'
import { LIBRARY_SUBDIRS } from './settings'

/**
 * The pictures (photos, face views, print widths) a library folder has for this
 * document, as the planner takes them: what the canvas builds from its own
 * listing, for the two callers with no window, the headless export and
 * `harness check`. Both must plan the same blocks the app shows.
 */
export async function libraryPictures(libDir: string, doc: HarnessDocument): Promise<PartImages> {
  const listing = await listParts(libDir)
  const used = bodyPartNumbers(doc)
  const faceViews: Record<string, LibraryFaceView> = {}
  const photoWidths: Record<string, number> = {}
  for (const part of listing.parts) {
    if (!used.includes(part.partNumber)) continue
    const fv = part.connector?.faceView
    if (fv) faceViews[part.partNumber] = fv
    const w = part.picture?.widthMm
    if (w !== undefined && w > 0) photoWidths[part.partNumber] = w
  }
  const byStem: Record<string, PartImage> = {}
  for (const [stem, img] of Object.entries(await listImages(join(libDir, LIBRARY_SUBDIRS.images))))
    byStem[stem] = { href: imageHref(stem), pxW: img.pxW, pxH: img.pxH }
  return partImagesFor(used, byStem, faceViews, photoWidths)
}
