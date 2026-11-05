// 检查服务器上有没有新版本的前端。
// 每次构建都会生成一个新的 __BUILD_ID__，同时写进 dist/version.json。
// 页面回到前台、网络恢复、以及开着的时候每 10 分钟，去读一次 version.json，和自己的版本比。
// 不一样就说明代码更新过了，返回 true，由界面提示用户点一下刷新。不自动刷新，免得打断正在写的备注。
import { useEffect, useState } from 'react';

const CHECK_EVERY_MS = 10 * 60_000;

async function serverBuildId(): Promise<string | null> {
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { build?: unknown };
    return typeof data.build === 'string' ? data.build : null;
  } catch {
    return null; // 开发模式没有 version.json、断网、返回的不是 JSON，都当作"没法判断"
  }
}

export function useUpdateCheck(): boolean {
  const [hasUpdate, setHasUpdate] = useState(false);

  useEffect(() => {
    if (hasUpdate) return;
    let stopped = false;
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      const build = await serverBuildId();
      if (!stopped && build && build !== __BUILD_ID__) setHasUpdate(true);
    };
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    const timer = setInterval(() => void check(), CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', check);
    void check();
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', check);
    };
  }, [hasUpdate]);

  return hasUpdate;
}
