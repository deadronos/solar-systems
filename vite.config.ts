/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // GitHub Pages serves from /<repo>/; the release workflow sets VITE_BASE.
  base: process.env.VITE_BASE ?? '/',
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'three-core',
              test: /node_modules\/three\/build\/three\.core/,
              priority: 20,
            },
            {
              name: 'three',
              test: /node_modules\/three\//,
              priority: 15,
            },
            {
              name: 'r3f',
              test: /node_modules\/(@react-three|react-reconciler)\//,
              priority: 10,
            },
            {
              name: 'react-vendor',
              test: /node_modules\/(react|react-dom|scheduler|zustand)\//,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
  },
});
