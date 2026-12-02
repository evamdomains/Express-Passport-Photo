import type { MetadataRoute } from 'next';

// Served at /robots.txt. The site previously had no robots.txt at all.
// Transactional / private routes are kept out of the crawl; they also carry
// `robots: noindex` in their page metadata.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/api/',
          '/admin',
          '/checkout',
          '/editor',
          '/order-confirmation',
          '/download/',
          '/review/',
          '/review-status',
        ],
      },
    ],
    sitemap: 'https://expresspassportphoto.com/sitemap.xml',
    host: 'https://expresspassportphoto.com',
  };
}
