import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import sharp from 'sharp';
import {
  calibrationFromCell, calibrationInInitialGrid, expandBounds, initialGrid, isValidCalibration, isValidCellAlignment,
  isValidEditorGeometry, maximumOffset, maximumSize, placeBackground, selectedCellFromAlignment,
} from '../shared/scene-geometry.js';
import { emptySceneMarkup, readSceneMarkup, sceneMarkupArtwork } from './scene-markup.js';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const jpegSignature = Buffer.from([255, 216, 255]);
const maximumImageBytes = 12 * 1024 * 1024;
const maximumImageSide = 8192;
const maximumImageArea = 16 * 1024 * 1024;
const maximumBase64Length = Math.ceil(maximumImageBytes / 3) * 4;
export const maximumImageBodyBytes = maximumBase64Length + 4096;
export const maximumSaveBodyBytes = maximumImageBodyBytes + 2 * 1024 * 1024;
const defaultRevision = 'default';
const defaultSceneVersion = 'default';
const pngType = 'image/png';
const jpegType = 'image/jpeg';
const webpType = 'image/webp';
const extensions = new Map([[pngType, 'png'], [jpegType, 'jpg'], [webpType, 'webp']]);
const colorChannels = new Map([[0, 1], [2, 3], [3, 1], [4, 2], [6, 4]]);

function validImageSize({ width, height }) {
  return width > 0 && height > 0 && width <= maximumImageSide && height <= maximumImageSide
    && width * height <= maximumImageArea;
}

export function readCalibration(value) {
  if (!value || Array.isArray(value)) return null;
  const { x, y, width, height } = value;
  const calibration = { x, y, width, height };
  return isValidCalibration(calibration) ? calibration : null;
}

function sameCalibration(first, second) {
  return first.x === second.x && first.y === second.y
    && first.width === second.width && first.height === second.height;
}

