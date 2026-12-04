import { useState } from 'react';
import { FrogIcon } from './ui.tsx';

interface Props {
  src: string;
  priority: boolean;
  location: string;
  notes: number;
  preview?: string;
  onReady: () => void;
  onOpen: () => void;
}

export function PhotoTile({ src, priority, location, notes, preview, onReady, onOpen }: Props) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const failed = status === 'error';
  const retry = () => {
    setStatus('loading');
    setAttempt((n) => n + 1);
  };

  return (
    <div className="photo-cell">
      <button type="button" className="tile" onClick={onOpen} aria-label={location || '查看照片'}>
        {preview && status !== 'ready' && <img src={preview} alt="" loading={priority ? 'eager' : 'lazy'} />}
        {!preview && status !== 'ready' && (
          <span className="photo-placeholder">
            <FrogIcon scene="camera" size={28} />
            {failed ? '加载失败' : '加载中…'}
          </span>
        )}
        <img key={attempt} src={src} alt={location || '照片'} decoding="async"
          loading={priority ? 'eager' : 'lazy'} fetchPriority={priority ? 'high' : 'auto'}
          style={{ opacity: status === 'ready' ? 1 : 0 }} onError={() => setStatus('error')}
          onLoad={() => {
            setStatus('ready');
            if (preview) onReady();
          }} />
        {!failed && (notes > 0 || location) && (
          <span className="badge">{location ? '📍' : ''}{notes > 0 ? `💬${notes}` : ''}</span>
        )}
      </button>
      {failed && <button type="button" className="photo-retry" onClick={retry}>重试</button>}
    </div>
  );
}
