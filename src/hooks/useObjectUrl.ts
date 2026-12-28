'use client';

import { useEffect, useState } from 'react';

/**
 * A URL for showing or downloading a file that only exists in memory. The browser
 * keeps the file until its URL is released, so that happens as soon as the file
 * changes or the component goes away. Each effect run makes its own URL, so
 * StrictMode's extra run in development can't leave us holding a released one.
 */
export function useObjectUrl(file: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  return url;
}
