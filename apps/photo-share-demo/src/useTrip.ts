// 旅行本数据：以服务器快照为准。实时通知、回到前台、网络恢复时都重新拉取。
import { useCallback, useEffect, useRef, useState } from 'react';
import { roomApi, ApiFailure } from './api.ts';
import type { TripSnapshot } from '../shared/types.ts';

export type SyncState = 'live' | 'reconnecting' | 'offline';

export function useTrip(initial: TripSnapshot, onSignedOut: () => void) {
  const [snap, setSnap] = useState(initial);
  const [sync, setSync] = useState<SyncState>('live');
  const latest = useRef(initial.version);
  const roomId = initial.trip.id;
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    const signal = request.current?.signal;
    if (!signal) return;
    try {
      const s = await roomApi(roomId).snapshot(signal);
      if (!signal.aborted && s.version >= latest.current) {
        latest.current = s.version;
        setSnap(s);
      }
    } catch (e) {
      if (!signal.aborted && e instanceof ApiFailure && e.status === 401) onSignedOut();
    }
  }, [onSignedOut, roomId]);

  useEffect(() => {
    const lifetime = new AbortController();
    request.current = lifetime;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      if (lifetime.signal.aborted) return;
      es?.close();
      clearTimeout(retry);
      const connection = new EventSource(roomApi(roomId).eventsUrl);
      es = connection;
      connection.onopen = () => {
        if (es === connection) setSync('live');
      };
      connection.onmessage = (e) => {
        if (es !== connection) return;
        if (Number(e.data) > latest.current) void refresh();
      };
      connection.onerror = () => {
        if (es !== connection) return;
        setSync(navigator.onLine ? 'reconnecting' : 'offline');
        connection.close();
        es = null;
        clearTimeout(retry);
        retry = setTimeout(connect, 3000);
      };
    };

    // 手机锁屏或切后台时连接常被系统掐断；回来时重连并主动对账，不只依赖实时通知。
    const onVisible = () => {
      if (document.visibilityState === 'visible') { connect(); void refresh(); }
    };
    const onOnline = () => { connect(); void refresh(); };
    const onOffline = () => setSync('offline');

    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      lifetime.abort();
      request.current = null;
      es?.close();
      es = null;
      clearTimeout(retry);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refresh, roomId]);

  return { snap, sync, refresh };
}
