import type { Metadata, Viewport } from 'next';
import { notFound } from 'next/navigation';
import ProductionTracking from '../production-tracking';
import { direction, isLanguage, languages, siteUrl } from '../../lib/catalog';
import { brandName, jsonLdHtml, organizationJsonLd } from '../../lib/brand';
import '../../../../src/landing/styles/landing.css';

// Every page sets its own title, description, canonical URL and alternates.
export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: brandName,
    template: `%s | ${brandName}`,
  },
  icons: {
    icon: '/assets/favicon.ico',
    apple: '/assets/apple-touch-icon.png',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0B1F3A',
};

export const dynamicParams = false;

export function generateStaticParams() {
  return languages.map(lang => ({ lang }));
}

export default async function RootLayout({ children, params }: Readonly<{ children: React.ReactNode; params: Promise<{ lang: string }> }>) {
  const { lang } = await params;
  if (!isLanguage(lang)) notFound();
  return (
    <html lang={lang} dir={direction(lang)} suppressHydrationWarning>
      <body>
        {children}
        {/* GTM and the Meta Pixel: live hostname only. */}
        <ProductionTracking />
        {/* The academy, once per page under a stable @id that other entities reference. */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdHtml(organizationJsonLd) }}
        />
      </body>
    </html>
  );
}
