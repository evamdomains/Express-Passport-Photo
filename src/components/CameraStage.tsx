'use client';

import type { CSSProperties, RefObject } from 'react';
import type { DocumentTypeId } from '@/types/document';
import { COUNT_STEP_MS, guideOval, sideOnScreen, specForFrame, timing, type Issue, type Toward } from '@/lib/face/live-coach';
import styles from './CameraCapture.module.css';

/** wait = no guide yet · fix = something to change · good = hold still · count = 3, 2, 1. */
export type Tone = 'wait' | 'fix' | 'good' | 'count';

const TURN: Record<Toward, string> = { up: 'rotate(-90deg)', down: 'rotate(90deg)', left: 'rotate(180deg)', right: 'none' };

/**
 * The live picture with the oval to fill. Drawn in the camera's own pixels, so the
 * oval stays right whatever size or shape the picture is shown at.
 */
export default function CameraStage({
  videoRef,
  size,
  mirrored,
  documentType,
  tone,
  issue,
}: {
  videoRef: RefObject<HTMLVideoElement>;
  size: { width: number; height: number } | null;
  mirrored: boolean;
  documentType?: DocumentTypeId;
  tone: Tone;
  issue: Issue | null;
}) {
  const { width, height } = size ?? { width: 3, height: 4 };
  // Very tall phone pictures have more above and below than anyone needs: show the middle.
  const ratio = Math.min(16 / 9, Math.max(3 / 4, width / height));
  const view = { width: Math.min(width, height * ratio), height: Math.min(height, width / ratio) };
  const left = (width - view.width) / 2, top = (height - view.height) / 2;

  const spec = specForFrame(documentType, width, height);
  const { cx, cy, rx, ry } = guideOval(spec, width, height);
  const oval = `M${cx} ${cy - ry}a${rx} ${ry} 0 1 1 0 ${2 * ry}a${rx} ${ry} 0 1 1 0 ${-2 * ry}z`;
  const px = Math.min(view.width, view.height) / 360;
  // Where the shoulders belong. Without it, people come closer until the face fills the picture.
  const head = ry / 0.55, chin = cy + ry, bottom = height;
  const half = (side: 1 | -1) => {
    const x = (n: number) => cx + side * n * head;
    return `M${x(0.24)} ${chin - 0.02 * head}V${chin + 0.1 * head}C${x(0.26)} ${chin + 0.32 * head} ${x(0.95)} ${chin + 0.26 * head} ${x(1.02)} ${bottom}`;
  };

  // The arrow points the way to go, next to the part that has to move.
  const toward = issue?.toward;
  const way = toward && (toward === 'left' || toward === 'right' ? sideOnScreen(toward, mirrored) : toward);
  const sign = way === 'left' || way === 'up' ? -1 : 1;
  const away = 0.32 * head;
  const spot =
    way === 'up' || way === 'down' ? { x: cx, y: cy + sign * (ry + away * 0.7) }
    : issue?.code === 'TILTED' ? { x: cx + sign * rx * 0.7, y: cy - ry - away * 0.35 }
    : { x: cx + sign * (rx + away), y: cy };

  return (
    <div className={styles.stageBox}>
      <div className={styles.stage} data-tone={tone} style={{ '--ratio': ratio } as CSSProperties}>
        <video ref={videoRef} playsInline muted aria-hidden="true" style={{ transform: mirrored ? 'scaleX(-1)' : undefined }} />

        {size && (
          <svg aria-hidden="true" viewBox={`${left} ${top} ${view.width} ${view.height}`} style={{ '--px': px } as CSSProperties}>
            <path className={styles.dim} fillRule="evenodd" d={`M0 0H${width}V${height}H0z${oval}`} />
            <path className={styles.shoulders} d={half(1) + half(-1)} />
            <path className={styles.ovalEdge} d={oval} />
            <path className={styles.oval} d={oval} strokeDasharray={`${9 * px} ${7 * px}`} />
            {tone === 'count' && (
              <path
                className={styles.ring}
                d={oval}
                pathLength={1}
                style={{ animationDuration: `${timing(spec).countFrom * COUNT_STEP_MS}ms` }}
              />
            )}
          </svg>
        )}

        {size && way && (
          <span
            className={styles.arrow}
            data-way={way}
            aria-hidden="true"
            style={{ left: `${((spot.x - left) / view.width) * 100}%`, top: `${((spot.y - top) / view.height) * 100}%` }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" style={{ transform: TURN[way] }}>
              <path d="M4 12h15M13 6l6 6-6 6" />
            </svg>
          </span>
        )}
      </div>
    </div>
  );
}