function readPosition(value) {
  if (!value || Array.isArray(value)) return null;
  const { x, y } = value;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function readGridReset(value) {
  const position = readPosition(value);
  return position && Number.isFinite(value.scale) && value.scale > 0 ? { ...position, scale: value.scale } : null;
}

export function readEditorGeometry(command, previous, calibration, background) {
  if (command.backgroundReset !== undefined) return null;
  const previousGrid = previous.gridReset ?? initialGrid;
  const gridReset = command.gridReset === undefined ? previousGrid : readGridReset(command.gridReset);
  const backgroundReset = background
    ? calibrationInInitialGrid(placeBackground(previous.calibration, background.pixels, previousGrid), previousGrid)
    : previous.backgroundReset;
  return gridReset && isValidEditorGeometry(calibration, gridReset, backgroundReset)
    ? { gridReset, backgroundReset }
    : null;
}

export function readAlignment(value, pixels) {
  if (!value || Array.isArray(value)) return null;
  const first = readPosition(value.first);
  const second = readPosition(value.second);
  const alignment = { first, second };
  return first && second && isValidCellAlignment(alignment, pixels) ? alignment : null;
}

export function readSelectedCell(value, gridSize) {
  const position = readPosition(value);
  if (!position) return null;
  const { x, y } = position;
  const { firstIsRight, firstIsBottom } = value;
  // A fixed corner on the grid can leave the opposite side of the cell outside the image.
  const min = Math.round(-maximumOffset / gridSize) * gridSize - gridSize;
  const max = Math.round((maximumOffset + maximumSize) / gridSize) * gridSize;
  if (x % gridSize !== 0 || y % gridSize !== 0 || x < min || x > max || y < min || y > max
    || typeof firstIsRight !== 'boolean' || typeof firstIsBottom !== 'boolean') return null;
  return { x, y, firstIsRight, firstIsBottom };
}

function readLegacyAlignment(value, pixels, gridSize, calibration) {
  const reference = readCalibration(value.reference);
  if (!reference || typeof value.correctProportions !== 'boolean') return null;
  const alignment = readAlignment(value, pixels);
  if (!alignment) return null;
  const expected = calibrationFromCell(alignment.first, alignment.second, pixels, gridSize, reference, value.correctProportions);
  return expected && sameCalibration(calibration, expected) ? alignment : null;
}

function orientPngPoint({ x, y }, { width, height }, orientation) {
  const displayX = [2, 3, 7, 8].includes(orientation) ? width - x : x;
  const displayY = [3, 4, 6, 7].includes(orientation) ? height - y : y;
  return orientation >= 5 ? { x: displayY, y: displayX } : { x: displayX, y: displayY };
}

function pngPasses(header) {
  const { width, height, bitsPerPixel, interlace } = header;
  const passes = interlace === 0
    ? [[0, 0, 1, 1]]
    : [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
  return passes.map(([x, y, stepX, stepY]) => ({
    columns: Math.ceil((width - x) / stepX),
    rows: Math.ceil((height - y) / stepY),
  })).filter(({ columns, rows }) => columns > 0 && rows > 0).map(({ columns, rows }) => ({
    rowBytes: Math.ceil(columns * bitsPerPixel / 8) + 1,
    rows,
  }));
}

function readPngHeader(data) {
  if (data.length !== 13) return null;
  const width = data.readUInt32BE();
  const height = data.readUInt32BE(4);
  const [bitDepth, color, compression, filter, interlace] = data.subarray(8);
  const bitDepths = color === 3 ? [1, 2, 4, 8] : color === 0 ? [1, 2, 4, 8, 16] : [8, 16];
  if (!validImageSize({ width, height })
    || !colorChannels.has(color) || !bitDepths.includes(bitDepth) || compression !== 0 || filter !== 0 || interlace > 1) {
    return null;
  }
  return { width, height, color, bitDepth, interlace, bitsPerPixel: colorChannels.get(color) * bitDepth };
}

function hasPngPixels(header, chunks) {
  const passes = pngPasses(header);
  const expectedSize = passes.reduce((size, { rowBytes, rows }) => size + rowBytes * rows, 0);
  const compressed = Buffer.concat(chunks);
  let pixels;
  try {
    const { buffer, engine } = inflateSync(compressed, { maxOutputLength: expectedSize, info: true });
    if (buffer.length !== expectedSize || engine.bytesWritten !== compressed.length) return false;
    pixels = buffer;
  } catch {
    return false;
  }

  let offset = 0;
  for (const { rowBytes, rows } of passes) {
    for (let row = 0; row < rows; row += 1) {
      if (pixels[offset] > 4) return false;
      offset += rowBytes;
    }
  }
  return true;
}

function readPngSize(image) {
  let header;
  let hasPalette = false;
  let hasExif = false;
  let endedImageData = false;
  const imageData = [];

  for (let offset = pngSignature.length; offset + 12 <= image.length;) {
    const size = image.readUInt32BE(offset);
    const end = offset + size + 12;
    if (end > image.length) return null;
    const type = image.toString('latin1', offset + 4, offset + 8);
    const data = image.subarray(offset + 8, end - 4);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)
      || crc32(image.subarray(offset + 4, end - 4)) !== image.readUInt32BE(end - 4)) return null;

    if (!header) {
      if (type !== 'IHDR') return null;
      header = readPngHeader(data);
      if (!header) return null;
    } else if (type === 'PLTE') {
      const entries = size / 3;
      if (hasPalette || imageData.length > 0 || size % 3 !== 0 || entries === 0 || entries > 256
        || header.color === 0 || header.color === 4 || (header.color === 3 && entries > 2 ** header.bitDepth)) return null;
      hasPalette = true;
    } else if (type === 'IDAT') {
      if (endedImageData || (header.color === 3 && !hasPalette)) return null;
      imageData.push(data);
    } else if (type === 'IEND') {
      if (size !== 0 || end !== image.length || imageData.length === 0 || !hasPngPixels(header, imageData)) return null;
      return { pixels: { width: header.width, height: header.height }, hasExif };
    } else {
      if (type[0] === type[0].toUpperCase()) return null;
      hasExif ||= type === 'eXIf';
      endedImageData ||= imageData.length > 0;
    }
    offset = end;
  }
  return null;
}

function imageType(image) {
  if (image.subarray(0, pngSignature.length).equals(pngSignature)) return pngType;
  if (image.subarray(0, jpegSignature.length).equals(jpegSignature)) return jpegType;
  if (image.toString('latin1', 0, 4) === 'RIFF' && image.toString('latin1', 8, 12) === 'WEBP') return webpType;
}

