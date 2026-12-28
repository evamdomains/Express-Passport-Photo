import type { Metadata } from 'next';
import Link from 'next/link';
import Flag from '@/components/Flag';
import BeforeAfterShowcase from '@/components/BeforeAfterShowcase';
import HowItWorks from '@/components/HowItWorks';
import HumanReviewMarketing from '@/components/HumanReviewSections';
import HomeReviewsMarquee from '@/components/HomeReviewsMarquee';
import OrderStatusLookup from '@/components/OrderStatusLookup';
import { FEATURES } from '@/config/features';
import { OG_IMAGE } from '@/lib/seo';

const HOME_TITLE = 'Free Passport Photo Online | Express Passport Photo';
const HOME_DESCRIPTION =
  'Make a US or Canadian passport photo online, free during our beta. White background, official size, automatic checks. Download your JPEG right away.';

export const metadata: Metadata = {
  // `absolute` so the layout's "| Express Passport Photo" template isn't
  // appended a second time (keeps the title under ~70 chars for the SERP).
  title: { absolute: HOME_TITLE },
  description: HOME_DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: {
    url: '/',
    type: 'website',
    siteName: 'Express Passport Photo',
    locale: 'en_US',
    title: HOME_TITLE,
    description: HOME_DESCRIPTION,
    images: [OG_IMAGE],
  },
  twitter: { card: 'summary_large_image', title: HOME_TITLE, description: HOME_DESCRIPTION, images: [OG_IMAGE.url] },
};

// Compliance example passport photos — one person per card, sliced from the
// 3-up reference image (male · female · male). `position` picks the panel:
// '0%' = left, '50%' = center (female), '100%' = right.
// 1600px WebP derivative of background_4.png (52 KB vs 1.5 MB).
const COMPLIANT_EXAMPLES_IMAGE = '/images/optimized/compliant-examples.webp';

