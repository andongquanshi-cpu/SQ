import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// 每次启动构建生成一个版本号：编进前端代码，同时写成 dist/version.json。
// 手机上开着的旧页面读到 version.json 和自己不一样，就提示"有新版本"。见 src/useUpdateCheck.ts。
const BUILD_ID = new Date().toISOString();

function versionFile(): Plugin {
  return {
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) });
    },
  };
}

// 开发时前端跑在 Vite（5173），/api 转发给本机 Node 服务（8787）。
export default defineConfig({
  plugins: [react(), versionFile()],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  server: {
    host: true,
    proxy: { '/api': { target: 'http://localhost:8787' } },
  },
});
