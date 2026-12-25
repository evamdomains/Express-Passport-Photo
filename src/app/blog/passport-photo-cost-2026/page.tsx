import type { Metadata } from 'next';
import Link from 'next/link';

const CANONICAL = 'https://expresspassportphoto.com/blog/passport-photo-cost-2026';

export const metadata: Metadata = {
  title: { absolute: 'How Much Does a Passport Photo Cost in 2026? Price Guide' },
  description: 'Passport photo prices in 2026 run from free to $19.99. Compare CVS, Walgreens, UPS Store, AAA and online tools, and see what each option includes.',
  alternates: { canonical: CANONICAL },
  openGraph: {
    title: 'How Much Does a Passport Photo Cost in 2026?',
    description: 'CVS charges $14.99. Walgreens $16.99. UPS $19.99. Our online tool is free during its beta. Full price breakdown — and what each option includes.',
    url: CANONICAL,
    siteName: 'Express Passport Photo',
    type: 'article',
    publishedTime: '2026-09-08',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'How Much Does a Passport Photo Cost in 2026?',
    description: 'CVS charges $14.99. Walgreens $16.99. Our online tool is free during its beta. Full honest comparison.',
  },
};

const PROVIDERS = [
  { name: 'Express Passport Photo (AI)', price: 'Free (beta)', wait: 'About 1 min', check: 'Automatic AI', highlight: true },
  { name: 'CVS Studio', price: '$14.99', wait: '10–30 min', check: 'Manual' },
  { name: 'USPS', price: '$15.00', wait: '10–20 min', check: 'Manual' },
  { name: 'Walgreens Studio', price: '$16.99', wait: '10–30 min', check: 'Manual' },
  { name: 'FedEx Office', price: '$17.99', wait: '5–15 min', check: 'Manual' },
  { name: 'UPS Store', price: '$19.99', wait: '5–15 min', check: 'Manual' },
  { name: 'AAA (members only)', price: 'Free', wait: '10–20 min', check: 'Manual' },
];

const FAQ = [
  { q: 'How much does a passport photo cost at CVS?', a: 'CVS charges $14.99 for a passport photo in 2026. This includes two printed 2×2 inch photos. Not all CVS locations have a photo studio, so call ahead to confirm availability.' },
  { q: 'How much does a passport photo cost at Walgreens?', a: 'Walgreens charges $16.99 for a passport photo in 2026. This includes two printed photos. Wait times vary from 10 to 45 minutes depending on location and time of day.' },
  { q: 'What is the cheapest way to get a passport photo?', a: 'A free one. Express Passport Photo is free during its beta: you get one digital photo, which you check and print yourself. AAA members can also get free passport photos at AAA branches.' },
  { q: 'Can I take my own passport photo at home?', a: 'Yes. US government rules allow self-taken passport photos. The photo must meet strict requirements: white background, correct head size, neutral expression, eyes open, no glasses. An online tool can help with the background and the size, but always check the photo yourself before you use it.' },
  { q: 'Does a passport photo need to be professionally taken?', a: 'No. The US government does not require a professional photographer, but the photo must meet its requirements. The State Department also asks you not to change your photo with software, filters or AI. Tools like ours replace the background, so read the official requirements before you decide.' },
];

const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Article',
      headline: 'How Much Does a Passport Photo Cost in 2026? Honest Price Guide',
      description: 'Passport photo prices in 2026 run from free to $19.99. Compare CVS, Walgreens, UPS Store, AAA and online tools.',
      datePublished: '2026-09-08',
      dateModified: '2026-12-24',
      author: { '@type': 'Organization', name: 'Express Passport Photo', url: 'https://expresspassportphoto.com' },
      publisher: { '@type': 'Organization', name: 'Express Passport Photo', url: 'https://expresspassportphoto.com' },
      mainEntityOfPage: { '@type': 'WebPage', '@id': CANONICAL },
    },
    {
      '@type': 'FAQPage',
      mainEntity: FAQ.map(({ q, a }) => ({
        '@type': 'Question',
        name: q,
        acceptedAnswer: { '@type': 'Answer', text: a },
      })),
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://expresspassportphoto.com' },
        { '@type': 'ListItem', position: 2, name: 'Blog', item: 'https://expresspassportphoto.com/blog' },
        { '@type': 'ListItem', position: 3, name: 'Passport Photo Cost 2026', item: CANONICAL },
      ],
    },
  ],
};

