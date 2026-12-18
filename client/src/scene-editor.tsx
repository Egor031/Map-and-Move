import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import {
  expandBounds, fitCalibration, initialCalibration, resizeCalibration,
  type Bounds, type Calibration, type CellAlignment, type Position, type ResizeHandle, type Size,
} from '../../shared/scene-geometry.js';
import { SceneMap, type GridPreview, type Scene } from './scene-map';

const maximumFileSize = 12 * 1024 * 1024;
const displayNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
const viewportPadding = 24;

export type ImageUpload = { base64: string };
type Upload = { image: ImageUpload; url: string; pixels: Size };
type Inspection = { ok: true; pixels: Size; contentType: string } | { ok: false; error: string };
type LoadedImage = Size & { url: string };
type Corner = 'first' | 'second';
type CornerDrag = {
  pointerId: number;
  corner: Corner;
  offset: Position;
};
type BackgroundDrag = {
  pointerId: number;
  handle: ResizeHandle;
  position: Position;
};
type Draft = {
  calibration: Calibration;
  view: Bounds;
  alignment?: CellAlignment;
  cell?: Position;
};

function frameLayout(view: Bounds, bounds: Bounds, viewport: Size) {
  const viewWidth = view.maxX - view.minX;
  const viewHeight = view.maxY - view.minY;
  const scale = Math.min(
    Math.max(1, viewport.width - 2 * viewportPadding) / viewWidth,
    Math.max(1, viewport.height - 2 * viewportPadding) / viewHeight,
  );
  const x = (viewport.width - viewWidth * scale) / 2 + (bounds.minX - view.minX) * scale;
  const y = (viewport.height - viewHeight * scale) / 2 + (bounds.minY - view.minY) * scale;
  const width = (bounds.maxX - bounds.minX) * scale;
  const height = (bounds.maxY - bounds.minY) * scale;
  const extraLeft = Math.max(0, Math.ceil(viewportPadding - x));
  const extraTop = Math.max(0, Math.ceil(viewportPadding - y));
  const left = x + extraLeft;
  const top = y + extraTop;
  return {
    frame: { left, top, width, height },
    canvas: {
      width: Math.max(viewport.width + extraLeft, left + width + viewportPadding),
      height: Math.max(viewport.height + extraTop, top + height + viewportPadding),
    },
    extraLeft,
    extraTop,
  };
}

function pointOnImage(event: PointerEvent, rect: DOMRect, image: Size) {
  return {
    x: (event.clientX - rect.left) * image.width / rect.width,
    y: (event.clientY - rect.top) * image.height / rect.height,
  };
}

function pointOnScene({ x, y }: Position, calibration: Calibration, image: Size) {
  return {
    x: calibration.x + x * calibration.width / image.width,
    y: calibration.y + y * calibration.height / image.height,
  };
}

function selectedCell(alignment: CellAlignment, calibration: Calibration, image: Size, gridSize: number) {
  const topLeft = pointOnScene({
    x: Math.min(alignment.first.x, alignment.second.x),
    y: Math.min(alignment.first.y, alignment.second.y),
  }, calibration, image);
  return {
    x: Math.round(topLeft.x / gridSize) * gridSize,
    y: Math.round(topLeft.y / gridSize) * gridSize,
  };
}