function checkWebpContainer(image) {
  if (image.readUInt32LE(4) !== image.length - 8) return 'Повреждённое изображение WebP';
  for (let offset = 12; offset < image.length;) {
    if (offset + 8 > image.length) return 'Повреждённое изображение WebP';
    const type = image.toString('latin1', offset, offset + 4);
    const size = image.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (end > image.length) return 'Повреждённое изображение WebP';
    // Even a single frame in an animation container is outside static WebP.
    if (type === 'ANIM' || type === 'ANMF' || (type === 'VP8X' && size > 0 && (image[offset + 8] & 0x02))) {
      return 'Анимированный WebP пока не поддерживается';
    }
    offset = end;
  }
}

async function inspectBackground(image) {
  const contentType = imageType(image);
  if (!contentType) return { error: 'Поддерживаются только PNG, JPEG и статичный WebP' };
  if (contentType === webpType) {
    const error = checkWebpContainer(image);
    if (error) return { error };
  }

  const damaged = { error: 'Повреждённое изображение' };
  const png = contentType === pngType ? readPngSize(image) : undefined;
  if (png === null) return damaged;
  if (png && !png.hasExif) return { image, pixels: png.pixels, contentType };
  try {
    const decoder = sharp(image, { failOn: 'warning', limitInputPixels: maximumImageArea });
    const metadata = await decoder.metadata();
    // Background points use the browser's displayed pixel coordinates after EXIF orientation.
    const pixels = metadata.autoOrient;
    if (!validImageSize(pixels)) {
      return { error: 'Допускается до 8192 пикселей на сторону и до 16 777 216 пикселей всего' };
    }
    if (contentType === webpType && metadata.pages > 1) {
      return { error: 'Анимированный WebP пока не поддерживается' };
    }
    if (!png) await decoder.raw().toBuffer();
    return { image, pixels, contentType, legacyPng: png && { pixels: png.pixels, orientation: metadata.orientation } };
  } catch {
    return png ? { image, pixels: png.pixels, contentType } : damaged;
  }
}

export async function readBackgroundUpload(upload) {
  const base64 = upload?.base64;
  if (typeof base64 !== 'string') return { error: 'Некорректные данные изображения' };
  const sizeError = { error: 'Размер файла должен быть от 1 байта до 12 МиБ' };
  if (base64.length === 0 || base64.length > maximumBase64Length) return sizeError;
  const image = Buffer.from(base64, 'base64');
  if (image.length > maximumImageBytes) return sizeError;
  if (image.toString('base64') !== base64) return { error: 'Некорректные данные изображения' };
  return inspectBackground(image);
}