function PassportPhotoExample({ position, label, size }: { position: string; label: string; size: string }) {
  return (
    <div className="group bg-white rounded-2xl border border-gray-200/70 shadow-sm hover:shadow-xl hover:-translate-y-1 transition-all duration-300 overflow-hidden w-full max-w-[320px]">
      {/* Photo — edge-to-edge at the panel's native 3:4 ratio (single frame, no nesting) */}
      <div className="relative bg-gray-50">
        <div
          role="img"
          aria-label={`Example ${label} photo`}
          className="w-full aspect-[3/4]"
          style={{
            backgroundImage: `url('${COMPLIANT_EXAMPLES_IMAGE}')`,
            backgroundSize: '300% auto',
            backgroundPosition: `${position} 50%`,
            backgroundRepeat: 'no-repeat',
          }}
        />
        {/* Example badge */}
        <div className="absolute top-3 right-3 inline-flex items-center gap-1 bg-green-700 text-white text-[11px] font-bold pl-1.5 pr-2.5 py-1 rounded-full shadow-lg shadow-green-500/30">
          <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
          Example
        </div>
      </div>

      {/* Body */}
      <div className="p-5">
        <div className="flex items-center justify-between">
          <p className="text-base font-bold text-gray-900">{label}</p>
          <span className="text-xs font-medium text-gray-500">{size}</span>
        </div>
        <div className="mt-4 h-px bg-gray-100" />
        <ul className="mt-4 space-y-2.5">
          {['White background', 'Correct size & head position', 'Face centered, eyes open', 'Neutral expression, no glasses'].map((c) => (
            <li key={c} className="flex items-center gap-2.5 text-sm text-gray-600">
              <span className="flex items-center justify-center w-5 h-5 rounded-full bg-green-50 shrink-0">
                <svg className="w-3 h-3 text-green-600" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
              </span>
              {c}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const FAQ_ITEMS = [
  {
    q: 'What documents do I need a passport photo for?',
    a: 'Passport applications and renewals, visa applications and permanent resident cards are the most common. Our free beta makes photos for US passports, US visas, US baby passports, Canadian passports and Canadian PR cards. Canada asks for a photo taken by a commercial photographer or studio, so check its official rules first.',
  },
  {
    q: 'How long does the whole process take?',
    a: 'About 60 seconds from upload to your digital download. Background removal, sizing and photo checks all happen automatically.',
  },
  {
    q: 'What makes a passport photo get rejected?',
    a: 'The most common reasons: incorrect size, head too small or too large in the frame, glasses, shadows on face or background, non-white background, eyes not fully open, and photos older than 6 months.',
  },
  {
    q: 'Can I use a selfie?',
    a: "Yes. Take a selfie against any background — we automatically replace it with a plain white one. Make sure you're in good light, facing the camera directly.",
  },
  {
    q: 'What format do I receive my photos in?',
    a: FEATURES.FREE_BETA
      ? 'One JPEG photo, sized to the official dimensions of your document: 2×2 inches for US documents or 50×70 mm for Canadian ones. The free beta does not include a PDF or a print sheet.'
      : 'A high-resolution JPEG plus a print-ready 4×6 PDF with multiple copies tiled. The PDF is optimized for pharmacy printing.',
  },
  ...(FEATURES.FREE_BETA
    ? []
    : [
        {
          q: 'How does the CVS/Walgreens pickup work?',
          a: 'During checkout, enter your zip code and select a nearby store with photo printing. We upload your photos to that store. You get an email when ready — usually within 3 hours.',
        },
      ]),
  {
    q: 'Is my photo stored permanently?',
    a: FEATURES.FREE_BETA
      ? "No. In the free beta we don't store your photo. It goes to our server and to PhotoRoom, which removes the background, and the finished JPEG comes straight back to you."
      : 'No. All uploaded and processed photos are automatically deleted within 48 hours of your order being fulfilled.',
  },
  {
    q: 'Will my photo be accepted?',
    a: 'No online service can promise that. We size your photo to the official dimensions, make the background white, and run automatic checks on things like head position, eyes, glasses and lighting. This is a free beta, so your photo may or may not meet the official requirements. Please check it before you use it.',
  },
];

export default function HomePage() {
  const schemas = [
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: FAQ_ITEMS.map(({ q, a }) => ({
        '@type': 'Question',
        name: q,
        acceptedAnswer: { '@type': 'Answer', text: a },
      })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'Express Passport Photo — Digital Download',
      description: 'Free online passport photo with a white background, sized to the official dimensions. Digital JPEG download.',
      image: 'https://expresspassportphoto.com/og-image.png',
      brand: { '@type': 'Brand', name: 'Express Passport Photo' },
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        url: 'https://expresspassportphoto.com/upload',
      },
    },
  ];

  return (
    <>
      {schemas.map((s, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(s) }} />
      ))}

      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section className="overflow-x-clip bg-gradient-to-br from-brand-900 via-brand-800 to-brand-700 text-white">
        <div className="max-w-6xl mx-auto px-4 py-14 sm:py-20 grid lg:grid-cols-2 gap-10 lg:gap-16 items-center">
          {/* Left: copy */}
          <div>
            {/* Tagline badge */}
            <div className="inline-flex items-center gap-2 bg-white/10 backdrop-blur-sm text-brand-100 px-3 py-1.5 rounded-full text-sm font-medium mb-5 border border-white/20">
              <svg className="w-4 h-4 text-green-400 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
              Free beta: passport photos from your phone
            </div>

            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold tracking-tight leading-tight mb-4">
              Free online<br className="hidden sm:block" /> passport photos<br className="hidden sm:block" />{' '}
              <span className="text-brand-200">in 60 seconds</span>
            </h1>
            <p className="text-brand-100 text-lg mb-8 max-w-lg">
              Upload a selfie. We make the background white, size it to the official dimensions and
              run automatic checks. Free during our beta — please check your photo before you use it.
            </p>

            {/* CTA */}
            <div className="flex flex-col items-start gap-3">
              <Link
                href="/upload?autoscroll=1"
                className="inline-flex items-center gap-2 bg-white text-brand-800 font-extrabold px-8 py-4 rounded-2xl text-lg shadow-xl hover:bg-brand-50 transition-colors"
              >
                Get My Free Passport Photo
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
                </svg>
              </Link>

              <Link
                href="/photo-requirements"
                className="inline-flex items-center gap-2 border border-white/40 text-white font-semibold px-6 py-3 rounded-2xl text-base hover:bg-white/10 transition-colors"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4M12 3 4 6v6c0 4.5 3.4 7.6 8 9 4.6-1.4 8-4.5 8-9V6l-8-3Z" />
                </svg>
                View Photo Requirements
              </Link>
            </div>

            <div className="flex flex-wrap gap-4 mt-5 text-sm text-brand-200">
              <span className="flex items-center gap-1.5">
                <svg className="w-4 h-4 text-green-400" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
                No account required
              </span>
              <span className="flex items-center gap-1.5">
                <svg className="w-4 h-4 text-green-400" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
                Free during the beta
              </span>
              <span className="flex items-center gap-1.5">
                <svg className="w-4 h-4 text-green-400" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
                Official photo sizes
              </span>
            </div>
          </div>

          {/* Right: before/after */}
          <div className="flex justify-center">
            <BeforeAfterShowcase />
          </div>
        </div>
      </section>

      {/* ── How it works (native 3-step section) ─────────────────────────── */}
      <HowItWorks />

      {/* ── Document types ───────────────────────────────────────────────── */}
      <section className="bg-gray-50 py-16 px-4">
        <div className="max-w-5xl mx-auto">
          <h2 className="text-2xl sm:text-3xl font-bold text-center mb-3">Choose your document</h2>
          <p className="text-center text-gray-500 text-sm mb-10">Pick one and we&apos;ll size your photo for it</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            {[
              { id: 'us_passport', country: 'US' as const, name: 'US Passport', size: '2×2 in', href: '/us-passport-photo' },
              { id: 'us_visa', country: 'US' as const, name: 'US Visa', size: '2×2 in', href: '/upload?type=us_visa' },
              { id: 'baby_passport', country: 'US' as const, name: 'Baby Passport', size: '2×2 in', href: '/baby-passport-photo' },
              { id: 'canadian_passport', country: 'Canada' as const, name: 'Canadian Passport', size: '50×70mm', href: '/canada-passport-photo' },
              { id: 'canadian_pr_card', country: 'Canada' as const, name: 'Canadian PR Card', size: '50×70mm', href: '/upload?type=canadian_pr_card' },
            ].map(({ country, name, size, href }) => (
              <Link
                key={name}
                href={href}
                className="group bg-white rounded-2xl p-5 sm:p-6 shadow-sm hover:shadow-md border border-gray-100 hover:border-brand-200 transition-all text-center"
              >
                <div className="flex justify-center mb-3">
                  <Flag country={country} className="h-9 w-14" />
                </div>
                <p className="font-semibold text-sm sm:text-base group-hover:text-brand-600 transition-colors leading-snug">{name}</p>
                <p className="text-xs text-gray-500 mt-1">{size} · White bg</p>
                <div className="mt-3 text-xs text-brand-600 font-semibold opacity-0 group-hover:opacity-100 transition-opacity">
                  Get started →
                </div>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* ── Human Expert Review (trust · how-it-works · comparison · social proof) ─ */}
      {!FEATURES.FREE_BETA && <HumanReviewMarketing />}

      {/* ── Check your Expert Review status by Order ID ──────────────────────── */}
      {!FEATURES.FREE_BETA && <OrderStatusLookup />}

      {/* ── Compliance examples ──────────────────────────────────────────── */}
      <section className="max-w-6xl mx-auto px-4 py-16 sm:py-20">
        <div className="text-center mb-12 sm:mb-14">
          <p className="text-brand-600 text-sm font-semibold uppercase tracking-widest mb-2">Photo examples</p>
          <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-gray-900">
            What a compliant photo <span className="text-brand-600">looks like</span>
          </h2>
          <p className="text-gray-500 text-base mt-3">Use these examples as a guide when you check your own photo.</p>
        </div>
        <div className="flex flex-wrap justify-center gap-6 sm:gap-8">
          <PassportPhotoExample position="0%" label="US Passport" size="2×2 in" />
          <PassportPhotoExample position="50%" label="US Visa" size="2×2 in" />
          <PassportPhotoExample position="100%" label="Green Card" size="2×2 in" />
        </div>
      </section>

      {/* ── Social proof ─────────────────────────────────────────────────── */}
      <section className="bg-brand-900 text-white py-16">
        <div className="text-center mb-10 px-4">
          <p className="text-brand-200 text-sm font-semibold uppercase tracking-widest mb-2">What Customers Say</p>
          <h2 className="text-2xl sm:text-3xl font-bold">Passport photos made easy</h2>
        </div>
        <HomeReviewsMarquee />
      </section>

      {/* ── Why choose us ────────────────────────────────────────────────── */}
      <section className="max-w-5xl mx-auto px-4 py-16 sm:py-20">
        <h2 className="text-2xl sm:text-3xl font-bold text-center mb-10">Why choose Express Passport Photo</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 sm:gap-6">
          {[
            { icon: '🤖', title: 'AI-Powered', desc: 'Automatic background removal, plus checks on head position, eyes, glasses and lighting.' },
            { icon: '⚡', title: 'Instant Download', desc: 'Get your photo in under 60 seconds — any time, any day.' },
            FEATURES.FREE_BETA
              ? { icon: '🎁', title: 'Free During the Beta', desc: 'No payment and no card details. Just your photo.' }
              : { icon: '🏪', title: 'CVS/Walgreens Pickup', desc: 'Prefer physical prints? Pick up from 8,000+ locations near you.' },
            { icon: '📐', title: 'Official Photo Sizes', desc: 'Sized to 2×2 in for US documents, or 50×70 mm for Canadian ones.' },
            { icon: '👤', title: 'No Account Needed', desc: 'Just upload and download. Nothing to sign up for. It\'s easy.' },
            FEATURES.FREE_BETA
              ? { icon: '🔒', title: 'Photos Not Stored', desc: 'We send your finished photo straight back to you and keep no copy.' }
              : { icon: '🔒', title: 'Photos Deleted in 48hrs', desc: 'Your images are automatically removed after your order is fulfilled.' },
          ].map(({ icon, title, desc }) => (
            <div key={title} className="bg-white border border-gray-100 rounded-2xl p-5 shadow-sm hover:shadow-md transition-shadow">
              <div className="text-3xl mb-3" aria-hidden="true">{icon}</div>
              <h3 className="font-semibold text-gray-900 mb-1">{title}</h3>
              <p className="text-gray-500 text-sm leading-relaxed">{desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── Comparison table ─────────────────────────────────────────────── */}
      <section className="bg-gradient-to-b from-gray-50 to-white py-16 sm:py-24 px-4">
        <div className="max-w-5xl mx-auto">
          <div className="text-center mb-14 sm:mb-16">
            <p className="text-brand-600 text-sm font-semibold uppercase tracking-widest mb-2">Why Express Passport Photo</p>
            <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-gray-900">
              How we <span className="text-brand-600">compare</span>
            </h2>
          </div>

          {(() => {
            const Tick = () => (
              <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-green-100">
                <svg className="w-4 h-4 text-green-600" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
              </span>
            );
            const Cross = () => (
              <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-red-50">
                <svg className="w-3.5 h-3.5 text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 18L18 6M6 6l12 12" /></svg>
              </span>
            );
            const cell = (val: string | boolean, accent = false) => {
              if (typeof val === 'boolean') return val ? <Tick /> : <Cross />;
              return <span className={accent ? 'font-extrabold text-brand-700' : 'text-gray-500 text-sm'}>{val}</span>;
            };
            type Row = [string, string | boolean, string | boolean, string | boolean];
            const pickupRow: Row[] = FEATURES.FREE_BETA ? [] : [['Store pickup option', true, "You're already there", false]];
            const rows: Row[] = [
              ['Price', 'Free', '$15–$20', '$10–$15'],
              ['Wait time', '60 seconds', '30–60 min', '15–60 min'],
              ['Available 24/7', true, false, true],
              ['Automatic photo checks', true, false, '~50%'],
              ['Instant download', true, false, true],
              ...pickupRow,
              ['No account required', true, true, false],
            ];
            return (
              <div className="overflow-x-auto pt-5 pb-2">
                <table className="w-full border-separate border-spacing-0 min-w-[640px]">
                  <thead>
                    <tr>
                      <th className="text-left align-bottom p-5 font-semibold text-gray-500 text-sm w-1/4">Feature</th>
                      {/* Featured column header — lifts above the table */}
                      <th className="w-1/4 p-0 align-bottom">
                        <div className="relative bg-gradient-to-br from-brand-600 to-brand-700 text-white rounded-t-2xl px-4 pt-6 pb-5 shadow-xl shadow-brand-600/20">
                          <span className="absolute -top-3 left-1/2 -translate-x-1/2 bg-green-700 text-white text-[10px] font-bold uppercase tracking-wide px-3 py-1 rounded-full shadow-md whitespace-nowrap">
                            Best value
                          </span>
                          <div className="font-extrabold text-base leading-tight">Express<br />Passport Photo</div>
                          <div className="text-xs font-medium text-brand-100 mt-1">free during the beta</div>
                        </div>
                      </th>
                      <th className="w-1/4 p-5 align-bottom font-semibold text-gray-500 text-center">At a Pharmacy</th>
                      <th className="w-1/4 p-5 align-bottom font-semibold text-gray-500 text-center">Other Online</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(([feature, us, store, other], i) => {
                      const last = i === rows.length - 1;
                      return (
                        <tr key={feature} className="group">
                          <td className={`p-5 text-gray-600 font-medium text-sm ${!last ? 'border-b border-gray-100' : ''}`}>{feature}</td>
                          {/* Featured column body — tinted, ring, rounded bottom on last row */}
                          <td className={`p-5 text-center bg-brand-50 border-x-2 border-brand-100 ${last ? 'rounded-b-2xl border-b-2' : ''}`}>
                            <div className="flex items-center justify-center">{cell(us, true)}</div>
                          </td>
                          <td className={`p-5 text-center ${!last ? 'border-b border-gray-100' : ''}`}>
                            <div className="flex items-center justify-center">{cell(store)}</div>
                          </td>
                          <td className={`p-5 text-center ${!last ? 'border-b border-gray-100' : ''}`}>
                            <div className="flex items-center justify-center">{cell(other)}</div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })()}
        </div>
      </section>

      {/* ── Pricing ──────────────────────────────────────────────────────── */}
      <section className="max-w-4xl mx-auto px-4 py-16 sm:py-20">
        <h2 className="text-2xl sm:text-3xl font-bold text-center mb-2">Simple, transparent pricing</h2>
        <p className="text-center text-gray-500 text-sm mb-10">No subscriptions. No surprises. No account required.</p>
        {FEATURES.FREE_BETA ? (
          <div className="border-2 border-brand-600 rounded-2xl p-7 flex flex-col max-w-sm mx-auto">
            <p className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3">Digital Download</p>
            <p className="text-5xl font-extrabold mb-1">Free</p>
            <p className="text-gray-500 text-sm mb-5">One JPEG photo, free during the beta</p>
            <ul className="space-y-2 text-sm text-gray-600 mb-7 flex-1">
              {['No payment or card details', 'Sized to the official dimensions', 'White background and automatic checks'].map((f) => (
                <li key={f} className="flex items-center gap-2">
                  <svg className="w-4 h-4 text-green-500 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
                  {f}
                </li>
              ))}
            </ul>
            <Link href="/upload" className="block text-center bg-brand-600 text-white py-3 rounded-xl font-semibold hover:bg-brand-700 transition-colors">
              Get My Free Photo
            </Link>
          </div>
        ) : (
        <div className="grid sm:grid-cols-2 gap-6 max-w-2xl mx-auto">
          <div className="border border-gray-200 rounded-2xl p-7 flex flex-col">
            <p className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3">Digital Download</p>
            <p className="text-5xl font-extrabold mb-1">$0.99</p>
            <p className="text-gray-500 text-sm mb-5">High-res JPEG + print-ready 4×6 PDF</p>
            <ul className="space-y-2 text-sm text-gray-600 mb-7 flex-1">
              {['Instant email delivery', 'Print at any pharmacy or lab', 'Unlimited reprints'].map((f) => (
                <li key={f} className="flex items-center gap-2">
                  <svg className="w-4 h-4 text-green-500 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
                  {f}
                </li>
              ))}
            </ul>
            <Link href="/upload" className="block text-center bg-brand-600 text-white py-3 rounded-xl font-semibold hover:bg-brand-700 transition-colors">
              Get My Photo — $0.99
            </Link>
          </div>

          <div className="border-2 border-brand-600 rounded-2xl p-7 flex flex-col relative">
            <span className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-brand-600 text-white text-xs font-bold px-4 py-1 rounded-full whitespace-nowrap">
              MOST POPULAR
            </span>
            <p className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3">Printed &amp; Ready</p>
            <p className="text-5xl font-extrabold mb-1">$0.99</p>
            <p className="text-gray-500 text-sm mb-5">6 pics ready at CVS or Walgreens</p>
            <ul className="space-y-2 text-sm text-gray-600 mb-7 flex-1">
              {['Ready for pickup in ~3 hours', 'Professional photo paper', 'Digital copy included'].map((f) => (
                <li key={f} className="flex items-center gap-2">
                  <svg className="w-4 h-4 text-green-500 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
                  {f}
                </li>
              ))}
            </ul>
            <Link href="/upload" className="block text-center bg-brand-600 text-white py-3 rounded-xl font-semibold hover:bg-brand-700 transition-colors">
              Get Prints — $0.99
            </Link>
          </div>
        </div>
        )}

        {/* Beta note */}
        {FEATURES.FREE_BETA && (
          <div className="flex items-center justify-center gap-3 mt-8 p-4 bg-green-50 border border-green-100 rounded-2xl max-w-sm mx-auto">
            <div className="text-3xl" aria-hidden="true">🔍</div>
            <div>
              <p className="font-semibold text-green-800 text-sm">Please check your photo before you use it</p>
              <p className="text-green-700 text-xs mt-0.5">This is a free beta. Your photo may or may not meet the official requirements.</p>
            </div>
          </div>
        )}
      </section>

      {/* ── FAQ ──────────────────────────────────────────────────────────── */}
      <section className="bg-gray-50 py-16 px-4">
        <div className="max-w-3xl mx-auto">
          <h2 className="text-2xl sm:text-3xl font-bold text-center mb-10">Frequently asked questions</h2>
          <div className="space-y-3">
            {FAQ_ITEMS.map(({ q, a }) => (
              <details key={q} className="group bg-white border border-gray-200 rounded-xl overflow-hidden">
                <summary className="flex items-center justify-between px-5 py-4 cursor-pointer font-medium text-gray-900 hover:bg-gray-50 list-none">
                  <span>{q}</span>
                  <span className="ml-4 text-gray-500 group-open:rotate-180 transition-transform shrink-0" aria-hidden="true">▾</span>
                </summary>
                <p className="px-5 pb-5 text-sm text-gray-600 leading-relaxed">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ── Final CTA ────────────────────────────────────────────────────── */}
      <section className="bg-brand-800 text-white py-16 px-4 text-center">
        <h2 className="text-2xl sm:text-3xl font-bold mb-3">Ready to get your passport photo?</h2>
        <p className="text-brand-200 mb-8 text-sm">Free during the beta. Please check your photo before you use it.</p>
        <Link
          href="/upload?autoscroll=1"
          className="inline-flex items-center gap-2 bg-white text-brand-800 font-extrabold px-10 py-4 rounded-2xl text-lg shadow-xl hover:bg-brand-50 transition-colors"
        >
          Get My Free Passport Photo
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7"/>
          </svg>
        </Link>
        <p className="text-brand-300 text-xs mt-4">No account required · Instant download · Nothing to pay</p>
      </section>
    </>
  );
}
