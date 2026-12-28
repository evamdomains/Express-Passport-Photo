import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { trackBetaEvent, newUploadId } = vi.hoisted(() => ({ trackBetaEvent: vi.fn(), newUploadId: vi.fn() }));
vi.mock('@/lib/beta/track', () => ({ trackBetaEvent, newUploadId }));

import BetaDisclaimer from '@/components/BetaDisclaimer';
import { FEATURES } from '@/config/features';
import { CANADA_RULES_URL } from '@/constants/canada-rules';
import { requestFreePhoto } from '@/hooks/useFreeCanadianFlow';
import { createUploadTracker } from '@/hooks/useUploadTracker';
import { cannotOpenMessage, encodeForUpload, fitWithin } from '@/lib/normalize-photo';
import type { DocumentTypeId } from '@/types/document';

/** The browser side of the free flow, apart from what only a real browser can do. */

describe('normalizing the chosen photo', () => {
  it('shrinks the long side to 2400 px, keeps the shape and never enlarges', () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 2400, height: 1800 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1800, height: 2400 });
    expect(fitWithin(2400, 2400)).toEqual({ width: 2400, height: 2400 });
    expect(fitWithin(600, 800)).toEqual({ width: 600, height: 800 });
    expect(fitWithin(20000, 3)).toEqual({ width: 2400, height: 1 });
  });

  const sized = (mb: number) => ({ size: mb * 1_000_000 }) as Blob;

  it('keeps the best quality that fits in one upload', async () => {
    const encode = vi.fn(async (_quality: number) => sized(1.5));
    expect((await encodeForUpload(encode)).size).toBe(1_500_000);
    expect(encode.mock.calls).toEqual([[0.92]]);
  });

  it('lowers the quality only as far as needed to stay under the 4.5 MB the host accepts', async () => {
    const encode = vi.fn(async (quality: number) => sized(quality > 0.8 ? 5 : 3.5));
    expect((await encodeForUpload(encode)).size).toBeLessThan(4_500_000);
    expect(encode.mock.calls).toEqual([[0.92], [0.85], [0.75]]);
  });

  it('explains a file the browser can not open, and what to do instead', () => {
    for (const file of [{ name: 'IMG_1.HEIC', type: '' }, { name: 'photo', type: 'image/heif' }]) {
      expect(cannotOpenMessage(file)).toMatch(/can't open HEIC photos.*JPEG or PNG.*live camera/);
    }
    expect(cannotOpenMessage({ name: 'broken.jpg', type: 'image/jpeg' })).toMatch(/can't open this photo.*JPEG or PNG.*live camera/);
  });
});

describe('counting uploads', () => {
  const sent = () => trackBetaEvent.mock.calls.map(([e]) => `${e.uploadId} ${e.type}`);

  beforeEach(() => {
    let n = 0;
    trackBetaEvent.mockReset();
    newUploadId.mockReset().mockImplementation(() => `id${++n}`);
  });

  it('counts a photo once as uploaded and once with its outcome and reason', () => {
    const t = createUploadTracker();
    t.start('us_visa');
    t.finish('rejected', 'Face Size: too small');
    t.finish('downloaded');
    t.finish('abandoned');
    expect(trackBetaEvent.mock.calls).toEqual([
      [{ uploadId: 'id1', documentTypeId: 'us_visa', type: 'uploaded' }],
      [{ uploadId: 'id1', documentTypeId: 'us_visa', type: 'rejected', reason: 'Face Size: too small' }],
    ]);
  });

  it('choosing a different photo closes the first one as abandoned', () => {
    const t = createUploadTracker();
    t.start('us_visa');
    t.start('us_visa');
    t.finish('downloaded');
    expect(sent()).toEqual(['id1 uploaded', 'id1 abandoned', 'id2 uploaded', 'id2 downloaded']);
  });

  it('one photo is one upload, however often it is tried again', () => {
    const t = createUploadTracker();
    t.start('us_visa');
    t.resume();
    t.finish('failed', 'No connection');
    t.finish('abandoned'); // leaving now changes nothing, it already has its outcome
    t.resume();
    t.resume();
    t.finish('downloaded');
    expect(sent()).toEqual(['id1 uploaded', 'id1 failed', 'id1 downloaded']);
  });

  it('coming back to a photo after leaving the page keeps its id', () => {
    const t = createUploadTracker();
    t.start('us_visa');
    t.finish('abandoned');
    t.resume();
    t.finish('downloaded');
    expect(sent()).toEqual(['id1 uploaded', 'id1 abandoned', 'id1 downloaded']);
  });

  it('a different photo after a failure is a new upload', () => {
    const t = createUploadTracker();
    t.start('us_visa');
    t.finish('failed', 'No connection');
    t.start('us_visa');
    t.finish('downloaded');
    expect(sent()).toEqual(['id1 uploaded', 'id1 failed', 'id2 uploaded', 'id2 downloaded']);
  });

  it('sends nothing when there is no photo', () => {
    const t = createUploadTracker();
    t.finish('abandoned');
    t.resume();
    t.finish('abandoned');
    expect(trackBetaEvent).not.toHaveBeenCalled();
  });
});

