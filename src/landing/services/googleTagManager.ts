import { isProductionTrackingHost } from './trackingHost';

type GoogleTagManagerEvent =
  | {
    event: 'musliman_generate_lead';
    lead_type: 'free_trial';
  }
  | {
    event: 'musliman_whatsapp_click';
    contact_method: 'whatsapp';
  };

declare global {
  interface Window {
    // @next/third-parties declares this too, and TypeScript requires the same type in
    // both. pushDataLayerEvent is the only writer, so events stay checked there.
    // eslint-disable-next-line @typescript-eslint/no-wrapper-object-types
    dataLayer?: Object[];
  }
}

export function pushDataLayerEvent(event: GoogleTagManagerEvent) {
  if (typeof window === 'undefined' || !isProductionTrackingHost() || !Array.isArray(window.dataLayer)) {
    return;
  }

  try {
    window.dataLayer.push(event);
  } catch {
    // GTM tracking is best-effort and must not affect conversion flows.
  }
}

export function trackGtmGenerateLead(leadType: 'free_trial' | 'teacher_training') {
  if (leadType !== 'free_trial') {
    return;
  }

  pushDataLayerEvent({
    event: 'musliman_generate_lead',
    lead_type: 'free_trial',
  });
}

export function trackGtmWhatsAppClick() {
  pushDataLayerEvent({
    event: 'musliman_whatsapp_click',
    contact_method: 'whatsapp',
  });
}
