import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import {
  calibrationFromCell, expandBounds, maximumOffset, maximumSize, minimumSize, type Calibration, type Position,
} from '../../shared/scene-geometry.js';
import { SceneMap, type Scene } from './scene-map';

const maximumFileSize = 12 * 1024 * 1024;
const maximumImageSide = 8192;
const maximumImageArea = 16 * 1024 * 1024;
const displayNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

type Field = 'x' | 'y' | 'stepX' | 'stepY';
type Draft = Partial<Record<Field, string>>;
type Upload = { file: File; url: string };
type LoadedImage = { url: string; width: number; height: number };
type Alignment = { corner?: Position; error?: string };
type BackgroundDrag = {
  pointerId: number;
  clientX: number;
  clientY: number;
  feetPerPixelX: number;
  feetPerPixelY: number;
  calibration: Calibration;
};

function boundedNumber(text: string, minimum: number, maximum: number) {
  const value = Number(text);
  return text !== '' && Number.isFinite(value) && value >= minimum && value <= maximum
    ? value
    : undefined;
}

function sizeFromStep(text: string | undefined, pixels: number, gridSize: number, savedSize: number) {
  if (text === undefined) return savedSize;

  const scaledPixels = pixels * gridSize;
  const step = boundedNumber(text, scaledPixels / maximumSize, scaledPixels / minimumSize);
  if (step === undefined || step <= 0) return undefined;

  return Math.min(maximumSize, Math.max(minimumSize, scaledPixels / step));
}

function originInPixels(offset: number, pixels: number, size: number) {
  return -offset * pixels / size;
}

function offsetFromOrigin(text: string | undefined, pixels: number, size: number, offset: number, previousSize: number) {
  if (text === undefined && size === previousSize) return offset;

  const maximum = maximumOffset * pixels / size;
  const origin = text === undefined
    ? originInPixels(offset, pixels, previousSize)
    : boundedNumber(text, -maximum, maximum);
  if (origin === undefined || Math.abs(origin) > maximum) return undefined;

  return Math.min(maximumOffset, Math.max(-maximumOffset, -origin * size / pixels));
}

function numericValue(value: number, minimum: number, maximum: number) {
  const rounded = Number(value.toFixed(6));
  return String(rounded >= minimum && rounded <= maximum ? rounded : value);
}