describe('asking the server for the photo', () => {
  const fetchMock = vi.fn();
  const file = new File(['pixels'], 'me.jpg', { type: 'image/jpeg' });
  const ask = () => requestFreePhoto({ file, documentTypeId: 'baby_passport' });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  beforeEach(() => vi.stubGlobal('fetch', fetchMock.mockReset()));
  afterEach(() => vi.unstubAllGlobals());

  it('sends the photo with everything the browser measured, and returns the JPEG', async () => {
    fetchMock.mockResolvedValue(new Response('jpeg', { headers: { 'content-type': 'image/jpeg' } }));
    const r = await requestFreePhoto({ file, documentTypeId: 'us_passport', biometric: { roll: 3 }, quality: { measured: true }, objects: { a: 1 }, objectSharpness: 0, glasses: { detected: false } });
    expect(r.ok && (await r.jpeg.text())).toBe('jpeg');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/free-process-photo');
    const form = Object.fromEntries(init.body as FormData);
    expect(form).toMatchObject({ documentTypeId: 'us_passport', biometric: '{"roll":3}', quality: '{"measured":true}', objects: '{"a":1}', objectSharpness: '0', glasses: '{"detected":false}' });
    expect(await (form.photo as File).text()).toBe('pixels');
  });

  it('tells apart a photo that can not be used, the daily limit and a problem on our side', async () => {
    fetchMock.mockResolvedValue(json(422, { errors: ['Too dark.', 'Too small.'], error: 'Too dark.' }));
    expect(await ask()).toEqual({ ok: false, outcome: 'rejected', message: 'Too dark. Too small.' });
    fetchMock.mockResolvedValue(json(429, { error: 'No free photos left today.' }));
    expect(await ask()).toEqual({ ok: false, outcome: 'limited', message: 'No free photos left today.' });
    fetchMock.mockResolvedValue(json(500, { error: 'Something went wrong on our side.' }));
    expect(await ask()).toEqual({ ok: false, outcome: 'failed', message: 'Something went wrong on our side.' });
  });

  it('has a friendly message when the host stops the request itself or the connection drops', async () => {
    fetchMock.mockResolvedValue(new Response('FUNCTION_INVOCATION_TIMEOUT', { status: 504 }));
    expect(await ask()).toMatchObject({ outcome: 'failed', message: expect.stringMatching(/went wrong on our side/i) });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await ask()).toMatchObject({ outcome: 'failed', message: expect.stringMatching(/check your connection/i) });
  });
});

describe('notes beside the upload button and under the finished photo', () => {
  const flags = FEATURES as { FREE_BETA: boolean };
  const live = flags.FREE_BETA;
  afterEach(() => { flags.FREE_BETA = live; });

  const BETA = 'Free beta: this photo may or may not meet the official requirements. Please check it before you use it.';
  const CANADA =
    'Canada asks for a photo taken by a commercial photographer or studio, with no editing. ' +
    "This tool replaces the background and gently corrects the light, so check Canada's official rules before you use it.";
  const CHANGES = 'This tool replaces the background and gently corrects the light.';
  const html = (documentTypeId?: DocumentTypeId) => renderToStaticMarkup(createElement(BetaDisclaimer, { documentTypeId }));
  /** What a visitor reads, one entry per line. */
  const lines = (documentTypeId?: DocumentTypeId) =>
    [...html(documentTypeId).matchAll(/<p>(.*?)<\/p>/g)].map(([, line]) => line.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'"));

  it.each([
    ['on', 'us_passport', [BETA, CHANGES]],
    ['on', 'us_visa', [BETA, CHANGES]],
    ['on', 'baby_passport', [BETA, CHANGES]],
    ['on', undefined, [BETA, CHANGES]],
    ['on', 'canadian_passport', [BETA, CANADA]],
    ['on', 'canadian_pr_card', [BETA, CANADA]],
    ['off', 'canadian_passport', [CANADA]],
    ['off', 'canadian_pr_card', [CANADA]],
  ] as const)('beta %s, %s', (beta, documentTypeId, expected) => {
    flags.FREE_BETA = beta === 'on';
    expect(lines(documentTypeId)).toEqual(expected);
  });

  it('beta off, any other document → nothing at all', () => {
    flags.FREE_BETA = false;
    for (const id of ['us_passport', 'us_visa', 'baby_passport', undefined] as const) expect(html(id)).toBe('');
  });

  it('each Canadian document links to its own official page, in a new tab', () => {
    expect(CANADA_RULES_URL.canadian_passport).not.toBe(CANADA_RULES_URL.canadian_pr_card);
    for (const id of ['canadian_passport', 'canadian_pr_card'] as const) {
      const links = html(id).match(/<a [^>]*>.*?<\/a>/g);
      expect(links).toHaveLength(1);
      expect(links![0]).toContain(`href="${CANADA_RULES_URL[id]}"`);
      expect(links![0]).toContain('target="_blank"');
      expect(links![0]).toContain('rel="noopener noreferrer"');
      expect(links![0]).toMatch(/>Canada&#x27;s official rules<\/a>$/);
    }
  });
});
