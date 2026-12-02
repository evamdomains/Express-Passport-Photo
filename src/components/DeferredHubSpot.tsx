'use client';

import { useEffect } from 'react';

/**
 * Loads the HubSpot chat widget only after the visitor first interacts with the
 * page (scroll, pointer, key, touch). HubSpot is ~400 KB of JS that sets
 * third-party cookies and blocks the main thread; loading it on page load was
 * the largest cause of the PageSpeed "Total Blocking Time", "Reduce unused
 * JavaScript" and "Uses third-party cookies" findings. Real visitors still get
 * the chat within moments of arriving; page-load metrics no longer pay for it.
 */
const EVENTS = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'] as const;

export default function DeferredHubSpot({ portalId }: { portalId: string }) {
  useEffect(() => {
    let loaded = false;
    const load = () => {
      if (loaded) return;
      loaded = true;
      EVENTS.forEach((e) => window.removeEventListener(e, load));
      if (document.getElementById('hs-script-loader')) return;
      const s = document.createElement('script');
      s.id = 'hs-script-loader';
      s.async = true;
      s.defer = true;
      s.src = `https://js.hs-scripts.com/${portalId}.js`;
      document.body.appendChild(s);
    };
    EVENTS.forEach((e) => window.addEventListener(e, load, { once: true, passive: true }));
    return () => EVENTS.forEach((e) => window.removeEventListener(e, load));
  }, [portalId]);

  return null;
}
