import { describe, it, expect, vi, afterEach } from 'vitest';
import { newUploadId, trackBetaEvent } from '@/lib/beta/track';

const event = { uploadId: '4a6f0c0e-6f0b-4a53-8d3e-0f5b7c1c2d3e', type: 'rejected', documentTypeId: 'us_visa' } as const;

function browser({ sendBeacon, fetch }: { sendBeacon?: unknown; fetch?: unknown }) {
  vi.stubGlobal('navigator', { sendBeacon });
  vi.stubGlobal('fetch', fetch);
}
afterEach(() => vi.unstubAllGlobals());

describe('trackBetaEvent', () => {
  it('hands the event to the browser to deliver, even if the page closes', () => {
    const sendBeacon = vi.fn(() => true);
    const fetch = vi.fn();
    browser({ sendBeacon, fetch });
    trackBetaEvent({ ...event, reason: 'Eyes closed' });
    expect(sendBeacon).toHaveBeenCalledWith('/api/beta-events', JSON.stringify({ ...event, reason: 'Eyes closed' }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['the browser refuses the beacon', vi.fn(() => false)],
    ['the browser has no sendBeacon', undefined],
  ])('uses a keepalive request when %s', (_name, sendBeacon) => {
    const fetch = vi.fn(() => Promise.resolve(new Response()));
    browser({ sendBeacon, fetch });
    trackBetaEvent(event);
    expect(fetch).toHaveBeenCalledWith('/api/beta-events', {
      method: 'POST',
      body: JSON.stringify(event),
      keepalive: true,
    });
  });

  it('never throws, whatever the browser does', async () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    browser({ sendBeacon: blocked, fetch: blocked });
    expect(() => trackBetaEvent(event)).not.toThrow();
    browser({ fetch: () => Promise.reject(new Error('offline')) }); // an unhandled rejection would fail the run
    expect(() => trackBetaEvent(event)).not.toThrow();
    vi.stubGlobal('navigator', undefined);
    expect(() => trackBetaEvent(event)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('sends only the known fields, and shortens a long reason', () => {
    const sendBeacon = vi.fn((_url: string, _body: string) => true);
    browser({ sendBeacon });
    trackBetaEvent({ ...event, reason: `  ${'x'.repeat(500)}`, email: 'jane@example.com' } as never);
    expect(JSON.parse(sendBeacon.mock.calls[0][1])).toEqual({ ...event, reason: 'x'.repeat(300) });
  });
});

describe('newUploadId', () => {
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('makes a different UUID each time, also where crypto.randomUUID is missing', () => {
    expect(newUploadId()).toMatch(UUID_V4);
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const ids = Array.from({ length: 200 }, newUploadId);
    for (const id of ids) expect(id).toMatch(UUID_V4);
    expect(new Set(ids).size).toBe(200);
  });
});
