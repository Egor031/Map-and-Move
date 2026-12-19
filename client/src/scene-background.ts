import type { Size } from '../../shared/scene-geometry.js';

const maximumFileSize = 12 * 1024 * 1024;
export const backgroundFileTypes = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp';

export type ImageUpload = { base64: string };
export type CheckedBackground = { image: ImageUpload; blob: Blob; pixels: Size };
export type EditorTarget = { sceneId: string } | { draftId: string };
type Inspection = { ok: true; pixels: Size; contentType: string } | { ok: false; error: string };

export function backgroundFileError(file: File) {
  if (file.size === 0 || file.size > maximumFileSize) {
    return 'Размер файла должен быть от 1 байта до 12 МиБ';
  }
}

function readImage(file: File) {
  return new Promise<ImageUpload>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result);
      resolve({ base64: data.slice(data.indexOf(',') + 1) });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export async function inspectBackground(file: File, target: EditorTarget, signal: AbortSignal): Promise<CheckedBackground> {
  let image;
  let result: Inspection;
  try {
    image = await readImage(file);
    signal.throwIfAborted();
    const response = await fetch('/api/scene/background/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      body: JSON.stringify({ ...target, image }),
    });
    result = await response.json();
  } catch {
    signal.throwIfAborted();
    throw new Error('Не удалось проверить изображение');
  }
  signal.throwIfAborted();
  if (!result.ok) throw new Error(result.error || 'Хост не подтвердил проверку изображения');
  return { image, pixels: result.pixels, blob: file.slice(0, file.size, result.contentType) };
}
