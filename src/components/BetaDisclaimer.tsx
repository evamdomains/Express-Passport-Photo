import { FEATURES } from '@/config/features';
import { CANADA_RULES_URL } from '@/constants/canada-rules';
import { PHOTO_CHANGES } from '@/constants/photo-changes';
import type { DocumentTypeId } from '@/types/document';

export const BETA_DISCLAIMER =
  'Free beta: this photo may or may not meet the official requirements. Please check it before you use it.';

const RULES_URL: Partial<Record<DocumentTypeId, string>> = CANADA_RULES_URL;

/**
 * Shown wherever a visitor uploads or receives a free photo: the beta's own note, what we
 * change, and for Canadian documents that Canada asks for a studio photo. The Canada note does not
 * need the beta, because FREE_CANADIAN can stay on without it.
 */
export default function BetaDisclaimer({ documentTypeId, className = '' }: { documentTypeId?: DocumentTypeId; className?: string }) {
  const canadaRules = documentTypeId && RULES_URL[documentTypeId];
  if (!FEATURES.FREE_BETA && !canadaRules) return null;

  return (
    <div className={`flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-left ${className}`}>
      <svg className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
      </svg>
      <div className="space-y-2 text-sm leading-relaxed text-amber-900">
        {FEATURES.FREE_BETA && <p>{BETA_DISCLAIMER}</p>}
        {!canadaRules && <p>This tool {PHOTO_CHANGES}.</p>}
        {canadaRules && (
          <p>
            Canada asks for a photo taken by a commercial photographer or studio, with no editing. This tool {PHOTO_CHANGES},
            so check{' '}
            <a href={canadaRules} target="_blank" rel="noopener noreferrer" className="font-medium underline hover:text-amber-950">
              Canada&apos;s official rules
            </a>{' '}
            before you use it.
          </p>
        )}
      </div>
    </div>
  );
}
