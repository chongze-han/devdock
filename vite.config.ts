import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const rootDir = dirname(fileURLToPath(import.meta.url));

/**
 * Sciwork Web 构建配置：源码根为 `src/client`，产物输出到 `dist/public`。
 * 保留相对 base，使同一份构建在 `/`（控制端）与 `/devdock/`（网关工作台）下都能加载。
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, rootDir, '');
  const proxyTarget = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3001';

  return {
    root: resolve(rootDir, 'src/client'),
    base: './',
    plugins: [react()],
    resolve: {
      alias: {
        '@server': resolve(rootDir, 'src/server'),
        '@shared': resolve(rootDir, 'src/shared'),
        '@client': resolve(rootDir, 'src/client'),
      },
    },
    server: {
      port: 5173,
      fs: {
        // 前端源码从 src/client 导入 src/shared；开发服务器需允许读取仓库根下文件。
        allow: [rootDir],
      },
      proxy: {
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
        },
      },
    },
    preview: {
      port: 4173,
    },
    build: {
      outDir: resolve(rootDir, 'dist/public'),
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2022',
    },
  };
});
