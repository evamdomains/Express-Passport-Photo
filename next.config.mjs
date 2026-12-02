/** @type {import('next').NextConfig} */

// Cache-Control for files in /public. Vercel serves these with max-age=0 by
// default, which PageSpeed flags as "Use efficient cache lifetimes".
//  - /images/optimized/* are build-time derivatives; give a new filename when
//    one changes, so they can be cached for a year as immutable.
//  - Everything else in /images, the ML models and the OG image keep their
//    names when edited, so they get a shorter (7-day) lifetime plus
//    stale-while-revalidate so a replaced file propagates within a week.
const LONG_IMMUTABLE = 'public, max-age=31536000, immutable';
const WEEK_SWR = 'public, max-age=604800, stale-while-revalidate=86400';

const nextConfig = {
  poweredByHeader: false,
  images: {
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 2678400, // 31 days for optimized /_next/image responses
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  },
  experimental: {
    // Inline the (small, Tailwind-purged) CSS into the HTML so it is no longer
    // a render-blocking network request — the biggest "Render-blocking
    // requests" item in PageSpeed on both mobile and desktop.
    inlineCss: true,
  },
  serverExternalPackages: ['sharp'],
  async headers() {
    return [
      { source: '/images/optimized/:path*', headers: [{ key: 'Cache-Control', value: LONG_IMMUTABLE }] },
      { source: '/images/backgrounds/:path*', headers: [{ key: 'Cache-Control', value: WEEK_SWR }] },
      { source: '/models/:path*', headers: [{ key: 'Cache-Control', value: WEEK_SWR }] },
      { source: '/og-image.png', headers: [{ key: 'Cache-Control', value: WEEK_SWR }] },
      {
        // Low-risk security headers (PageSpeed "Best Practices → Trust and safety").
        // A full CSP is intentionally not set here: Stripe + HubSpot need a
        // carefully tuned allow-list, and a wrong one would break checkout.
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(self)' },
        ],
      },
    ];
  },
};

export default nextConfig;
