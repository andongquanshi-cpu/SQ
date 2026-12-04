// 旅行本数据：以服务器快照为准。实时通知、回到前台、网络恢复时都重新拉取。
import { useCallback, useEffect, useRef, useState } from 'react';
import { roomApi, ApiFailure } from './api.ts';
import type { Note, TripSnapshot } from '../shared/types.ts';

export type SyncState = 'live' | 'reconnecting' | 'offline';

export function useTrip(initial: TripSnapshot, onSignedOut: () => void) {
  const [snap, setSnap] = useState(initial);
  const [sync, setSync] = useState<SyncState>('live');
  const latest = useRef(initial.version);
  const notified = useRef(initial.version);
  const [waiting, setWaiting] = useState(false);
  const [failures, setFailures] = useState(0);
  const roomId = initial.trip.id;
  const request = useRef<AbortController | null>(null);
  const noteRevision = useRef(0);

  const refresh = useCallback(async () => {
    const signal = request.current?.signal;
    if (!signal) return;
    const revision = noteRevision.current;
    try {
      const s = await roomApi(roomId).snapshot(signal);
      if (!signal.aborted && revision === noteRevision.current && s.version >= latest.current) {
        latest.current = s.version;
        setSnap(s);
        if (s.version >= notified.current) {
          setWaiting(false);
          setFailures(0);
        }
      }
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof ApiFailure && e.status === 401) onSignedOut();
      else setFailures(n => n + 1);
    }
  }, [onSignedOut, roomId]);

  // 收到通知后即使只有一次快照失败，也不能一直显示旧的余位和邀请码。
  useEffect(() => {
    if (!failures) return;
    const retry = setTimeout(() => void refresh(), Math.min(30000, 1000 * 2 ** (failures - 1)));
    return () => clearTimeout(retry);
  }, [failures, refresh]);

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
        const version = Number(e.data);
        if (version > latest.current) {
          notified.current = Math.max(notified.current, version);
          setWaiting(true);
          void refresh();
        }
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

  // 用提交响应立即显示备注。提交前发出的旧快照不能把它覆盖掉。
  const noteSaved = (note: Note) => {
    noteRevision.current++;
    setSnap(s => s.notes.some(n => n.id === note.id) || note.deleted ? s : { ...s, notes: [...s.notes, note] });
    void refresh();
  };

  const state: SyncState = sync === 'live' && failures > 0 ? 'reconnecting' : sync;
  return { snap, sync: state, waiting, refresh, noteSaved };
}
