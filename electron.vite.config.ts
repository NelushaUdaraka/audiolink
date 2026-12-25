import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import { resolve } from 'path';

export default defineConfig({
  main: {
    build: {
      lib: {
        entry: 'src/main/index.ts'
      },
      rollupOptions: {
        output: { entryFileNames: 'main.js' }
      }
    },
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    build: {
      lib: {
        entry: {
          index: 'src/preload/index.ts',
          pclinkLab: 'src/preload/pclinkLab.ts'
        }
      }
    },
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    root: '.',
    worker: { format: 'es' },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'index.html'),
          pclinkLab: resolve(__dirname, 'pclink-lab.html')
        }
      }
    }
  }
});
