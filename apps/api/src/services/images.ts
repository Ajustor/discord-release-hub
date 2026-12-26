import sharp from 'sharp'

export interface ProcessedImage {
  data: Uint8Array
  mimeType: string
  extension: string
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
}

export const extensionFor = (mimeType: string): string => EXTENSIONS[mimeType] ?? 'bin'

export const isSupportedImage = (mimeType: string): boolean => mimeType in EXTENSIONS

/** Largeur max appliquée lors d'une recompression (au-delà, Discord redimensionne de toute façon). */
const MAX_WIDTH = 3840

/**
 * Laisse l'image intacte si elle tient sous le seuil ; sinon la convertit en .webp,
 * en baissant progressivement la qualité jusqu'à passer sous le seuil.
 * Les GIF sont laissés tels quels (animation).
 */
export const compressIfNeeded = async (
  input: Uint8Array,
  mimeType: string,
  thresholdBytes: number,
): Promise<ProcessedImage> => {
  if (input.byteLength <= thresholdBytes || mimeType === 'image/gif') {
    return { data: input, mimeType, extension: extensionFor(mimeType) }
  }

  let output = input
  for (const quality of [85, 75, 60, 45, 30]) {
    output = new Uint8Array(
      await sharp(input)
        .rotate()
        .resize({ width: MAX_WIDTH, withoutEnlargement: true })
        .webp({ quality, effort: 4 })
        .toBuffer(),
    )
    if (output.byteLength <= thresholdBytes) break
  }
  return { data: output, mimeType: 'image/webp', extension: 'webp' }
}
