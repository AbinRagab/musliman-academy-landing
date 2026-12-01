'use client';

import { GoogleTagManager } from '@next/third-parties/google';
import Script from 'next/script';
import { useEffect, useState } from 'react';
import { isProductionTrackingHost } from '../../../src/landing/services/trackingHost';

const metaPixelSnippet = `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','2322077895279770');fbq('track','PageView');`;

// GTM and the Meta Pixel (with its PageView) load only on the live hostname.
// Pages are statically built, so the hostname is checked in the browser.
export default function ProductionTracking() {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    setEnabled(isProductionTrackingHost());
  }, []);

  if (!enabled) return null;
  return (
    <>
      <GoogleTagManager gtmId="GTM-NTDCC9TM" />
      <Script id="meta-pixel" strategy="afterInteractive">
        {metaPixelSnippet}
      </Script>
    </>
  );
}
