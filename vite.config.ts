import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies static vanilla assets (style.css, js/) into dist/ so
      // index.html works identically in dev and production builds.
      {
        name: 'copy-static-vanilla-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const styleFile = path.resolve(__dirname, 'style.css');
          const jsDir = path.resolve(__dirname, 'js');
          if (fs.existsSync(distDir) && fs.existsSync(styleFile)) {
            fs.copyFileSync(styleFile, path.resolve(distDir, 'style.css'));
          }
          if (fs.existsSync(distDir) && fs.existsSync(jsDir)) {
            fs.cpSync(jsDir, path.resolve(distDir, 'js'), {
              recursive: true,
              force: true,
              filter: (src) => !src.endsWith('.test.ts') && !src.endsWith('.test.js'),
            });
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
