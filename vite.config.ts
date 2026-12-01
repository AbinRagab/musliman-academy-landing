import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { stripPreviewTrackingNoscript } from './src/build/previewTrackingNoscript';

// Keeps index.html's <noscript> tracking fallbacks only in Vercel production builds.
const previewTrackingNoscript = () => ({
  name: 'preview-tracking-noscript',
  transformIndexHtml: (html: string) => stripPreviewTrackingNoscript(html, process.env.VERCEL_ENV),
});

export default defineConfig({
  plugins: [react(), previewTrackingNoscript()],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: true,
  },
});
