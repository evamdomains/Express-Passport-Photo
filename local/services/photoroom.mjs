/**
 * PhotoRoom stand-in: POST /photoroom/v1/segment
 *
 * Same contract as https://sdk.photoroom.com/v1/segment as used by
 * src/lib/photoroom.ts: a multipart `image_file` in, a transparent PNG out.
 */
import { json } from './http.mjs';
import { ensureVisionHelper } from './vision-helper.mjs';

/** Problems with the photo itself; anything else is a fault on our side. */
const STATUS = { invalid_image: 400, no_person: 422, unavailable: 503 };

const failure = (status, code, message) => json({ error: { code, message } }, status);

export function createPhotoRoomService({ dataDir, log = console }) {
  return {
    name: 'photoroom',
    match: (pathname, method) => method === 'POST' && pathname === '/photoroom/v1/segment',

    async handle(request) {
      const form = await request.formData().catch(() => null);
      const file = form?.get('image_file');
      if (!file || typeof file === 'string') {
        return failure(400, 'missing_image', 'Send the photo as a multipart file field named image_file');
      }

      try {
        const helper = await ensureVisionHelper({ dataDir, log });
        const png = await helper.segment(new Uint8Array(await file.arrayBuffer()));
        return new Response(png, { headers: { 'content-type': 'image/png' } });
      } catch (err) {
        const status = STATUS[err.code] ?? 500;
        if (status >= 500) log.error('[photoroom]', err);
        return failure(status, err.code ?? 'internal', err.message);
      }
    },
  };
}