function isRevisionId(value) {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

async function loadBackground(path, contentType) {
  const image = await readFile(path);
  const background = await inspectBackground(image);
  if (background.contentType !== contentType) throw new Error('Invalid saved scene background');
  return background;
}

export async function loadSceneMap(directory, defaultFile, defaultBounds, gridSize) {
  let metadata;
  try {
    metadata = await readFile(join(directory, 'scene-map.json'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const { minX, minY, maxX, maxY } = defaultBounds;
    const calibration = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    const markup = emptySceneMarkup();
    return {
      revision: defaultRevision,
      sceneVersion: defaultSceneVersion,
      calibration,
      bounds: defaultBounds,
      gridReset: initialGrid,
      backgroundReset: calibration,
      markup,
      artwork: sceneMarkupArtwork(markup),
      ...await loadBackground(defaultFile, pngType),
    };
  }

  const {
    calibration: storedCalibration, revision, bounds: storedBounds, alignment: storedAlignment,
    selectedCell: storedCell, contentType: storedType, gridReset: storedGrid, backgroundReset: storedBackgroundReset,
    sceneVersion: storedSceneVersion, markup: storedMarkup,
  } = JSON.parse(metadata);
  const contentType = storedType === undefined ? pngType : storedType;
  const calibration = readCalibration(storedCalibration);
  if (!calibration || !extensions.has(contentType)
    || (revision === defaultRevision ? contentType !== pngType : !isRevisionId(revision))
    || (storedSceneVersion !== undefined && !isRevisionId(storedSceneVersion))) {
    throw new Error('Invalid saved scene map');
  }
  const gridReset = storedGrid === undefined ? initialGrid : readGridReset(storedGrid);
  const backgroundReset = storedBackgroundReset === undefined ? undefined : readCalibration(storedBackgroundReset);
  if (!gridReset || backgroundReset === null || !isValidEditorGeometry(calibration, gridReset, backgroundReset)) {
    throw new Error('Invalid saved scene reset geometry');
  }
  const requiredBounds = expandBounds(defaultBounds, calibration);
  // Maps saved before scene boundaries were recorded can extend beyond the initial area.
  const bounds = storedBounds === undefined ? requiredBounds : readBounds(storedBounds, requiredBounds);
  if (!bounds) throw new Error('Invalid saved scene bounds');
  const markup = storedMarkup === undefined ? emptySceneMarkup() : readSceneMarkup(storedMarkup, bounds);
  if (!markup || markup.items.some(({ name }) => name === undefined)
    || new Set(markup.items.map(({ name }) => name.toLowerCase())).size !== markup.items.length) {
    throw new Error('Invalid saved scene markup');
  }
  const sceneVersion = storedSceneVersion ?? defaultSceneVersion;
  const background = await loadBackground(revision === defaultRevision
    ? defaultFile
    : join(directory, `${revision}.${extensions.get(contentType)}`), contentType);
  const { legacyPng, ...savedBackground } = background;
  let selectedCell;
  if (storedCell !== undefined) {
    selectedCell = readSelectedCell(storedCell, gridSize);
    if (!selectedCell) throw new Error('Invalid saved scene cell');
  } else if (storedAlignment !== undefined) {
    let alignment;
    if (storedAlignment?.reference !== undefined || storedAlignment?.correctProportions !== undefined) {
      if (storedType === undefined && legacyPng) {
        // Before the MIME type was recorded, PNG points were saved in IHDR coordinates.
        const { pixels, orientation } = legacyPng;
        const saved = readLegacyAlignment(storedAlignment, pixels, gridSize, calibration);
        if (saved) {
          alignment = {
            first: orientPngPoint(saved.first, pixels, orientation),
            second: orientPngPoint(saved.second, pixels, orientation),
          };
        }
      }
      alignment ??= readLegacyAlignment(storedAlignment, background.pixels, gridSize, calibration);
    } else {
      alignment = readAlignment(storedAlignment, background.pixels);
    }
    if (!alignment) throw new Error('Invalid saved scene alignment');
    selectedCell = selectedCellFromAlignment(alignment, calibration, background.pixels, gridSize);
  }
  return {
    revision, sceneVersion, calibration, bounds, selectedCell, gridReset, backgroundReset,
    markup, artwork: sceneMarkupArtwork(markup), ...savedBackground,
  };
}

function readBounds(value, required) {
  if (!value || Array.isArray(value)) return null;
  const { minX, minY, maxX, maxY } = value;
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
  if (!Number.isFinite(maxX - minX) || !Number.isFinite(maxY - minY)
    || minX > required.minX || minY > required.minY || maxX < required.maxX || maxY < required.maxY) {
    return null;
  }
  return { minX, minY, maxX, maxY };
}

export async function saveSceneMap(
  directory, previous, calibration, selectedCell, background, geometry, markup = previous.markup ?? emptySceneMarkup(),
) {
  const resets = geometry ?? readEditorGeometry({}, previous, calibration, background);
  if (!resets) throw new Error('Invalid scene reset geometry');
  const revision = background ? randomUUID() : previous.revision;
  const sceneVersion = randomUUID();
  const bounds = expandBounds(previous.bounds, calibration);
  const { image, pixels, contentType } = background ?? previous;
  const metadata = { revision, sceneVersion, calibration, bounds, selectedCell, contentType, ...resets, markup };
  const artwork = sceneMarkupArtwork(markup);
  const imagePath = join(directory, `${revision}.${extensions.get(contentType)}`);
  const metadataPath = join(directory, 'scene-map.json');
  const temporaryMetadata = join(directory, `${randomUUID()}.tmp`);
  const created = [];
  async function writeNew(path, data) {
    const file = await open(path, 'wx');
    created.push(path);
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  await mkdir(directory, { recursive: true });
  try {
    if (background) await writeNew(imagePath, image);
    await writeNew(temporaryMetadata, JSON.stringify(metadata));
    // The metadata rename commits the scene geometry and the reference to the complete image.
    await rename(temporaryMetadata, metadataPath);
  } catch (error) {
    await Promise.allSettled(created.map((path) => rm(path, { force: true })));
    throw error;
  }

  if (background && previous.revision !== defaultRevision) {
    rm(join(directory, `${previous.revision}.${extensions.get(previous.contentType)}`), { force: true }).catch((error) => {
      console.error('Could not remove the previous scene background:', error);
    });
  }
  return { ...metadata, image, pixels, artwork };
}
