import path from 'node:path';
import type { NextConfig } from 'next';
import { languages } from './lib/languages';
import { retiredTeacherIds } from './lib/retired-teachers';

const repositoryRoot = path.resolve(process.cwd(), '../..');

const nextConfig: NextConfig = {
  outputFileTracingRoot: repositoryRoot,
  turbopack: {
    root: repositoryRoot,
  },
  poweredByHeader: false,
  // Profiles of teachers no longer listed move permanently to the localized
  // teachers directory instead of returning 404.
  async redirects() {
    return [
      {
        source: `/:lang(${languages.join('|')})/teachers/:slug(${retiredTeacherIds.join('|')})`,
        destination: '/:lang/teachers',
        permanent: true,
      },
    ];
  },
  experimental: {
    // The root layout lives under app/[lang], so unmatched URLs need a
    // standalone 404 document.
    globalNotFound: true,
  },
};

export default nextConfig;
