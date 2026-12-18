import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import {
  calibrationFromCell, expandBounds, initialCalibration, type Calibration, type CellAlignmentInput,
  type Position, type Size,
} from '../../shared/scene-geometry.js';
import { SceneMap, type GridPreview, type Scene } from './scene-map';

const maximumFileSize = 12 * 1024 * 1024;
const maximumImageSide = 8192;
const maximumImageArea = 16 * 1024 * 1024;
const displayNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

type Upload = { file: File; url: string };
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
  onSave: (calibration: Calibration, baseRevision: string, alignment?: CellAlignmentInput, image?: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<CornerDrag | null>(null);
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
  const [loaded, setLoaded] = useState<LoadedImage>();

  useEffect(() => {
    if (upload) return () => URL.revokeObjectURL(upload.url);
  }, [upload]);

  const url = upload?.url ?? background.url;
  const image = loaded?.url === url ? loaded : undefined;
  const imageTooLarge = upload && image && (
    image.width > maximumImageSide || image.height > maximumImageSide || image.width * image.height > maximumImageArea
  );
  const saved = background.calibration;
  const base = upload && image && !imageTooLarge ? initialCalibration(saved, image) : saved;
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
  const canEdit = !busy && image !== undefined && !imageTooLarge && !fileError;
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

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    resetSelection();

    if (file.type !== 'image/png' && !/\.png$/i.test(file.name)) {
      setUpload(undefined);
      setAlignment(background.alignment);
      setFileError('Выберите изображение в формате PNG');
    } else if (file.size === 0 || file.size > maximumFileSize) {
      setUpload(undefined);
      setAlignment(background.alignment);
      setFileError('Размер PNG должен быть от 1 байта до 12 МиБ');
    } else {
      setUpload({ file, url: URL.createObjectURL(file) });
      setAlignment(undefined);
      setFileError(undefined);
    }
  }

  function keepBackground() {
    if (input.current) input.current.value = '';
    resetSelection();
    setUpload(undefined);
    setAlignment(background.alignment);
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
          onImageLoad={(width, height) => setLoaded({ url, width, height })}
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
            onSave(calibration, background.revision, fitting, upload?.file);
          }
        }}>
          <fieldset disabled={busy}>
            <legend>Фон и сетка</legend>
            <label className="background-field">
              <span>Фон (PNG)</span>
              <input ref={input} type="file" accept=".png,image/png" onChange={chooseFile} />
            </label>
            {(upload || fileError) && (
              <button type="button" className="secondary-button" onClick={keepBackground}>
                Оставить прежний фон
              </button>
            )}
            {fileError && <p className="command-error" role="alert">{fileError}</p>}
            {imageTooLarge && (
              <p className="command-error" role="alert">Допускается до 8192 пикселей на сторону и до 16 777 216 пикселей всего</p>
            )}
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
            {!upload && background.revision !== scene.backgroundRevision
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
