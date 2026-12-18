import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import {
  calibrationFromCell, expandBounds, initialCalibration, type Calibration, type CellAlignmentInput,
  type Position, type Size,
} from '../../shared/scene-geometry.js';
import { SceneMap, type GridPreview, type Scene } from './scene-map';

const maximumFileSize = 12 * 1024 * 1024;
const displayNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

export type ImageUpload = { base64: string };
type Upload = { image: ImageUpload; url: string; pixels: Size };
type Inspection = { ok: true; pixels: Size; contentType: string } | { ok: false; error: string };
type LoadedImage = Size & { url: string };
type Corner = 'first' | 'second';
type CornerDrag = {
  pointerId: number;
  corner: Corner;
  alignment: CellAlignmentInput;
  clientX: number;
  clientY: number;
  imageRect: DOMRect;
};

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

function pointsMatch(first: Position, second: Position) {
  return first.x === second.x && first.y === second.y;
}

function positionOnImage(event: PointerEvent<HTMLImageElement>, image: Size) {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * image.width / rect.width,
    y: (event.clientY - rect.top) * image.height / rect.height,
  };
}

function gridOnImage(
  placement: Calibration, fitted: Calibration, image: Size, gridSize: number,
  alignment?: CellAlignmentInput, first?: Position,
): GridPreview {
  const previewPerFoot = placement.width / fitted.width;
  const project = ({ x, y }: Position) => ({
    x: placement.x + x * placement.width / image.width,
    y: placement.y + y * placement.height / image.height,
  });
  const firstCorner = alignment?.first ?? first;
  const secondCorner = alignment?.second;
  return {
    origin: { x: placement.x - fitted.x * previewPerFoot, y: placement.y - fitted.y * previewPerFoot },
    step: gridSize * previewPerFoot,
    first: firstCorner && project(firstCorner),
    second: secondCorner && project(secondCorner),
    cell: firstCorner && secondCorner && project({
      x: Math.min(firstCorner.x, secondCorner.x),
      y: Math.min(firstCorner.y, secondCorner.y),
    }),
  };
}