function viewAfterFit(view: Bounds, current: Calibration, fitted: Calibration): Bounds {
  // Change the camera with the fit so the picture stays still while the grid moves.
  const scale = fitted.width / current.width;
  return {
    minX: fitted.x + (view.minX - current.x) * scale,
    minY: fitted.y + (view.minY - current.y) * scale,
    maxX: fitted.x + (view.maxX - current.x) * scale,
    maxY: fitted.y + (view.maxY - current.y) * scale,
  };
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

function pointsMatch(first: Position, second: Position) {
  return first.x === second.x && first.y === second.y;
}

export function SceneEditor({ scene, busy, onClose, onSave }: {
  scene: Scene;
  busy: boolean;
  onClose: () => void;
  onSave: (calibration: Calibration, baseRevision: string, alignment?: CellAlignment, image?: ImageUpload) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<CornerDrag | null>(null);
  const resizeDrag = useRef<BackgroundDrag | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const scroll = useRef({ left: 0, top: 0, extraLeft: 0, extraTop: 0 });
  const inspection = useRef<AbortController | null>(null);
  const [background] = useState(() => ({
    url: scene.backgroundUrl,
    revision: scene.backgroundRevision,
    calibration: scene.calibration,
    alignment: scene.alignment,
    view: scene.bounds,
  }));
  const [draft, setDraft] = useState<Draft>(background);
  const [resizePreview, setResizePreview] = useState<Calibration>();
  const [viewportSize, setViewportSize] = useState<Size>({ width: 0, height: 0 });
  const [first, setFirst] = useState<Position>();
  const [tentative, setTentative] = useState<Draft>();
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
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setViewportSize({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  const url = upload?.url ?? background.url;
  const image = loaded?.url === url ? loaded : undefined;
  const { alignment, calibration } = draft;
  const preview = resizePreview ?? tentative?.calibration ?? calibration;
  const view = tentative?.view ?? draft.view;
  const bounds = expandBounds(scene.bounds, preview);
  const layout = frameLayout(view, bounds, viewportSize);
  const { extraLeft, extraTop } = layout;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    // Include space for newly reachable coordinates without moving the visible grid.
    const previous = scroll.current;
    element.scrollLeft = previous.left + extraLeft - previous.extraLeft;
    element.scrollTop = previous.top + extraTop - previous.extraTop;
    scroll.current = { left: element.scrollLeft, top: element.scrollTop, extraLeft, extraTop };
  }, [extraLeft, extraTop]);

  useEffect(() => {
    function cancelGesture(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (resizeDrag.current) {
        resizeDrag.current = null;
        setResizePreview(undefined);
      }
    }

    window.addEventListener('keydown', cancelGesture);
    return () => window.removeEventListener('keydown', cancelGesture);
  }, []);

  const savedAlignment = background.alignment;
  const saved = background.calibration;
  const changed = upload || calibration.x !== saved.x || calibration.y !== saved.y
    || calibration.width !== saved.width || calibration.height !== saved.height || (alignment && (
    !savedAlignment || !pointsMatch(alignment.first, savedAlignment.first)
    || !pointsMatch(alignment.second, savedAlignment.second)
  ));
  const previewAlignment = tentative?.alignment ?? alignment;
  const firstCorner = previewAlignment?.first ?? first;
  const secondCorner = previewAlignment?.second;
  const cell = draft.cell ?? (!upload && image && savedAlignment
    ? selectedCell(savedAlignment, saved, image, scene.gridSize) : undefined);
  const gridPreview: GridPreview | undefined = image && {
    first: firstCorner && pointOnScene(firstCorner, preview, image),
    second: secondCorner && pointOnScene(secondCorner, preview, image),
    cell: tentative?.cell ?? cell,
  };
  const canEdit = !busy && !checking && image !== undefined && !fileError;
  const canSave = canEdit && changed && !first && !drag.current && !resizeDrag.current;

  function fit(candidate: CellAlignment | undefined): Draft | undefined {
    if (!candidate || !image) return;
    const fitted = fitCalibration(candidate, image, scene.gridSize, calibration);
    if (!fitted) return;
    return {
      alignment: candidate,
      calibration: fitted,
      view: viewAfterFit(draft.view, calibration, fitted),
      cell: selectedCell(candidate, fitted, image, scene.gridSize),
    };
  }

  function previewSecondCorner(event: PointerEvent<HTMLImageElement>) {
    if (!first || !image || resizeDrag.current) return;
    const second = pointOnImage(event, event.currentTarget.getBoundingClientRect(), image);
    setTentative(fit({ first, second }));
  }

  function selectCorner(event: PointerEvent<HTMLImageElement>) {
    if (!image || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const position = pointOnImage(event, event.currentTarget.getBoundingClientRect(), image);
    if (!first) {
      setFirst(position);
      return;
    }

    const next = fit({ first, second: position });
    if (!next) {
      setTentative(undefined);
      setSelectionError('Выберите противоположный угол клетки на изображении');
      return;
    }
    setDraft(next);
    resetSelection();
  }

  function resetSelection() {
    drag.current = null;
    resizeDrag.current = null;
    setFirst(undefined);
    setTentative(undefined);
    setResizePreview(undefined);
    setSelectionError(undefined);
  }

  function startCornerDrag(event: PointerEvent<HTMLSpanElement>, corner: Corner, imageRect: DOMRect) {
    if (!alignment || !image || drag.current || resizeDrag.current || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointOnImage(event, imageRect, image);
    drag.current = {
      pointerId: event.pointerId, corner,
      offset: { x: alignment[corner].x - point.x, y: alignment[corner].y - point.y },
    };
    setTentative(draft);
    setSelectionError(undefined);
  }

  function dragCandidate(event: PointerEvent<HTMLSpanElement>, imageRect: DOMRect) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId || !image || !alignment) return undefined;
    const point = pointOnImage(event, imageRect, image);
    return {
      ...alignment,
      [active.corner]: { x: point.x + active.offset.x, y: point.y + active.offset.y },
    };
  }

  function moveCorner(event: PointerEvent<HTMLSpanElement>, imageRect: DOMRect) {
    if (drag.current?.pointerId !== event.pointerId) return;
    setTentative(fit(dragCandidate(event, imageRect)));
  }

  function cancelCornerDrag(event: PointerEvent<HTMLSpanElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setTentative(undefined);
  }

  function finishCornerDrag(event: PointerEvent<HTMLSpanElement>, imageRect: DOMRect) {
    if (drag.current?.pointerId !== event.pointerId) return;
    const candidate = dragCandidate(event, imageRect);
    const next = candidate && alignment && pointsMatch(candidate.first, alignment.first)
      && pointsMatch(candidate.second, alignment.second) ? draft : fit(candidate);
    if (next) {
      setDraft(next);
    } else {
      setSelectionError('Угол остался на месте. Перетащите его в противоположный угол клетки на изображении.');
    }
    cancelCornerDrag(event);
  }

  function startResize(event: PointerEvent<HTMLSpanElement>, handle: ResizeHandle, position: Position) {
    if (drag.current || resizeDrag.current || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeDrag.current = { pointerId: event.pointerId, handle, position };
    setTentative(undefined);
    setResizePreview(calibration);
  }

  function resizedAt(event: PointerEvent<HTMLSpanElement>, position: Position) {
    const active = resizeDrag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    return resizeCalibration(calibration, active.handle, {
      x: position.x - active.position.x,
      y: position.y - active.position.y,
    });
  }

  function cancelResize(event: PointerEvent<HTMLSpanElement>) {
    if (resizeDrag.current?.pointerId !== event.pointerId) return;
    resizeDrag.current = null;
    setResizePreview(undefined);
  }

  function resetBackground() {
    resetSelection();
    setUpload(undefined);
    setDraft(background);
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
      setDraft({ calibration: initialCalibration(saved, result.pixels), view: background.view });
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
      <main className="map editor-map" aria-label="Предпросмотр карты">
        <div className="editor-viewport" ref={viewport} tabIndex={0} onScroll={({ currentTarget }) => {
          scroll.current.left = currentTarget.scrollLeft;
          scroll.current.top = currentTarget.scrollTop;
        }}>
          <div className="editor-canvas" style={layout.canvas}>
            <SceneMap
              scene={{ ...scene, backgroundUrl: url, calibration: preview, bounds }}
              frameStyle={layout.frame}
              gridPreview={gridPreview}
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
                resize: canEdit ? {
                  onPointerDown: startResize,
                  onPointerMove: (event, position) => {
                    const resized = resizedAt(event, position);
                    if (resized) setResizePreview(resized);
                  },
                  onPointerUp: (event, position) => {
                    const resized = resizedAt(event, position);
                    if (resized) setDraft({ ...draft, calibration: resized });
                    cancelResize(event);
                  },
                  onPointerCancel: cancelResize,
                } : undefined,
              }}
              onImageLoad={loadImage}
              onImageError={upload && (() => rejectBackground('Браузер не смог открыть изображение'))}
            />
          </div>
        </div>
      </main>
      <aside className="scene-settings" aria-labelledby="editor-title">
        <h2 id="editor-title">Редактор сцены</h2>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (canSave) {
            onSave(calibration, background.revision, alignment, upload?.image);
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
            {canEdit && (
              <p className="calibration-note" role="status">
                {selectionError ?? (alignment
                  ? 'Перетаскивайте маркеры, чтобы уточнить углы клетки'
                  : first ? 'Щёлкните по противоположному углу той же клетки' : 'Щёлкните по первому углу полной клетки')}
              </p>
            )}
            {canEdit && <p className="calibration-note">Тяните за ручки рамки, чтобы растянуть фон</p>}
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
