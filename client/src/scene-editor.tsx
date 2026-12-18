import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import {
  calibrationInInitialGrid, expandBounds, fitCalibration, gridAfterFit, gridDragTransform, initialGrid, isValidEditorGeometry,
  placeBackground, resetBackgroundCalibration, resizeCalibration, selectedCellFromAlignment, transformCalibration,
  type Bounds, type Calibration, type CellAlignment, type GridTransform, type Position, type ResizeHandle,
  type SelectedCell, type Size,
} from '../../shared/scene-geometry.js';
import type { SceneMarkup } from '../../shared/scene-markup.js';
import { SceneMap, type GridPreview, type Scene } from './scene-map';
import { useMarkupEditor, type MarkupTool } from './scene-markup-editor';

const maximumFileSize = 12 * 1024 * 1024;
const displayNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
const viewportPadding = 24;

export type ImageUpload = { base64: string };
type Upload = { image: ImageUpload; url: string; pixels: Size };
type Inspection = { ok: true; pixels: Size; contentType: string } | { ok: false; error: string };
type LoadedImage = Size & { url: string };
type GridDrag = {
  pointerId: number;
  handle: ResizeHandle;
  start: Position;
  feetPerPixel: number;
};
type BackgroundDrag = {
  pointerId: number;
  handle: ResizeHandle;
  position: Position;
};
type Draft = {
  calibration: Calibration;
  view: Bounds;
  gridReset: GridTransform;
  backgroundReset?: Calibration;
  cell?: SelectedCell;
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

function pointOnImage({ x, y }: Position, rect: DOMRect, image: Size) {
  return {
    x: (x - rect.left) * image.width / rect.width,
    y: (y - rect.top) * image.height / rect.height,
  };
}

function pointOnScene({ x, y }: Position, calibration: Calibration, image: Size) {
  return {
    x: calibration.x + x * calibration.width / image.width,
    y: calibration.y + y * calibration.height / image.height,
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

export type SceneSave = {
  calibration: Calibration;
  baseRevision: string;
  baseSceneVersion: string;
  markup: SceneMarkup;
  gridReset: GridTransform;
  selectedCell?: SelectedCell;
  image?: ImageUpload;
};

export type EditableScene = Scene & { sceneVersion: string; markup: SceneMarkup };

export function SceneEditor({ scene, busy, onClose, onSave, createId }: {
  scene: EditableScene;
  busy: boolean;
  onClose: () => void;
  onSave: (save: SceneSave) => void;
  createId: () => string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const gridDrag = useRef<GridDrag | null>(null);
  const resizeDrag = useRef<BackgroundDrag | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const scroll = useRef({ left: 0, top: 0, extraLeft: 0, extraTop: 0 });
  const inspection = useRef<AbortController | null>(null);
  const [background] = useState(() => ({
    url: scene.backgroundUrl,
    revision: scene.backgroundRevision,
    sceneVersion: scene.sceneVersion,
    markup: scene.markup,
    calibration: scene.calibration,
    cell: scene.selectedCell,
    view: scene.bounds,
    gridReset: scene.gridReset ?? initialGrid,
    backgroundReset: scene.backgroundReset,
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
  const [tool, setTool] = useState<MarkupTool>('background');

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
  const calibrating = tool === 'background';
  const { cell, calibration, gridReset, backgroundReset } = draft;
  const preview = resizePreview ?? tentative?.calibration ?? calibration;
  const view = tentative?.view ?? draft.view;
  const previewCell = tentative?.cell ?? cell;
  const gridSize = scene.gridSize;
  const backgroundBounds = expandBounds(scene.bounds, preview);
  const bounds = calibrating && previewCell
    ? expandBounds(backgroundBounds, { x: previewCell.x, y: previewCell.y, width: gridSize, height: gridSize })
    : backgroundBounds;
  const layout = frameLayout(view, bounds, viewportSize);
  const canEdit = !busy && !checking && image !== undefined && !fileError;
  const markings = useMarkupEditor(background.markup, bounds, layout.frame.width, canEdit, createId, tool, (next) => {
    if (calibrating && next !== 'background') resetSelection();
    setTool(next);
  });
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
      if (gridDrag.current) {
        gridDrag.current = null;
        setTentative(undefined);
      }
      if (resizeDrag.current) {
        resizeDrag.current = null;
        setResizePreview(undefined);
      }
    }

    window.addEventListener('keydown', cancelGesture);
    return () => window.removeEventListener('keydown', cancelGesture);
  }, []);

  const savedCell = background.cell;
  const saved = background.calibration;
  const changed = markings.changed || upload || calibration.x !== saved.x || calibration.y !== saved.y
    || calibration.width !== saved.width || calibration.height !== saved.height
    || !pointsMatch(gridReset, background.gridReset) || gridReset.scale !== background.gridReset.scale
    || (cell && savedCell
      ? !pointsMatch(cell, savedCell) || cell.firstIsRight !== savedCell.firstIsRight
        || cell.firstIsBottom !== savedCell.firstIsBottom
      : cell !== savedCell);
  const gridPreview: GridPreview | undefined = calibrating && image ? {
    first: first && pointOnScene(first, preview, image),
    cell: previewCell,
    adjusting: !first,
  } : undefined;
  const gesturing = gridDrag.current !== null || resizeDrag.current !== null;
  const stale = background.sceneVersion !== scene.sceneVersion;
  const canSave = canEdit && changed && !stale && !first && !gesturing && !markings.pending;

  function reframeGrid(fitted: Calibration): Draft | undefined {
    const reset = gridAfterFit(gridReset, calibration, fitted);
    if (!isValidEditorGeometry(fitted, reset, backgroundReset)) return;
    return { ...draft, calibration: fitted, view: viewAfterFit(draft.view, calibration, fitted), gridReset: reset };
  }

  function fit(candidate: CellAlignment): Draft | undefined {
    if (!image) return;
    const fitted = fitCalibration(candidate, image, gridSize, calibration);
    if (!fitted) return;
    const next = reframeGrid(fitted);
    if (next) return { ...next, cell: selectedCellFromAlignment(candidate, fitted, image, gridSize) };
  }

  function previewSecondCorner(event: PointerEvent<HTMLImageElement>) {
    if (!first || !image || resizeDrag.current) return;
    const second = pointOnImage({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect(), image);
    setTentative(fit({ first, second }));
  }

  function selectCorner(event: PointerEvent<HTMLImageElement>) {
    if (!image || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const position = pointOnImage({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect(), image);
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
    gridDrag.current = null;
    resizeDrag.current = null;
    setFirst(undefined);
    setTentative(undefined);
    setResizePreview(undefined);
    setSelectionError(undefined);
  }

  function startGridDrag(event: PointerEvent<HTMLSpanElement>, handle: ResizeHandle, rect: DOMRect) {
    if (!cell || gridDrag.current || resizeDrag.current || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    gridDrag.current = {
      pointerId: event.pointerId,
      handle,
      start: { x: event.clientX, y: event.clientY },
      feetPerPixel: calibration.width / rect.width,
    };
    setTentative(draft);
    setSelectionError(undefined);
  }

  function draggedGrid(event: PointerEvent<HTMLSpanElement>, active: GridDrag) {
    if (!cell) return;
    const delta = {
      x: (event.clientX - active.start.x) * active.feetPerPixel,
      y: (event.clientY - active.start.y) * active.feetPerPixel,
    };
    if (delta.x === 0 && delta.y === 0) return draft;
    const transform = gridDragTransform(cell, gridSize, active.handle, delta);
    return transform ? reframeGrid(transformCalibration(calibration, transform)) : undefined;
  }

  function cancelGridDrag(event: PointerEvent<HTMLSpanElement>) {
    if (gridDrag.current?.pointerId !== event.pointerId) return;
    gridDrag.current = null;
    setTentative(undefined);
  }

  function startResize(event: PointerEvent<HTMLSpanElement>, handle: ResizeHandle, position: Position) {
    if (gridDrag.current || resizeDrag.current || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeDrag.current = { pointerId: event.pointerId, handle, position };
    setTentative(undefined);
    setResizePreview(calibration);
  }

  function resizedAt(event: PointerEvent<HTMLSpanElement>, position: Position) {
    const active = resizeDrag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const resized = resizeCalibration(calibration, active.handle, {
      x: position.x - active.position.x,
      y: position.y - active.position.y,
    }, gridReset);
    return isValidEditorGeometry(resized, gridReset, backgroundReset) ? resized : calibration;
  }

  function cancelResize(event: PointerEvent<HTMLSpanElement>) {
    if (resizeDrag.current?.pointerId !== event.pointerId) return;
    resizeDrag.current = null;
    setResizePreview(undefined);
  }

  function resetStretch() {
    if (!image) return;
    setTentative(undefined);
    setSelectionError(undefined);
    setDraft({ ...draft, calibration: resetBackgroundCalibration(calibration, image, gridReset, backgroundReset) });
  }

  function resetGrid() {
    const restored = calibrationInInitialGrid(calibration, gridReset);
    setDraft({
      ...draft, calibration: restored, view: viewAfterFit(draft.view, calibration, restored), cell: undefined, gridReset: initialGrid,
    });
    resetSelection();
  }

  function restoreSavedDraft() {
    resetSelection();
    setUpload(undefined);
    setDraft(background);
  }

  function rejectBackground(message: string) {
    restoreSavedDraft();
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
    restoreSavedDraft();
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
      const calibration = placeBackground(saved, result.pixels, background.gridReset);
      setDraft({
        calibration,
        view: background.view,
        gridReset: background.gridReset,
        backgroundReset: calibrationInInitialGrid(calibration, background.gridReset),
      });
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
    restoreSavedDraft();
    setFileError(undefined);
  }

  return (
    <div className="table-body with-editor">
      <main className="map editor-map" aria-label="Предпросмотр карты">
        <div className="editor-viewport" ref={viewport} tabIndex={0} onScroll={({ currentTarget }) => {
          scroll.current.left = currentTarget.scrollLeft;
          scroll.current.top = currentTarget.scrollTop;
        }}>
          <div className="editor-canvas" style={layout.canvas} {...markings.mapEvents}>
            <SceneMap
              scene={{ ...scene, backgroundUrl: url, calibration: preview, bounds }}
              frameStyle={layout.frame}
              gridPreview={gridPreview}
              markupLayer={markings.layer}
              backgroundInteraction={{
                selection: calibrating && canEdit && !cell ? {
                  onPointerDown: selectCorner,
                  onPointerMove: previewSecondCorner,
                  onPointerLeave: () => setTentative(undefined),
                } : undefined,
                grid: calibrating && canEdit && cell ? {
                  onPointerDown: startGridDrag,
                  onPointerMove: (event) => {
                    const active = gridDrag.current;
                    if (active?.pointerId === event.pointerId) setTentative(draggedGrid(event, active) ?? draft);
                  },
                  onPointerUp: (event) => {
                    const active = gridDrag.current;
                    if (active?.pointerId !== event.pointerId) return;
                    const next = draggedGrid(event, active);
                    if (next) setDraft(next);
                    else setSelectionError('Размер или положение сетки выходит за допустимые пределы');
                    cancelGridDrag(event);
                  },
                  onPointerCancel: cancelGridDrag,
                } : undefined,
                resize: calibrating && canEdit ? {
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
            onSave({
              calibration, baseRevision: background.revision, baseSceneVersion: background.sceneVersion,
              markup: markings.markup, gridReset, selectedCell: cell, image: upload?.image,
            });
          }
        }}>
          {markings.tools}
          <fieldset disabled={busy} hidden={!calibrating}>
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
                {selectionError ?? (cell
                  ? 'Тяните за центр клетки для сдвига сетки, за угол для изменения шага'
                  : first ? 'Щёлкните по противоположному углу той же клетки' : 'Щёлкните по первому углу полной клетки')}
              </p>
            )}
            {canEdit && <p className="calibration-note">Тяните за ручки рамки, чтобы растянуть фон</p>}
            {canEdit && (
              <>
                <button type="button" className="secondary-button" disabled={gesturing} onClick={resetStretch}>
                  Сбросить растягивание фона
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={gesturing || (!cell && !first && pointsMatch(gridReset, initialGrid) && gridReset.scale === 1)}
                  onClick={resetGrid}
                >
                  Сбросить подгонку сетки
                </button>
              </>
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
              : stale ? 'Сохранённая сцена изменилась. Откройте редактор заново.'
                : changed || first || markings.pending ? 'Изменения пока видны только в редакторе' : 'Показана сохранённая карта'}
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