export function SceneEditor({ scene, busy, onClose, onSave }: {
  scene: Scene;
  busy: boolean;
  onClose: () => void;
  onSave: (calibration: Calibration, baseRevision: string, alignment?: CellAlignmentInput, image?: ImageUpload) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<CornerDrag | null>(null);
  const inspection = useRef<AbortController | null>(null);
  const [background] = useState(() => ({
    url: scene.backgroundUrl,
    revision: scene.backgroundRevision,
    calibration: scene.calibration,
    alignment: scene.alignment,
  }));
  const [alignment, setAlignment] = useState<CellAlignmentInput | undefined>(background.alignment);
  const [first, setFirst] = useState<Position>();
  const [tentative, setTentative] = useState<CellAlignmentInput>();
  const [selectionError, setSelectionError] = useState<string>();
  const [upload, setUpload] = useState<Upload>();
  const [fileError, setFileError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [loaded, setLoaded] = useState<LoadedImage>();

  useEffect(() => {
    if (upload) return () => URL.revokeObjectURL(upload.url);
  }, [upload]);
  useEffect(() => () => {
    inspection.current?.abort();
    inspection.current = null;
  }, []);

  const url = upload?.url ?? background.url;
  const image = loaded?.url === url ? loaded : undefined;
  const saved = background.calibration;
  const base = upload ? initialCalibration(saved, upload.pixels) : saved;
  const reference = upload ? base : background.alignment?.reference ?? saved;

  function fit(candidate: CellAlignmentInput | undefined) {
    return candidate && image
      ? calibrationFromCell(candidate.first, candidate.second, image, scene.gridSize, reference, candidate.correctProportions)
      : undefined;
  }

  const calibration = fit(alignment) ?? base;
  const preview = fit(tentative) ?? calibration;
  const savedAlignment = background.alignment;
  const changed = upload || (alignment && (
    !savedAlignment || !pointsMatch(alignment.first, savedAlignment.first)
    || !pointsMatch(alignment.second, savedAlignment.second)
    || alignment.correctProportions !== savedAlignment.correctProportions
  ));
  const previewAlignment = tentative ?? alignment;
  // Keep the image width steady while the draft changes the scene's feet per pixel.
  const previewHeight = !previewAlignment || (!tentative && !changed)
    ? base.height
    : previewAlignment.correctProportions
      ? base.width * (preview.height / preview.width)
      : reference.height * (base.width / reference.width);
  const placement = previewHeight === base.height ? base : { ...base, height: previewHeight };
  const canEdit = !busy && !checking && image !== undefined && !fileError;
  const canSave = canEdit && changed && !first && !drag.current;

  function candidateAt(position: Position) {
    return first && { first, second: position, correctProportions: false };
  }

  function previewSecondCorner(event: PointerEvent<HTMLImageElement>) {
    if (!first || !image) return;
    const candidate = candidateAt(positionOnImage(event, image));
    setTentative(fit(candidate) ? candidate : undefined);
  }

  function selectCorner(event: PointerEvent<HTMLImageElement>) {
    if (!image || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const position = positionOnImage(event, image);
    if (!first) {
      setFirst(position);
      return;
    }

    const candidate = candidateAt(position);
    if (!fit(candidate)) {
      setTentative(undefined);
      setSelectionError('Выберите противоположный угол клетки на изображении');
      return;
    }
    setAlignment(candidate);
    resetSelection();
  }

  function resetSelection() {
    drag.current = null;
    setFirst(undefined);
    setTentative(undefined);
    setSelectionError(undefined);
  }

  function startCornerDrag(event: PointerEvent<HTMLSpanElement>, corner: Corner, imageRect: DOMRect) {
    if (!alignment || drag.current || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId, corner, alignment, imageRect,
      clientX: event.clientX, clientY: event.clientY,
    };
    setTentative(alignment);
    setSelectionError(undefined);
  }

  function dragCandidate(event: PointerEvent<HTMLSpanElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId || !image) return undefined;
    const point = active.alignment[active.corner];
    // Keep using the image's scale at pointer down as correction can resize it in this gesture.
    return {
      ...active.alignment,
      [active.corner]: {
        x: point.x + (event.clientX - active.clientX) * image.width / active.imageRect.width,
        y: point.y + (event.clientY - active.clientY) * image.height / active.imageRect.height,
      },
    };
  }

  function moveCorner(event: PointerEvent<HTMLSpanElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    const candidate = dragCandidate(event);
    setTentative(fit(candidate) ? candidate : undefined);
  }

  function cancelCornerDrag(event: PointerEvent<HTMLSpanElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setTentative(undefined);
  }

  function finishCornerDrag(event: PointerEvent<HTMLSpanElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    const candidate = dragCandidate(event);
    if (fit(candidate)) {
      setAlignment(candidate);
    } else {
      setSelectionError('Угол остался на месте. Перетащите его в противоположный угол клетки на изображении.');
    }
    cancelCornerDrag(event);
  }

  function resetBackground() {
    resetSelection();
    setUpload(undefined);
    setAlignment(background.alignment);
  }

  function rejectBackground(message: string) {
    resetBackground();
    if (input.current) input.current.value = '';
    setFileError(message);
  }

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    inspection.current?.abort();

    if (file.size === 0 || file.size > maximumFileSize) {
      inspection.current = null;
      setChecking(false);
      rejectBackground('Размер файла должен быть от 1 байта до 12 МиБ');
      return;
    }

    const controller = new AbortController();
    inspection.current = controller;
    resetBackground();
    setFileError(undefined);
    setChecking(true);
    try {
      const image = await readImage(file);
      if (controller.signal.aborted) return;
      const response = await fetch('/api/scene/background/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        body: JSON.stringify({ sceneId: scene.id, image }),
      });
      const result: Inspection = await response.json();
      if (controller.signal.aborted) return;
      if (result.ok !== true) {
        rejectBackground(result.error || 'Хост не подтвердил проверку изображения');
        return;
      }

      const blob = file.slice(0, file.size, result.contentType);
      setUpload({ image, url: URL.createObjectURL(blob), pixels: result.pixels });
      setAlignment(undefined);
    } catch {
      if (!controller.signal.aborted) rejectBackground('Не удалось проверить изображение');
    } finally {
      if (inspection.current === controller) {
        inspection.current = null;
        setChecking(false);
      }
    }
  }

  function loadImage(width: number, height: number) {
    if (upload && (width !== upload.pixels.width || height !== upload.pixels.height)) {
      rejectBackground('Размер изображения в браузере отличается от размера, определённого хостом');
      return;
    }
    setLoaded({ url, width, height });
  }

  function keepBackground() {
    inspection.current?.abort();
    inspection.current = null;
    setChecking(false);
    if (input.current) input.current.value = '';
    resetBackground();
    setFileError(undefined);
  }

  return (
    <div className="table-body with-editor">
      <main className="map" aria-label="Предпросмотр карты">
        <SceneMap
          scene={{ ...scene, backgroundUrl: url, calibration: placement, bounds: expandBounds(scene.bounds, placement) }}
          gridPreview={image && gridOnImage(placement, preview, image, scene.gridSize, previewAlignment, first)}
          backgroundInteraction={{
            selection: canEdit && !alignment ? {
              onPointerDown: selectCorner,
              onPointerMove: previewSecondCorner,
              onPointerLeave: () => setTentative(undefined),
            } : undefined,
            corners: canEdit && alignment ? {
              onPointerDown: startCornerDrag,
              onPointerMove: moveCorner,
              onPointerUp: finishCornerDrag,
              onPointerCancel: cancelCornerDrag,
            } : undefined,
          }}
          onImageLoad={loadImage}
          onImageError={upload && (() => rejectBackground('Браузер не смог открыть изображение'))}
        />
      </main>
      <aside className="scene-settings" aria-labelledby="editor-title">
        <h2 id="editor-title">Редактор сцены</h2>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (canSave) {
            const fitting = alignment && {
              first: alignment.first, second: alignment.second, correctProportions: alignment.correctProportions,
            };
            onSave(calibration, background.revision, fitting, upload?.image);
          }
        }}>
          <fieldset disabled={busy}>
            <legend>Фон и сетка</legend>
            <label className="background-field">
              <span>Фон (PNG, JPEG, статичный WebP)</span>
              <input ref={input} type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" onChange={chooseFile} />
            </label>
            {(upload || fileError || checking) && (
              <button type="button" className="secondary-button" onClick={keepBackground}>
                Оставить прежний фон
              </button>
            )}
            {fileError && <p className="command-error" role="alert">{fileError}</p>}
            <label className="calibration-checkbox">
              <input type="checkbox" checked={alignment?.correctProportions ?? false} disabled={!canEdit || !alignment || !!drag.current}
                onChange={(event) => {
                  if (alignment) setAlignment({ ...alignment, correctProportions: event.currentTarget.checked });
                }}
              />
              <span>Исправить пропорции фона по клетке</span>
            </label>
            {canEdit && (
              <p className="calibration-note" role="status">
                {selectionError ?? (alignment
                  ? 'Перетаскивайте маркеры, чтобы уточнить углы клетки'
                  : first ? 'Щёлкните по противоположному углу той же клетки' : 'Щёлкните по первому углу полной клетки')}
              </p>
            )}
            {first && (
              <button type="button" className="secondary-button" onClick={resetSelection}>
                Сбросить первый угол
              </button>
            )}
            <p className="calibration-note">
              Размер фона на сцене — {displayNumber.format(preview.width)} × {displayNumber.format(preview.height)} футов
            </p>
          </fieldset>
          <p className="save-status" role="status">
            {checking ? 'Хост проверяет изображение…'
              : !upload && background.revision !== scene.backgroundRevision
                ? 'Сохранённый фон изменился. Откройте редактор заново для калибровки.'
                : changed || first ? 'Изменения пока видны только в редакторе' : 'Показана сохранённая карта'}
          </p>
          <div className="editor-actions">
            <button type="submit" className="primary-button" disabled={!canSave}>Сохранить</button>
            <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Закрыть редактор</button>
          </div>
        </form>
      </aside>
    </div>
  );
}
