import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { SceneMap, type Calibration, type Scene } from './scene-map';

const maximumOffset = 10000;
const minimumSize = 0.1;
const maximumSize = 10000;
const maximumFileSize = 12 * 1024 * 1024;
const maximumImageSide = 8192;
const maximumImageArea = 16 * 1024 * 1024;
const displayNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

type Field = 'x' | 'y' | 'stepX' | 'stepY';
type Draft = Partial<Record<Field, string>>;
type Upload = { file: File; url: string };
type LoadedImage = { url: string; width: number; height: number };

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

export function SceneEditor({ scene, busy, onClose, onSave }: {
  scene: Scene;
  busy: boolean;
  onClose: () => void;
  onSave: (calibration: Calibration, baseRevision: string, image?: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [background] = useState(() => ({
    url: scene.backgroundUrl,
    revision: scene.backgroundRevision,
    calibration: scene.calibration,
  }));
  const [draft, setDraft] = useState<Draft>({});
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
  const x = boundedNumber(draft.x ?? String(saved.x), -maximumOffset, maximumOffset);
  const y = boundedNumber(draft.y ?? String(saved.y), -maximumOffset, maximumOffset);
  const width = sizeFromStep(draft.stepX, image?.width ?? 0, scene.gridSize, saved.width);
  const height = sizeFromStep(draft.stepY, image?.height ?? 0, scene.gridSize, saved.height);
  const calibration = {
    x: x ?? saved.x,
    y: y ?? saved.y,
    width: width ?? saved.width,
    height: height ?? saved.height,
  };
  const valid = x !== undefined && y !== undefined && width !== undefined && height !== undefined;
  const changed = upload || x !== saved.x || y !== saved.y || width !== saved.width || height !== saved.height;
  const canSave = !busy && valid && image && !imageTooLarge && !fileError && changed;

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;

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
    setUpload(undefined);
    setFileError(undefined);
  }

  function field(key: Field, label: string, defaultValue: string, minimum: number, maximum: number) {
    return (
      <label className="calibration-field">
        <span>{label}</span>
        <input
          type="number"
          required
          step="any"
          min={minimum}
          max={maximum}
          value={draft[key] ?? defaultValue}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setDraft((current) => ({ ...current, [key]: value === defaultValue ? undefined : value }));
          }}
        />
      </label>
    );
  }

  function stepField(key: 'stepX' | 'stepY', label: string, pixels: number, size: number) {
    const scaledPixels = pixels * scene.gridSize;
    return field(key, label, (scaledPixels / size).toFixed(6), scaledPixels / maximumSize, scaledPixels / minimumSize);
  }

  return (
    <div className="table-body with-editor">
      <main className="map" aria-label="Предпросмотр карты">
        <SceneMap
          scene={{ ...scene, backgroundUrl: url, calibration }}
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
            <div className="calibration-fields">
              {field('x', 'Сдвиг по X, футы', String(saved.x), -maximumOffset, maximumOffset)}
              {field('y', 'Сдвиг по Y, футы', String(saved.y), -maximumOffset, maximumOffset)}
              {image && stepField('stepX', 'Шаг клетки по X, пиксели', image.width, saved.width)}
              {image && stepField('stepY', 'Шаг клетки по Y, пиксели', image.height, saved.height)}
            </div>
            <p className="calibration-note">
              Размер фона на сцене — {displayNumber.format(calibration.width)} × {displayNumber.format(calibration.height)} футов
            </p>
          </fieldset>
          <p className="save-status" role="status">
            {!upload && background.revision !== scene.backgroundRevision
              ? 'Сохранённый фон изменился. Откройте редактор заново для калибровки.'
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
