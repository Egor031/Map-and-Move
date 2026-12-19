import { useId, useRef, useState } from 'react';
import { backgroundFileTypes } from './scene-background';

type Folder = { id: string; name: string };
type CatalogScene = { id: string; name: string; folderId: string | null; backgroundUrl: string };
export type Catalog = { folders: Folder[]; scenes: CatalogScene[] };

export function SceneCatalog({ catalog, activeId, disabled, hidden, onSelect, onEdit, onCreate, onAdd }: {
  catalog: Catalog;
  activeId: string;
  disabled: boolean;
  hidden: boolean;
  onSelect: (id: string) => void;
  onEdit: (id: string) => void;
  onCreate: (name: string) => Promise<boolean>;
  onAdd: (file: File, folderId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [contextId, setContextId] = useState<string>();
  const [folderName, setFolderName] = useState<string>();
  const toggle = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const contextEntry = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const folder = catalog.folders.find(({ id }) => id === folderId);
  const scenes = catalog.scenes.filter((entry) => entry.folderId === (folder?.id ?? null));

  function closePanel() {
    setOpen(false);
    setContextId(undefined);
    setFolderName(undefined);
  }

  return (
    <div className="scene-catalog" hidden={hidden} onKeyDown={(event) => {
      if (event.key !== 'Escape' || !open) return;
      if (contextId) {
        setContextId(undefined);
        contextEntry.current?.focus();
      } else if (folderName !== undefined) {
        setFolderName(undefined);
      } else {
        closePanel();
        toggle.current?.focus();
      }
    }}>
      <button
        ref={toggle}
        type="button"
        className="secondary-button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={disabled}
        onClick={() => open ? closePanel() : setOpen(true)}
      >
        Сцены
      </button>
      {open && (
        <section id={panelId} className="catalog-panel" aria-label="Каталог сцен">
          <div className="catalog-actions">
            <button type="button" className="secondary-button" disabled={disabled} onClick={() => {
              setContextId(undefined);
              setFolderName('');
            }}>
              Новая папка
            </button>
            <button type="button" className="secondary-button" disabled={disabled} onClick={() => {
              setContextId(undefined);
              fileInput.current?.click();
            }}>
              Добавить сцену
            </button>
            <input ref={fileInput} type="file" accept={backgroundFileTypes} hidden onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) onAdd(file, folder?.id ?? null);
            }} />
          </div>
          {folderName !== undefined && (
            <form className="catalog-folder-form" onSubmit={async (event) => {
              event.preventDefault();
              if (folderName.trim() && await onCreate(folderName.trim())) setFolderName(undefined);
            }}>
              <label>
                Название папки
                <input autoFocus required maxLength={128} value={folderName} disabled={disabled}
                  onChange={(event) => setFolderName(event.currentTarget.value)} />
              </label>
              <div className="catalog-actions">
                <button type="submit" className="primary-button" disabled={disabled || !folderName.trim()}>Создать</button>
                <button type="button" className="secondary-button" onClick={() => setFolderName(undefined)}>Отмена</button>
              </div>
            </form>
          )}
          {folder && (
            <div className="catalog-location">
              <button type="button" className="secondary-button" onClick={() => {
                setFolderId(null);
                setContextId(undefined);
              }}>
                Все сцены
              </button>
              <span>{folder.name}</span>
            </div>
          )}
          <ul className="catalog-list">
            {!folder && catalog.folders.map((entry) => (
              <li key={entry.id}>
                <button type="button" className="scene-entry" onClick={() => {
                  setFolderId(entry.id);
                  setContextId(undefined);
                }}>
                  <span className="catalog-folder-icon" aria-hidden="true" />
                  <span>{entry.name}</span>
                </button>
              </li>
            ))}
            {scenes.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  className="scene-entry"
                  ref={contextId === entry.id ? contextEntry : undefined}
                  aria-current={entry.id === activeId ? 'true' : undefined}
                  aria-expanded={contextId === entry.id}
                  disabled={disabled}
                  onClick={() => {
                    setContextId(undefined);
                    if (entry.id !== activeId) onSelect(entry.id);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    if (!disabled) setContextId(entry.id);
                  }}
                >
                  <img className="catalog-preview" src={entry.backgroundUrl} alt="" draggable={false} />
                  <span>{entry.name}</span>
                  {entry.id === activeId && <small>Активная</small>}
                </button>
                {contextId === entry.id && (
                  <button type="button" className="scene-context" autoFocus disabled={disabled} onClick={() => {
                    setContextId(undefined);
                    onEdit(entry.id);
                  }}>
                    Редактировать сцену
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
