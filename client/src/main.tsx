import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

type Scene = {
  name: string;
  backgroundUrl: string;
};

type Session =
  | { connected: true; scene: Scene }
  | { connected: true; assignment: 'pending' };

type View =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; session: Session };

function SceneMap({ scene }: { scene: Scene }) {
  const [unavailable, setUnavailable] = useState(false);

  if (unavailable) {
    return <p className="map-message" role="alert">Не удалось загрузить фон сцены</p>;
  }

  return (
    <img
      className="scene-image"
      src={scene.backgroundUrl}
      alt={`Карта сцены «${scene.name}»`}
      onError={() => setUnavailable(true)}
    />
  );
}

function App() {
  const [view, setView] = useState<View>({ status: 'loading' });

  useEffect(() => {
    const request = new AbortController();

    async function connect() {
      try {
        const response = await fetch('/api/session', {
          credentials: 'same-origin',
          signal: request.signal,
        });
        if (!response.ok) {
          throw new Error('Session request failed');
        }

        const session: Session = await response.json();
        setView({ status: 'ready', session });
      } catch {
        if (!request.signal.aborted) {
          setView({ status: 'error' });
        }
      }
    }

    void connect();
    return () => request.abort();
  }, []);

  const session = view.status === 'ready' ? view.session : undefined;
  const scene = session && 'scene' in session ? session.scene : undefined;

  return (
    <div className="tabletop">
      <header className="table-header">
        <h1>M&amp;M</h1>
        {session && <p className="table-role">{scene ? 'Мастер' : 'Игрок'}</p>}
        {scene && <p className="scene-name">{scene.name}</p>}
      </header>
      <main className="map" aria-label="Игровая карта">
        {view.status === 'loading' && (
          <p className="map-message" role="status">Подключение к хосту…</p>
        )}
        {view.status === 'error' && (
          <p className="map-message" role="alert">Не удалось подключиться к хосту</p>
        )}
        {session && 'assignment' in session && (
          <p className="map-message" role="status">Мастер назначает персонажа</p>
        )}
        {scene && <SceneMap scene={scene} />}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
