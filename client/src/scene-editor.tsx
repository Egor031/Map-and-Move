import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import {
  calibrationFromCell, expandBounds, isValidCalibration, maximumOffset, maximumSize, minimumSize,
  type Calibration, type Position, type Size,
} from '../../shared/scene-geometry.js';
import { SceneMap, type GridPreview, type Scene } from './scene-map';

const maximumFileSize = 12 * 1024 * 1024;
const maximumImageSide = 8192;
const maximumImageArea = 16 * 1024 * 1024;
const displayNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

type Field = 'x' | 'y' | 'stepX' | 'stepY';
type Draft = Partial<Record<Field, string>>;
type Upload = { file: File; url: string };
type LoadedImage = { url: string; width: number; height: number };
type Alignment = { corner?: Position; cell?: Position; rectangular?: boolean; error?: string };
type Correction = { axis: 'width' | 'height'; percent: string };
type BackgroundDrag = {
  pointerId: number;
  clientX: number;
  clientY: number;
  feetPerPixelX: number;
  feetPerPixelY: number;
  placement: Calibration;
  fitted: Calibration;
};

function boundedNumber(text: string, minimum: number, maximum: number) {
  const value = Number(text);
  return text !== '' && Number.isFinite(value) && value >= minimum && value <= maximum
    ? value
    : undefined;
}

function stepRange(step: number, { width, height }: Size) {
  return {
    minimum: step * (Math.max(width, height) / maximumSize),
    maximum: step * (Math.min(width, height) / minimumSize),
  };
}

function limitSize(size: number) {
  return Math.min(maximumSize, Math.max(minimumSize, size));
}

