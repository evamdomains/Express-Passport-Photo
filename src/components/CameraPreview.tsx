'use client';

import styles from './CameraCapture.module.css';
import { useObjectUrl } from '@/hooks/useObjectUrl';
import type { Issue } from '@/lib/face/live-coach';
import { instructionFor, type Audience } from '@/lib/face/live-coach-copy';

/**
 * Still-image confirm step shown after a live capture. Purely presentational —
 * "Use Photo" hands the already-created File back up; nothing is reprocessed here.
 */
export default function CameraPreview({
  file,
  issues,
  audience,
  onRetake,
  onUse,
}: {
  file: File;
  /** What the live guide would still change. Empty = nothing, null = it couldn't tell. */
  issues: Issue[] | null;
  audience: Audience;
  onRetake: () => void;
  onUse: () => void;
}) {
  const src = useObjectUrl(file);

  return (
    <div className={styles.card}>
      {src && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="The photo you just took" className={styles.shot} />
      )}

      <div>
        <div id="camera-note" className={`${styles.note} my-4`}>
          {issues === null ? (
            <p className="text-gray-700">Is your face straight, sharp and evenly lit?</p>
          ) : issues.length === 0 ? (
            <p className="font-semibold text-green-800">
              <span aria-hidden="true">✓ </span>Straight, evenly lit and well framed
            </p>
          ) : (
            <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
              <p className="font-semibold">You can use this photo, but a new one may turn out better:</p>
              <ul className="mt-1">
                {issues.slice(0, 3).map((issue) => (
                  <li key={issue.code}>{instructionFor(issue, audience).text}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex gap-3">
          <button type="button" onClick={onRetake} className={styles.secondary}>Retake</button>
          <button type="button" onClick={onUse} autoFocus aria-describedby="camera-note" className={styles.primary}>Use Photo</button>
        </div>
      </div>
    </div>
  );
}