export function SceneEditor({ scene, busy, onClose, onSave }: {
  scene: Scene;
  busy: boolean;
  onClose: () => void;
  onSave: (calibration: Calibration, baseRevision: string, image?: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<BackgroundDrag | null>(null);
  const [background] = useState(() => ({
    url: scene.backgroundUrl,
    revision: scene.backgroundRevision,
    calibration: scene.calibration,
  }));
  const [draft, setDraft] = useState<Draft>({});
  const [draftCalibration, setDraftCalibration] = useState(background.calibration);
  const [alignment, setAlignment] = useState<Alignment>();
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
  const { x, y, width, height } = draftCalibration;
  const draftWidth = image ? sizeFromStep(draft.stepX, image.width, scene.gridSize, width) : undefined;
  const draftHeight = image ? sizeFromStep(draft.stepY, image.height, scene.gridSize, height) : undefined;
  const draftX = image && draftWidth !== undefined ? offsetFromOrigin(draft.x, image.width, draftWidth, x, width) : undefined;
  const draftY = image && draftHeight !== undefined ? offsetFromOrigin(draft.y, image.height, draftHeight, y, height) : undefined;
  const calibration = {
    x: draftX ?? x,
    y: draftY ?? y,
    width: draftWidth ?? width,
    height: draftHeight ?? height,
  };
  const valid = draftX !== undefined && draftY !== undefined && draftWidth !== undefined && draftHeight !== undefined;
  const saved = background.calibration;
  const changed = upload || calibration.x !== saved.x || calibration.y !== saved.y
    || calibration.width !== saved.width || calibration.height !== saved.height;
  const canEdit = !busy && valid && image && !imageTooLarge && !fileError;
  const canSave = canEdit && changed;

  function applyCalibration(value: Calibration) {
    setDraftCalibration(value);
    setDraft({});
  }

  function startBackgroundInteraction(event: PointerEvent<HTMLImageElement>) {
    if (!canEdit || !image || event.button !== 0 || drag.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    event.preventDefault();

    if (alignment) {
      const corner = {
        x: (event.clientX - rect.left) * image.width / rect.width,
        y: (event.clientY - rect.top) * image.height / rect.height,
      };
      if (!alignment.corner) {
        setAlignment({ corner });
        return;
      }

      const fitted = calibrationFromCell(alignment.corner, corner, image, scene.gridSize, calibration);
      if (fitted) {
        applyCalibration(fitted);
        setAlignment(undefined);
      } else {
        setAlignment({ corner: alignment.corner, error: 'Выберите противоположный угол клетки на изображении' });
      }
      return;
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      feetPerPixelX: calibration.width / rect.width,
      feetPerPixelY: calibration.height / rect.height,
      calibration,
    };
  }

  function moveBackground(event: PointerEvent<HTMLImageElement>) {
    const active = drag.current;
    if (active?.pointerId !== event.pointerId) return;

    const x = active.calibration.x + (event.clientX - active.clientX) * active.feetPerPixelX;
    const y = active.calibration.y + (event.clientY - active.clientY) * active.feetPerPixelY;
    applyCalibration({
      ...active.calibration,
      x: Math.min(maximumOffset, Math.max(-maximumOffset, x)),
      y: Math.min(maximumOffset, Math.max(-maximumOffset, y)),
    });
  }

  function cancelBackgroundDrag(event: PointerEvent<HTMLImageElement>) {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    setAlignment(undefined);
    drag.current = null;

    if (file.type !== 'image/png' && !/\.png$/i.test(file.name)) {
      setUpload(undefined);
      setFileError('Выберите изображение в формате PNG');
    } else if (file.size === 0 || file.size > maximumFileSize) {
      setUpload(undefined);
      setFileError('Размер PNG должен быть от 1 байта до 12 МиБ');
    } else {
      setUpload({ file, url: URL.createObjectURL(file) });
      setFileError(undefined);
    }
  }

  function keepBackground() {
    if (input.current) input.current.value = '';
    setAlignment(undefined);
    drag.current = null;
    setUpload(undefined);
    setFileError(undefined);
  }

  function field(key: Field, label: string, defaultValue: number, minimum: number, maximum: number) {
    const displayed = numericValue(defaultValue, minimum, maximum);
    return (
      <label className="calibration-field">
        <span>{label}</span>
        <input
          type="number"
          required
          step="any"
          min={minimum}
          max={maximum}
          value={draft[key] ?? displayed}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setDraft((current) => ({ ...current, [key]: value === displayed ? undefined : value }));
          }}
        />
      </label>
    );
  }

  function stepField(key: 'stepX' | 'stepY', label: string, pixels: number, size: number) {
    const scaledPixels = pixels * scene.gridSize;
    return field(key, label, scaledPixels / size, scaledPixels / maximumSize, scaledPixels / minimumSize);
  }

  function offsetField(key: 'x' | 'y', label: string, pixels: number, size: number, offset: number, previousSize: number) {
    const maximum = maximumOffset * pixels / size;
    return field(key, label, originInPixels(offset, pixels, previousSize), -maximum, maximum);
  }

  return (
    <div className="table-body with-editor">
      <main className="map" aria-label="Предпросмотр карты">
        <SceneMap
          scene={{ ...scene, backgroundUrl: url, calibration, bounds: expandBounds(scene.bounds, calibration) }}
          backgroundInteraction={canEdit ? {
            aligning: alignment !== undefined,
            corner: alignment?.corner && { x: alignment.corner.x / image.width, y: alignment.corner.y / image.height },
            onPointerDown: startBackgroundInteraction,
            onPointerMove: moveBackground,
            onPointerUp: (event) => {
              moveBackground(event);
              cancelBackgroundDrag(event);
            },
            onPointerCancel: cancelBackgroundDrag,
          } : undefined}
          onImageLoad={(width, height) => setLoaded({ url, width, height })}
        />
      </main>
      <aside className="scene-settings" aria-labelledby="editor-title">
        <h2 id="editor-title">Редактор сцены</h2>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (canSave) onSave(calibration, background.revision, upload?.file);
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
            <p className="calibration-note">Клетка на сцене — {scene.gridSize} × {scene.gridSize} футов</p>
            {image && (
              <div className="calibration-fields">
                {offsetField('x', 'Сдвиг по X, пиксели', image.width, calibration.width, x, width)}
                {offsetField('y', 'Сдвиг по Y, пиксели', image.height, calibration.height, y, height)}
                {stepField('stepX', 'Шаг клетки по X, пиксели', image.width, width)}
                {stepField('stepY', 'Шаг клетки по Y, пиксели', image.height, height)}
              </div>
            )}
            <button
              type="button"
              className="secondary-button"
              aria-pressed={alignment !== undefined}
              disabled={!canEdit}
              onClick={() => setAlignment(alignment ? undefined : {})}
            >
              Подогнать сетку мышью
            </button>
            {alignment && (
              <p className="calibration-note" role="status">
                {alignment.error ?? (alignment.corner
                  ? 'Щёлкните по противоположному углу той же клетки'
                  : 'Щёлкните по первому углу полной клетки')}
              </p>
            )}
            <p className="calibration-note">
              Размер фона на сцене — {displayNumber.format(calibration.width)} × {displayNumber.format(calibration.height)} футов
            </p>
          </fieldset>
          <p className="save-status" role="status">
            {!upload && background.revision !== scene.backgroundRevision
              ? 'Сохранённый фон изменился. Откройте редактор заново для калибровки.'
              : image && !valid ? 'Проверьте значения сдвига и шага'
                : changed ? 'Изменения пока видны только в редакторе' : 'Показана сохранённая карта'}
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