function sizeFromSteps(draft: Draft, image: Size, gridSize: number, reference: Calibration): Size | undefined {
  const horizontal = draft.stepX !== undefined;
  const text = draft.stepX ?? draft.stepY;
  if (text === undefined) return reference;

  const currentStep = horizontal ? gridSize * image.width / reference.width : gridSize * image.height / reference.height;
  const { minimum, maximum } = stepRange(currentStep, reference);
  const step = boundedNumber(text, minimum, maximum);
  if (step === undefined) return undefined;
  const factor = currentStep / step;
  return {
    width: limitSize(reference.width * factor),
    height: limitSize(reference.height * factor),
  };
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

function initialPlacement(saved: Calibration, image: Size): Calibration {
  const scale = Math.min(saved.width / image.width, saved.height / image.height);
  const feetPerPixel = Math.max(scale, minimumSize / Math.min(image.width, image.height));
  return { ...saved, width: limitSize(image.width * feetPerPixel), height: limitSize(image.height * feetPerPixel) };
}

function gridOnImage(placement: Calibration, fitted: Calibration, image: Size, gridSize: number, alignment?: Alignment): GridPreview {
  const previewPerFoot = placement.width / fitted.width;
  const step = gridSize * previewPerFoot;
  const origin = { x: placement.x - fitted.x * previewPerFoot, y: placement.y - fitted.y * previewPerFoot };
  const corner = alignment?.corner;
  const cell = alignment?.cell;
  return {
    origin,
    step,
    corner: corner && {
      x: placement.x + corner.x * placement.width / image.width,
      y: placement.y + corner.y * placement.height / image.height,
    },
    cell: cell && {
      x: origin.x + Math.round((placement.x + cell.x * placement.width / image.width - origin.x) / step) * step,
      y: origin.y + Math.round((placement.y + cell.y * placement.height / image.height - origin.y) / step) * step,
    },
  };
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
  const [placed, setPlaced] = useState<Calibration>();
  const [fitted, setFitted] = useState<Calibration>();
  const [alignment, setAlignment] = useState<Alignment>();
  const [correction, setCorrection] = useState<Correction>();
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
  const placement = placed ?? (upload && image && !imageTooLarge ? initialPlacement(saved, image) : saved);
  const reference = fitted ?? placement;
  const size = image && sizeFromSteps(draft, image, scene.gridSize, reference);
  const draftX = image && size && offsetFromOrigin(draft.x, image.width, size.width, reference.x, reference.width);
  const draftY = image && size && offsetFromOrigin(draft.y, image.height, size.height, reference.y, reference.height);
  const candidate = size && draftX !== undefined && draftY !== undefined
    ? { width: size.width, height: size.height, x: draftX, y: draftY }
    : undefined;
  const valid = candidate !== undefined && isValidCalibration(candidate);
  const calibration = valid ? candidate : reference;
  const changed = upload || calibration.x !== saved.x || calibration.y !== saved.y
    || calibration.width !== saved.width || calibration.height !== saved.height;
  const canEdit = !busy && valid && image && !imageTooLarge && !fileError;
  const canSave = canEdit && changed && !correction;

  const axis = correction?.axis ?? 'height';
  const offsetAxis = axis === 'width' ? 'x' : 'y';
  const minimumPercent = 100 * minimumSize / Math.min(placement[axis], calibration[axis]);
  const maximumPercent = 100 * Math.min(
    maximumSize / Math.max(placement[axis], calibration[axis]),
    maximumOffset / Math.abs(calibration[offsetAxis]),
  );
  const percent = correction && boundedNumber(correction.percent, minimumPercent, maximumPercent);

  function applyCorrection() {
    if (!canEdit || percent === undefined) return;
    const factor = percent / 100;
    const correctedPlacement = {
      ...placement,
      [axis]: placement[axis] * factor,
    };
    const correctedCalibration = {
      ...calibration,
      [axis]: calibration[axis] * factor,
      [offsetAxis]: calibration[offsetAxis] * factor,
    };
    if (!isValidCalibration(correctedPlacement) || !isValidCalibration(correctedCalibration)) return;
    setPlaced(correctedPlacement);
    setFitted(correctedCalibration);
    setDraft({});
    setCorrection(undefined);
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
      const first = alignment.corner;
      if (!first) {
        setAlignment({ ...alignment, corner, error: undefined });
        return;
      }

      const result = calibrationFromCell(first, corner, image, scene.gridSize, calibration, rect);
      if (result) {
        setFitted(result.calibration);
        setDraft({});
        setAlignment({
          cell: { x: Math.min(first.x, corner.x), y: Math.min(first.y, corner.y) },
          rectangular: result.rectangular,
        });
      } else {
        setAlignment({ ...alignment, error: 'Выберите противоположный угол клетки на изображении' });
      }
      return;
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      feetPerPixelX: placement.width / rect.width,
      feetPerPixelY: placement.height / rect.height,
      placement,
      fitted: calibration,
    };
  }

  function moveBackground(event: PointerEvent<HTMLImageElement>) {
    const active = drag.current;
    if (active?.pointerId !== event.pointerId) return;

    const factor = active.fitted.width / active.placement.width;
    const delta = {
      x: (event.clientX - active.clientX) * active.feetPerPixelX,
      y: (event.clientY - active.clientY) * active.feetPerPixelY,
    };
    for (const axis of ['x', 'y'] as const) {
      const minimum = Math.max(-maximumOffset - active.placement[axis], (-maximumOffset - active.fitted[axis]) / factor);
      const maximum = Math.min(maximumOffset - active.placement[axis], (maximumOffset - active.fitted[axis]) / factor);
      delta[axis] = Math.min(maximum, Math.max(minimum, delta[axis]));
    }
    setPlaced({ ...active.placement, x: active.placement.x + delta.x, y: active.placement.y + delta.y });
    setFitted({ ...active.fitted, x: active.fitted.x + delta.x * factor, y: active.fitted.y + delta.y * factor });
    setDraft({});
  }

  function cancelBackgroundDrag(event: PointerEvent<HTMLImageElement>) {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  }

  function resetCalibration() {
    setAlignment(undefined);
    setCorrection(undefined);
    setPlaced(undefined);
    setFitted(undefined);
    setDraft({});
    drag.current = null;
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    resetCalibration();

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
    resetCalibration();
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
            setDraft((current) => ({
              ...current,
              ...(key === 'stepX' || key === 'stepY' ? { stepX: undefined, stepY: undefined } : {}),
              [key]: value,
            }));
          }}
        />
      </label>
    );
  }

  function stepField(key: 'stepX' | 'stepY', label: string, pixels: number, size: number, referenceSize: number) {
    const step = pixels * scene.gridSize / size;
    const { minimum, maximum } = stepRange(pixels * scene.gridSize / referenceSize, reference);
    return field(key, label, step, minimum, maximum);
  }

  function offsetField(key: 'x' | 'y', label: string, pixels: number, size: number) {
    const maximum = maximumOffset * pixels / size;
    return field(key, label, originInPixels(calibration[key], pixels, size), -maximum, maximum);
  }

  return (
    <div className="table-body with-editor">
      <main className="map" aria-label="Предпросмотр карты">
        <SceneMap
          scene={{ ...scene, backgroundUrl: url, calibration: placement, bounds: expandBounds(scene.bounds, placement) }}
          gridPreview={image && gridOnImage(placement, calibration, image, scene.gridSize, alignment)}
          backgroundInteraction={canEdit ? {
            aligning: alignment !== undefined,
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
            {image && !imageTooLarge && (
              <div className="calibration-fields">
                {offsetField('x', 'Сдвиг по X, пиксели', image.width, calibration.width)}
                {offsetField('y', 'Сдвиг по Y, пиксели', image.height, calibration.height)}
                {stepField('stepX', 'Шаг клетки по X, пиксели', image.width, calibration.width, reference.width)}
                {stepField('stepY', 'Шаг клетки по Y, пиксели', image.height, calibration.height, reference.height)}
              </div>
            )}
            <button
              type="button"
              className="secondary-button"
              aria-pressed={alignment !== undefined}
              disabled={!canEdit}
              onClick={() => {
                setCorrection(undefined);
                setAlignment(alignment ? undefined : {});
              }}
            >
              Подогнать сетку
            </button>
            {alignment && (
              <p className="calibration-note" role="status">
                {alignment.error ?? (alignment.corner
                  ? 'Щёлкните по противоположному углу той же клетки'
                  : alignment.cell ? 'Для новой подгонки укажите другую пару углов' : 'Щёлкните по первому углу полной клетки')}
              </p>
            )}
            {alignment?.rectangular && (
              <p className="calibration-note" role="status">
                Печатная клетка прямоугольная. Чтобы совместить линии по обеим осям, выберите «Исправить пропорции фона».
              </p>
            )}
            <button
              type="button"
              className="secondary-button"
              aria-pressed={correction !== undefined}
              disabled={!canEdit}
              onClick={() => {
                setAlignment(undefined);
                setCorrection(correction ? undefined : { axis: 'height', percent: '100' });
              }}
            >
              Исправить пропорции фона
            </button>
            {correction && (
              <div className="calibration-correction">
                <div className="calibration-fields">
                  <label className="calibration-field">
                    <span>Ось</span>
                    <select value={correction.axis} onChange={(event) => {
                      setCorrection({ ...correction, axis: event.currentTarget.value === 'width' ? 'width' : 'height' });
                    }}>
                      <option value="width">X (ширина)</option>
                      <option value="height">Y (высота)</option>
                    </select>
                  </label>
                  <label className="calibration-field">
                    <span>Масштаб по оси, %</span>
                    <input type="number" step="any" min={minimumPercent} max={maximumPercent} value={correction.percent}
                      onChange={(event) => setCorrection({ ...correction, percent: event.currentTarget.value })}
                    />
                  </label>
                </div>
                <p className="calibration-note">100 % соответствует текущему размеру. После коррекции снова подгоните сетку.</p>
                <button type="button" className="secondary-button" disabled={!canEdit || percent === undefined || percent === 100}
                  onClick={applyCorrection}>
                  Применить масштаб
                </button>
              </div>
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
