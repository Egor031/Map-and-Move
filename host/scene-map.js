import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { calibrationFromCell, expandBounds, isValidCalibration } from '../shared/scene-geometry.js';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maximumImageBytes = 12 * 1024 * 1024;
const maximumBase64Length = Math.ceil(maximumImageBytes / 3) * 4;
export const maximumSaveBodyBytes = maximumBase64Length + 4096;
const defaultRevision = 'default';
const colorChannels = new Map([[0, 1], [2, 3], [3, 1], [4, 2], [6, 4]]);

export function readCalibration(value) {
  if (!value || Array.isArray(value)) return null;
  const { x, y, width, height } = value;
  const calibration = { x, y, width, height };
  return isValidCalibration(calibration) ? calibration : null;
}

export function sameCalibration(first, second) {
  return first.x === second.x && first.y === second.y
    && first.width === second.width && first.height === second.height;
}

function readPosition(value) {
  if (!value || Array.isArray(value)) return null;
  const { x, y } = value;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export function readAlignment(value, pixels, gridSize, reference, calibration) {
  if (!value || Array.isArray(value) || typeof value.correctProportions !== 'boolean') return null;
  const first = readPosition(value.first);
  const second = readPosition(value.second);
  if (!first || !second) return null;
  const { correctProportions } = value;
  const expected = calibrationFromCell(first, second, pixels, gridSize, reference, correctProportions);
  if (!expected || !sameCalibration(calibration, expected)) return null;
  return { first, second, correctProportions, reference };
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
  if (width === 0 || height === 0 || width > 8192 || height > 8192 || width * height > 16 * 1024 * 1024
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
  if (!image.subarray(0, pngSignature.length).equals(pngSignature)) return null;
  let header;
  let hasPalette = false;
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
      return { width: header.width, height: header.height };
    } else {
      if (type[0] === type[0].toUpperCase()) return null;
      endedImageData ||= imageData.length > 0;
    }
    offset = end;
  }
  return null;
}

export function readBackgroundUpload(upload) {
  const base64 = upload?.base64;
  if (typeof base64 !== 'string' || base64.length > maximumBase64Length) return null;
  const image = Buffer.from(base64, 'base64');
  if (image.length > maximumImageBytes || image.toString('base64') !== base64) return null;
  const pixels = readPngSize(image);
  return pixels ? { image, pixels } : null;
}

function isBackgroundRevision(value) {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

async function loadBackground(path) {
  const image = await readFile(path);
  const pixels = readPngSize(image);
  if (!pixels) throw new Error('Invalid saved scene background');
  return { image, pixels };
}

export async function loadSceneMap(directory, defaultFile, defaultBounds, gridSize) {
  let metadata;
  try {
    metadata = await readFile(join(directory, 'scene-map.json'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const { minX, minY, maxX, maxY } = defaultBounds;
    return {
      revision: defaultRevision,
      calibration: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
      bounds: defaultBounds,
      ...await loadBackground(defaultFile),
    };
  }

  const { calibration: storedCalibration, revision, bounds: storedBounds, alignment: storedAlignment } = JSON.parse(metadata);
  const calibration = readCalibration(storedCalibration);
  if (!calibration || (revision !== defaultRevision && !isBackgroundRevision(revision))) {
    throw new Error('Invalid saved scene map');
  }
  const requiredBounds = expandBounds(defaultBounds, calibration);
  // Maps saved before scene boundaries were recorded can extend beyond the initial area.
  const bounds = storedBounds === undefined ? requiredBounds : readBounds(storedBounds, requiredBounds);
  if (!bounds) throw new Error('Invalid saved scene bounds');
  const background = await loadBackground(revision === defaultRevision ? defaultFile : join(directory, `${revision}.png`));
  let alignment;
  if (storedAlignment !== undefined) {
    const reference = readCalibration(storedAlignment?.reference);
    alignment = reference && readAlignment(storedAlignment, background.pixels, gridSize, reference, calibration);
    if (!alignment) throw new Error('Invalid saved scene alignment');
  }
  return { revision, calibration, bounds, alignment, ...background };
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

export async function saveSceneMap(directory, previous, calibration, alignment, background) {
  const revision = background ? randomUUID() : previous.revision;
  const bounds = expandBounds(previous.bounds, calibration);
  const imagePath = join(directory, `${revision}.png`);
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
    if (background) await writeNew(imagePath, background.image);
    await writeNew(temporaryMetadata, JSON.stringify({ revision, calibration, bounds, alignment }));
    // The metadata rename commits the scene geometry and the reference to the complete image.
    await rename(temporaryMetadata, metadataPath);
  } catch (error) {
    await Promise.allSettled(created.map((path) => rm(path, { force: true })));
    throw error;
  }

  if (background && previous.revision !== defaultRevision) {
    rm(join(directory, `${previous.revision}.png`), { force: true }).catch((error) => {
      console.error('Could not remove the previous scene background:', error);
    });
  }
  const { image, pixels } = background ?? previous;
  return { revision, calibration, bounds, alignment, image, pixels };
}
