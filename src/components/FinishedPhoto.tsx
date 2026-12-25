'use client';

import BetaDisclaimer from './BetaDisclaimer';
import { PHOTO_FILENAME } from '@/hooks/useFreeCanadianFlow';
import { useObjectUrl } from '@/hooks/useObjectUrl';
import type { DocumentSpec } from '@/types/document';

/**
 * Last screen of the free flow. The JPEG has already downloaded by itself; this
 * shows it and offers the same copy again, straight from memory. No checkout,
 * pricing, order summary, email, or human-review UI is shown here.
 */
export default function FinishedPhoto({
  photo,
  spec,
  onCreateAnother,
}: {
  photo: Blob;
  spec: DocumentSpec;
  onCreateAnother: () => void;
}) {
  const url = useObjectUrl(photo);

  return (
    <div className="mx-auto max-w-sm py-6 text-center">
      <h2 className="text-xl font-bold text-gray-900">Your {spec.name} photo is ready</h2>

      {url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={url}
          alt={`Your finished ${spec.name} photo`}
          width={spec.widthPx}
          height={spec.heightPx}
          className="mx-auto mt-5 h-auto max-h-80 w-auto border border-gray-200 shadow-sm"
        />
      )}

      <p className="mt-4 text-sm text-gray-500">
        We sent it to your downloads as <span className="font-medium text-gray-700">{PHOTO_FILENAME}</span>. Can&apos;t find it? Use
        the button below, or press and hold the photo on your phone to save it.
      </p>

      <BetaDisclaimer documentTypeId={spec.id} className="mt-5" />

      {url && (
        <a
          href={url}
          download={PHOTO_FILENAME}
          className="mt-5 block w-full rounded-xl border border-brand-200 bg-brand-50 py-3 font-medium text-brand-700 transition-colors hover:bg-brand-100"
        >
          ↓ Download again
        </a>
      )}
      <button
        type="button"
        onClick={onCreateAnother}
        className="mt-3 w-full rounded-xl bg-brand-600 py-3.5 font-bold text-white transition-colors hover:bg-brand-700"
      >
        Create another photo
      </button>
    </div>
  );
}