export default function PassportPhotoCostPage() {
  return (
    <>
      <style>{`
        .blog-page { font-family: var(--font-inter), system-ui, sans-serif; background: #fff; min-height: 100vh; color: #374151; }

        /* Hero */
        .blog-hero { background: linear-gradient(135deg, #1B3A6B 0%, #1e4d9b 100%); padding: 56px 24px 64px; color: #fff; }
        .blog-hero-inner { max-width: 760px; margin: 0 auto; }
        .blog-back { display: inline-flex; align-items: center; gap: 6px; color: rgba(255,255,255,0.65); font-size: 13px; font-weight: 500; text-decoration: none; margin-bottom: 28px; transition: color 0.15s; }
        .blog-back:hover { color: #fff; }
        .blog-eyebrow { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; }
        .blog-tag { background: rgba(255,255,255,0.15); border: 1px solid rgba(255,255,255,0.25); color: #fff; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; padding: 4px 10px; border-radius: 100px; }
        .blog-meta { color: rgba(255,255,255,0.55); font-size: 13px; }
        .blog-h1 { font-family: var(--font-inter), system-ui, sans-serif;font-size: clamp(28px, 5vw, 42px); font-weight: 800; line-height: 1.2; color: #fff; margin: 0 0 18px; text-wrap: balance; }
        .blog-lead { font-size: 17px; line-height: 1.7; color: rgba(255,255,255,0.8); margin: 0; max-width: 600px; }

        /* Stat tiles in hero */
        .blog-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-top: 36px; }
        @media (max-width: 600px) { .blog-stats { grid-template-columns: repeat(2, 1fr); } }
        .blog-stat { background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.18); border-radius: 12px; padding: 16px; text-align: center; }
        .blog-stat-val { font-size: 22px; font-weight: 800; color: #fff; font-variant-numeric: tabular-nums; }
        .blog-stat-val.accent { color: #60A5FA; }
        .blog-stat-label { font-size: 11px; color: rgba(255,255,255,0.55); margin-top: 4px; font-weight: 500; letter-spacing: 0.03em; }

        /* Article body */
        .blog-body { max-width: 760px; margin: 0 auto; padding: 0 24px 80px; }

        /* TOC */
        .blog-toc { background: #fff; border: 1px solid #E2E8F0; border-radius: 16px; padding: 24px 28px; margin: 40px 0; }
        .blog-toc-title { font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #64748B; margin-bottom: 14px; }
        .blog-toc ol { margin: 0; padding: 0 0 0 18px; }
        .blog-toc li { font-size: 14px; color: #2563EB; padding: 3px 0; line-height: 1.5; }
        .blog-toc li::marker { color: #94A3B8; font-size: 12px; }

        /* Section */
        .blog-section { margin-top: 52px; }
        .blog-section-header { display: flex; align-items: flex-start; gap: 14px; margin-bottom: 20px; }
        .blog-section-num { flex-shrink: 0; width: 32px; height: 32px; background: #EFF6FF; border-radius: 8px; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 700; color: #2563EB; margin-top: 4px; }
        .blog-h2 { font-family: var(--font-inter), system-ui, sans-serif;font-size: clamp(20px, 3.5vw, 26px); font-weight: 700; color: #1B3A6B; line-height: 1.3; margin: 0; text-wrap: balance; }
        .blog-p { font-size: 16px; line-height: 1.75; color: #374151; margin: 0 0 16px; }
        .blog-p:last-child { margin-bottom: 0; }

        /* Table */
        .blog-table-wrap { overflow-x: auto; border-radius: 14px; border: 1px solid #E2E8F0; box-shadow: 0 1px 4px rgba(0,0,0,0.05); margin: 20px 0; }
        table.blog-table { width: 100%; border-collapse: collapse; font-size: 14px; }
        .blog-table thead tr { background: #F1F5F9; }
        .blog-table th { text-align: left; padding: 12px 16px; font-size: 11px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; color: #64748B; white-space: nowrap; }
        .blog-table td { padding: 13px 16px; border-top: 1px solid #F1F5F9; color: #374151; font-variant-numeric: tabular-nums; }
        .blog-table tr.best { background: #EFF6FF; }
        .blog-table tr.best td { border-top-color: #BFDBFE; }
        .blog-table tr.best td:first-child { border-left: 3px solid #2563EB; }
        .blog-table td.price { font-weight: 700; color: #1B3A6B; font-size: 15px; }
        .blog-table td.price.accent { color: #2563EB; }
        .blog-best-badge { display: inline-flex; background: #2563EB; color: #fff; font-size: 9px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; padding: 2px 7px; border-radius: 100px; margin-left: 8px; vertical-align: middle; }
        .blog-table-note { font-size: 12px; color: #94A3B8; margin-top: 8px; }

        /* Callout boxes */
        .callout { border-radius: 12px; padding: 18px 22px; margin: 24px 0; }
        .callout.tip { background: #EFF6FF; border-left: 4px solid #2563EB; }
        .callout.warning { background: #FFFBEB; border-left: 4px solid #F59E0B; }
        .callout.success { background: #F0FDF4; border-left: 4px solid #22C55E; }
        .callout-label { font-size: 10px; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; margin-bottom: 6px; }
        .callout.tip .callout-label { color: #2563EB; }
        .callout.warning .callout-label { color: #D97706; }
        .callout.success .callout-label { color: #16A34A; }
        .callout p { font-size: 15px; line-height: 1.65; margin: 0; color: #1E293B; }

        /* Steps */
        .steps { display: flex; flex-direction: column; gap: 12px; margin: 20px 0; }
        .step-item { display: flex; align-items: flex-start; gap: 14px; background: #fff; border: 1px solid #E2E8F0; border-radius: 12px; padding: 16px 18px; }
        .step-n { flex-shrink: 0; width: 28px; height: 28px; background: #1B3A6B; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 700; color: #fff; margin-top: 1px; }
        .step-body { font-size: 15px; line-height: 1.6; color: #374151; }

        /* Hidden cost items */
        .risk-list { display: flex; flex-direction: column; gap: 8px; margin: 16px 0; }
        .risk-item { display: flex; align-items: flex-start; gap: 12px; background: #fff; border: 1px solid #FEE2E2; border-radius: 10px; padding: 12px 16px; }
        .risk-icon { flex-shrink: 0; width: 20px; height: 20px; background: #FEE2E2; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin-top: 1px; }
        .risk-icon svg { width: 10px; height: 10px; stroke: #EF4444; }
        .risk-item span { font-size: 14px; color: #374151; line-height: 1.5; }

        /* FAQ */
        .faq-list { display: flex; flex-direction: column; gap: 8px; margin-top: 20px; }
        details.faq-item { background: #fff; border: 1px solid #E2E8F0; border-radius: 12px; overflow: hidden; transition: border-color 0.2s; }
        details.faq-item[open] { border-color: #BFDBFE; }
        details.faq-item summary { list-style: none; padding: 18px 20px; display: flex; justify-content: space-between; align-items: center; gap: 16px; cursor: pointer; font-size: 15px; font-weight: 600; color: #1B3A6B; line-height: 1.4; }
        details.faq-item summary::-webkit-details-marker { display: none; }
        .faq-chevron { flex-shrink: 0; width: 20px; height: 20px; stroke: #2563EB; transition: transform 0.2s; }
        details.faq-item[open] .faq-chevron { transform: rotate(180deg); }
        .faq-answer { padding: 0 20px 18px; font-size: 15px; line-height: 1.7; color: #4B5563; }

        /* Author */
        .blog-author { background: #fff; border: 1px solid #E2E8F0; border-radius: 14px; padding: 22px 24px; margin-top: 48px; }
        .blog-author-label { font-size: 10px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: #94A3B8; margin-bottom: 8px; }
        .blog-author-name { font-size: 15px; font-weight: 700; color: #1B3A6B; margin-bottom: 6px; }
        .blog-author-bio { font-size: 14px; color: #6B7280; line-height: 1.65; }

        /* CTA */
        .blog-cta { background: linear-gradient(135deg, #1B3A6B 0%, #1e4d9b 100%); border-radius: 20px; padding: 44px 36px; text-align: center; margin-top: 48px; }
        .blog-cta h2 { font-family: var(--font-inter), system-ui, sans-serif;font-size: clamp(22px, 4vw, 30px); font-weight: 800; color: #fff; margin: 0 0 12px; }
        .blog-cta p { font-size: 16px; color: rgba(255,255,255,0.75); margin: 0 0 28px; }
        .blog-cta-btn { display: inline-flex; align-items: center; gap: 8px; background: #fff; color: #1B3A6B; font-size: 15px; font-weight: 700; padding: 14px 28px; border-radius: 12px; text-decoration: none; transition: transform 0.15s, box-shadow 0.15s; box-shadow: 0 4px 14px rgba(0,0,0,0.15); }
        .blog-cta-btn:hover { transform: translateY(-2px); box-shadow: 0 8px 24px rgba(0,0,0,0.2); }

        /* Divider */
        .blog-divider { border: none; border-top: 1px solid #E2E8F0; margin: 48px 0 0; }

      `}</style>

      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      <div className="blog-page">
        {/* Hero */}
        <div className="blog-hero">
          <div className="blog-hero-inner">
            <nav aria-label="Breadcrumb" style={{marginBottom: 20}}>
              <ol style={{display:'flex', gap:6, fontSize:13, color:'rgba(255,255,255,0.55)', listStyle:'none', padding:0, margin:0, flexWrap:'wrap'}}>
                <li><Link href="/" style={{color:'rgba(255,255,255,0.55)', textDecoration:'none'}}>Home</Link></li>
                <li style={{opacity:0.4}}>›</li>
                <li><Link href="/blog" style={{color:'rgba(255,255,255,0.55)', textDecoration:'none'}}>Blog</Link></li>
                <li style={{opacity:0.4}}>›</li>
                <li style={{color:'rgba(255,255,255,0.8)', fontWeight:500}}>Passport Photo Cost 2026</li>
              </ol>
            </nav>
            <Link href="/blog" className="blog-back">
              <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7"/></svg>
              All guides
            </Link>
            <div className="blog-eyebrow">
              <span className="blog-tag">Cost &amp; Pricing</span>
              <span className="blog-meta">September 8, 2026 · 6 min read</span>
            </div>
            <h1 className="blog-h1">How Much Does a Passport Photo Cost in 2026? Honest Price Guide</h1>
            <p className="blog-lead">Prices range from free to $19.99. Before you drive to Walgreens or CVS, read this guide to understand exactly what you&apos;re paying for — and which option suits you.</p>
            <div className="blog-stats">
              <div className="blog-stat"><div className="blog-stat-val accent">Free</div><div className="blog-stat-label">Our Beta</div></div>
              <div className="blog-stat"><div className="blog-stat-val">$14.99</div><div className="blog-stat-label">CVS Studio</div></div>
              <div className="blog-stat"><div className="blog-stat-val">$16.99</div><div className="blog-stat-label">Walgreens</div></div>
              <div className="blog-stat"><div className="blog-stat-val">$19.99</div><div className="blog-stat-label">UPS Store</div></div>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="blog-body">

          {/* TOC */}
          <div className="blog-toc">
            <div className="blog-toc-title">Table of Contents</div>
            <ol>
              <li>Quick answer: what does a passport photo cost in 2026?</li>
              <li>Full comparison — all providers side by side</li>
              <li>CVS passport photo cost</li>
              <li>Walgreens passport photo cost</li>
              <li>UPS Store and FedEx passport photo cost</li>
              <li>AI passport photo services — the low-cost option</li>
              <li>Hidden costs nobody tells you about</li>
              <li>Frequently asked questions</li>
            </ol>
          </div>

          {/* Section 1 */}
          <div className="blog-section">
            <div className="blog-section-header">
              <div className="blog-section-num">1</div>
              <h2 className="blog-h2">Quick Answer: What Does a Passport Photo Cost in 2026?</h2>
            </div>
            <p className="blog-p">In 2026, a standard US passport photo (2×2 inches, white background) costs between <strong>nothing and $19.99</strong> depending on where you go. Online tools are usually the most affordable option, but you check and print the photo yourself. In-store studios at CVS and Walgreens charge $14–17 and typically require a 10–30 minute wait.</p>
            <div className="callout tip">
              <div className="callout-label">TIP</div>
              <p>If your priority is price, Express Passport Photo is free during its beta. You get one digital photo with a white background, sized to the official dimensions. Please check it against the official requirements before you use it.</p>
            </div>
          </div>

          {/* Section 2 */}
          <div className="blog-section">
            <div className="blog-section-header">
              <div className="blog-section-num">2</div>
              <h2 className="blog-h2">Full Comparison — All Providers Side by Side</h2>
            </div>
            <div className="blog-table-wrap">
              <table className="blog-table">
                <thead>
                  <tr>
                    <th>Provider</th>
                    <th>Price</th>
                    <th>Wait Time</th>
                    <th className="hidden sm:table-cell">Compliance Check</th>
                  </tr>
                </thead>
                <tbody>
                  {PROVIDERS.map((row) => (
                    <tr key={row.name} className={row.highlight ? 'best' : ''}>
                      <td style={{fontWeight: 600, color: '#1B3A6B'}}>
                        {row.name}
                        {row.highlight && <span className="blog-best-badge">Best Value</span>}
                      </td>
                      <td className={`price${row.highlight ? ' accent' : ''}`}>{row.price}</td>
                      <td>{row.wait}</td>
                      <td className="hidden sm:table-cell" style={{color: '#6B7280'}}>{row.check}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="blog-table-note">Prices current as of September 2026. In-store prices may vary by location.</p>
          </div>

          {/* Section 3 */}
          <div className="blog-section">
            <div className="blog-section-header">
              <div className="blog-section-num">3</div>
              <h2 className="blog-h2">CVS Passport Photo Cost</h2>
            </div>
            <p className="blog-p">CVS charges <strong>$14.99</strong> for a passport photo in 2026. This includes two printed 2×2 inch photos. Most CVS locations offer passport photo services during pharmacy hours, but not all locations have a dedicated photo studio — call ahead to confirm.</p>
            <p className="blog-p">If you already have a digital photo, printing it at a CVS photo counter usually costs much less than the studio price. Make sure it comes out at exactly 2×2 inches: photo kiosks often enlarge a picture to fill the sheet.</p>
          </div>

          {/* Section 4 */}
          <div className="blog-section">
            <div className="blog-section-header">
              <div className="blog-section-num">4</div>
              <h2 className="blog-h2">Walgreens Passport Photo Cost</h2>
            </div>
            <p className="blog-p">Walgreens charges <strong>$16.99</strong> for a passport photo in 2026. Like CVS, this includes two printed photos. Walgreens photo studios are available at most locations but wait times can vary significantly — up to 45 minutes during busy periods.</p>
            <p className="blog-p">Walgreens also offers an online photo service, but you still need to upload a photo that meets the requirements yourself. Preparing the photo at home first, then printing it at Walgreens, can be a cheaper approach.</p>
          </div>

          {/* Section 5 */}
          <div className="blog-section">
            <div className="blog-section-header">
              <div className="blog-section-num">5</div>
              <h2 className="blog-h2">UPS Store and FedEx Passport Photo Cost</h2>
            </div>
            <p className="blog-p">UPS Store charges <strong>$19.99</strong> and FedEx Office charges <strong>$17.99</strong> for passport photos in 2026. These are the most expensive options on the list. The only advantage is that most locations are open longer hours than pharmacy photo studios, and the wait is usually shorter.</p>
            <p className="blog-p">However, at $19.99 for two printed photos, UPS Store is the most expensive way to get a passport photo — and compliance is still not guaranteed.</p>
          </div>

          {/* Section 6 */}
          <div className="blog-section">
            <div className="blog-section-header">
              <div className="blog-section-num">6</div>
              <h2 className="blog-h2">AI Passport Photo Services — The Low-Cost Option</h2>
            </div>
            <p className="blog-p">AI passport photo services like Express Passport Photo work from a photo you take yourself. Here is how the process works:</p>
            <div className="steps">
              {[
                'You upload a selfie from your phone — any background works, but good lighting matters',
                'The AI removes the background and replaces it with a white one',
                'The AI checks head position, eye openness, face centering, and lighting automatically',
                'You download one JPEG, sized to the official dimensions',
                'You compare it with the official requirements before you print it or use it in an application',
              ].map((text, i) => (
                <div key={i} className="step-item">
                  <div className="step-n">{i + 1}</div>
                  <div className="step-body">{text}</div>
                </div>
              ))}
            </div>
            <div className="callout success" style={{marginTop: 24}}>
              <div className="callout-label">Free beta</div>
              <p><strong>Express Passport Photo is free during its beta.</strong> No online service can promise that a photo will be accepted, and neither can we. Please check yours before you use it.</p>
            </div>
          </div>

          {/* Section 7 */}
          <div className="blog-section">
            <div className="blog-section-header">
              <div className="blog-section-num">7</div>
              <h2 className="blog-h2">Hidden Costs Nobody Tells You About</h2>
            </div>
            <p className="blog-p">Before choosing based on price alone, consider these hidden costs of in-store passport photo services:</p>
            <div className="risk-list">
              {[
                'Driving time and gas — a 20-minute round trip adds real cost',
                'Wait time — 10–45 minutes at a studio',
                'Rejection risk — if the studio photo does not meet government specs, you pay again',
                'Reprint fees — some studios charge for a retake if the first attempt fails',
                'Parking — at busy pharmacy locations this is often paid',
              ].map((item) => (
                <div key={item} className="risk-item">
                  <div className="risk-icon">
                    <svg fill="none" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 18L18 6M6 6l12 12"/></svg>
                  </div>
                  <span>{item}</span>
                </div>
              ))}
            </div>
            <div className="callout warning" style={{marginTop: 20}}>
              <div className="callout-label">Bottom line</div>
              <p>When you factor in time and travel, making the photo at home can save you money and a trip. You do need to check and print it yourself.</p>
            </div>
          </div>

          {/* Section 8 — FAQ */}
          <hr className="blog-divider"/>
          <div className="blog-section">
            <h2 className="blog-h2" style={{marginBottom: 8}}>8. Frequently Asked Questions</h2>
            <div className="faq-list">
              {FAQ.map((item) => (
                <details key={item.q} className="faq-item">
                  <summary>
                    {item.q}
                    <svg className="faq-chevron" fill="none" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/></svg>
                  </summary>
                  <div className="faq-answer">{item.a}</div>
                </details>
              ))}
            </div>
          </div>

          {/* Internal links */}
          <div style={{background:'#F8FAFC', border:'1px solid #E2E8F0', borderRadius:14, padding:'20px 24px', marginTop:40}}>
            <div style={{fontSize:11, fontWeight:700, letterSpacing:'0.1em', textTransform:'uppercase', color:'#94A3B8', marginBottom:12}}>Related guides</div>
            <div style={{display:'flex', flexDirection:'column', gap:8}}>
              <Link href="/blog/how-to-take-passport-photo-at-home" style={{display:'flex', alignItems:'center', gap:8, fontSize:14, fontWeight:600, color:'#2563EB', textDecoration:'none'}}>
                <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7"/></svg>
                How to Take a Passport Photo at Home (Step-by-Step Guide)
              </Link>
              <Link href="/us-passport-photo" style={{display:'flex', alignItems:'center', gap:8, fontSize:14, fontWeight:600, color:'#2563EB', textDecoration:'none'}}>
                <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7"/></svg>
                US Passport Photo Requirements
              </Link>
              <Link href="/photo-requirements" style={{display:'flex', alignItems:'center', gap:8, fontSize:14, fontWeight:600, color:'#2563EB', textDecoration:'none'}}>
                <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7"/></svg>
                What Makes a Passport Photo Get Rejected?
              </Link>
            </div>
          </div>

          {/* Author */}
          <div className="blog-author">
            <div className="blog-author-label">Written by</div>
            <div className="blog-author-name">The Express Passport Photo Team</div>
            <div className="blog-author-bio">Express Passport Photo is a US-based AI passport photo service. Our tool sizes photos to the official dimensions, adds a white background and runs automatic checks. We wrote this pricing guide to help travelers make an informed decision before spending $15–20 at a studio.</div>
          </div>

          {/* CTA */}
          <div className="blog-cta">
            <h2>Make your passport photo for free</h2>
            <p>Free during our beta. White background, official size and automatic checks. Please check your photo before you use it.</p>
            <Link href="/upload" className="blog-cta-btn">
              Get started — free
              <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7"/></svg>
            </Link>
          </div>

        </div>
      </div>
    </>
  );
}
