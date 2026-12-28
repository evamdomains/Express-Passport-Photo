'use client';

import { useRef, useState } from 'react';
import CameraCapture from './CameraCapture';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import type { DocumentTypeId } from '@/types/document';

/**
 * Reusable photo acquisition UI used everywhere a photo is uploaded. Offers two
 * paths — Take Live Selfie (recommended, because it guides people to a straight,
 * evenly lit photo) and Upload Existing Photo (plus drag & drop) — and both
 * produce a standard `File` handed to `onSelect`. Downstream code is unchanged
 * and cannot tell which path the File came from.
 *
 * It does NOT validate, preview, or process the file — the parent's existing
 * handler (e.g. setFileWithValidation) keeps doing exactly that.
 */
const DEFAULT_ACCEPT = 'image/jpeg,image/jpg,image/png,image/webp,image/heic,image/heif';

/** The upload page keeps the chosen document in its address, for parents that don't pass it on. */
function documentFromAddress(): DocumentTypeId | undefined {
  const query = new URLSearchParams(window.location.search);
  const wanted = query.get('document') ?? query.get('type');
  return (Object.keys(DOCUMENT_SPECS) as DocumentTypeId[]).find((id) => id === wanted);
}

export default function PhotoPicker({
  onSelect,
  accept = DEFAULT_ACCEPT,
  documentType,
}: {
  onSelect: (file: File) => void;
  accept?: string;
  /** Lets the live camera frame the photo for this document. */
  documentType?: DocumentTypeId;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) onSelect(f);
  };

  const cardCls =
    'group flex flex-col items-center gap-2 rounded-2xl border-2 bg-white p-5 text-center transition-all hover:-translate-y-0.5 hover:border-brand-500 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2';

  return (
    <div
      onDrop={handleDrop}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      className={`rounded-2xl border-2 border-dashed p-5 sm:p-6 transition-colors ${
        dragOver ? 'border-brand-500 bg-brand-50' : 'border-gray-300'
      }`}
    >
      <p className="mb-4 text-center text-sm font-medium text-gray-600">Choose one of the following options</p>

      <div className="grid gap-4 sm:grid-cols-2">
        <button type="button" onClick={() => setCameraOpen(true)} className={`${cardCls} border-brand-500`}>
          <span aria-hidden="true" className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-2xl ring-1 ring-brand-100">📷</span>
          <span className="text-sm font-bold text-gray-900">Take Live Selfie</span>
          <span className="rounded-full bg-brand-600 px-2.5 py-0.5 text-xs font-semibold text-white">Recommended</span>
          <span className="text-balance text-sm leading-snug text-gray-600">We guide you to a straight, evenly lit photo.</span>
        </button>

        <button type="button" onClick={() => inputRef.current?.click()} className={`${cardCls} border-gray-200`}>
          <span aria-hidden="true" className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-2xl ring-1 ring-brand-100">🖼️</span>
          <span className="text-sm font-bold text-gray-900">Upload Existing Photo</span>
          <span className="text-balance text-sm leading-snug text-gray-600">Choose a photo from your gallery or computer. Best if you face the camera in even light.</span>
        </button>
      </div>

      <p className="mt-4 text-center text-xs text-gray-500">
        or drag &amp; drop here · Supported: JPEG, PNG, HEIC · max 10 MB
      </p>

      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="sr-only"
        aria-label="Upload a photo"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onSelect(f);
          e.target.value = ''; // allow re-selecting the same file
        }}
      />

      {cameraOpen && (
        <CameraCapture
          documentType={documentType ?? documentFromAddress()}
          onCapture={(file) => { setCameraOpen(false); onSelect(file); }}
          onClose={() => setCameraOpen(false)}
          onUpload={() => { setCameraOpen(false); inputRef.current?.click(); }}
        />
      )}
    </div>
  );
}
