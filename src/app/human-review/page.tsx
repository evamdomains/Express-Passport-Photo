import type { Metadata } from 'next';
import Link from 'next/link';
import HumanReviewTrust from '@/components/HumanReviewTrustBanner';
import HumanReviewHowItWorks from '@/components/HumanReviewHowItWorks';
import { FEATURES } from '@/config/features';

export const metadata: Metadata = {
  alternates: { canonical: '/human-review' },
  title: 'Human Expert Review',
  description: FEATURES.FREE_BETA
    ? 'Human expert review is not part of our free beta. You can still make a passport photo online for free, with automatic checks, and check it yourself.'
    : 'See how Human Expert Review works — a passport photo specialist looks at your image and tells you what to fix.',
};

export default function HumanReviewPage() {
  if (FEATURES.FREE_BETA) {
    return (
      <section className="px-4 py-16 sm:py-24 text-center">
        <div className="max-w-xl mx-auto">
          <h1 className="text-3xl sm:text-4xl font-extrabold text-gray-900 leading-tight">
            Human Expert Review is not part of the free beta
          </h1>
          <p className="mt-4 text-base sm:text-lg text-gray-600 leading-relaxed">
            You can still make a photo for free. We add a white background, size it to the official dimensions and run
            automatic checks. Please check your photo before you use it.
          </p>
          <Link
            href="/upload"
            className="mt-8 inline-flex items-center gap-2 rounded-xl bg-brand-600 px-6 py-3 text-sm font-bold text-white shadow-sm transition-colors hover:bg-brand-700"
          >
            Get my free passport photo
          </Link>
          <p className="mt-8 text-sm text-gray-500">
            Did you order a human review before the beta?{' '}
            <Link href="/contact" className="text-brand-600 hover:underline">
              Contact us
            </Link>{' '}
            with your order ID.
          </p>
        </div>
      </section>
    );
  }

  return (
    <>
      {/* The animated HR.png trust banner from the homepage. */}
      <HumanReviewTrust />

      {/* The "How Human Expert Review works" block from the homepage. */}
      <HumanReviewHowItWorks />

      <section className="px-4 py-12 text-center">
        <Link
          href="/upload"
          className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-6 py-3 text-sm font-bold text-white shadow-sm transition-colors hover:bg-brand-700"
        >
          Request Human Review
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
          </svg>
        </Link>
      </section>
    </>
  );
}
