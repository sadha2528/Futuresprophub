#!/usr/bin/env node
/**
 * Zero-dependency static SEO page generator for Futures Prop Compare.
 * Reads data/firms.json and generates:
 *   - firms/<slug>/index.html
 *   - compare/<firm-a>-vs-<firm-b>/index.html (curated matchups only)
 *   - Popular Head-to-Head link grid in index.html (between comment markers)
 *   - sitemap.xml & robots.txt verification
 *
 * Usage: node scripts/build-seo-pages.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DATA_PATH = path.join(ROOT, 'data', 'firms.json');
const INDEX_PATH = path.join(ROOT, 'index.html');
const SITEMAP_PATH = path.join(ROOT, 'sitemap.xml');
const ROBOTS_PATH = path.join(ROOT, 'robots.txt');

const dataset = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
const SITE_URL = dataset.siteUrl.replace(/\/+$/, '');
const LAST_MOD = dataset.lastVerified || '2026-12-22';
const LAST_MOD_LABEL = dataset.lastVerifiedLabel || LAST_MOD;
const FIRMS = dataset.firms.filter(f => (f.status || 'active') === 'active' && !String(f.name || '').toLowerCase().includes('closed'));
const FIRM_BY_SLUG = new Map(FIRMS.map(f => [f.slug, f]));
const MATCHUPS = (dataset.curatedMatchups || []).filter(([a, b]) => FIRM_BY_SLUG.has(a) && FIRM_BY_SLUG.has(b));

/* ── Formatting & Calculation Helpers ── */
function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtPrice(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '$0';
  return Number.isInteger(v)
    ? '$' + v.toLocaleString('en-US')
    : '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function parseActFee(p) {
  const s = String(p?.activationFee || '').trim();
  if (!s || /^none$/i.test(s) || /free/i.test(s) || /^\$0\b/i.test(s)) return 0;
  const m = s.match(/^\+?\$?([\d,]+(?:\.\d+)?)/);
  return m ? parseFloat(m[1].replace(/,/g, '')) : 0;
}

function parseMaxDD(p) {
  const m = String(p?.maxLoss || '').match(/\$?([\d,]+(?:\.\d+)?)/);
  return m ? parseFloat(m[1].replace(/,/g, '')) : 0;
}

function getAllInCost(p) {
  return Number(p?.price || 0) + parseActFee(p);
}

function getCostPer1KDD(p) {
  const dd = parseMaxDD(p);
  return dd > 0 ? getAllInCost(p) / (dd / 1000) : Infinity;
}

function isMonthly(f, p) {
  return String(p?.resetFee || '').includes('/mo') || f.id === 'topstep' || f.id === 'tpt' || f.id === 'tradentry';
}

function planPromo(f, p) {
  const code = (p && p.promoCode) || f.promoCode || '—';
  const pct = p && typeof p.promoPct === 'number' ? p.promoPct : (typeof f.promoPct === 'number' ? f.promoPct : 0);
  const list = Number((p && p.listPrice) || p?.price || 0);
  const final = Number(p?.price || 0);
  return { code, pct, list, final };
}

function formatDDType(p) {
  const raw = String(p?.maxLossType || '');
  const low = raw.toLowerCase();
  if (low.includes('static') && low.includes('eod')) return { short: 'EOD / Static', cls: 'static' };
  if (low.includes('static') || low.includes('fixed')) return { short: 'Static', cls: 'static' };
  if (low.includes('eod') && low.includes('intraday')) return { short: 'EOD → Intraday', cls: 'intraday' };
  if (low.includes('intraday')) return { short: 'Intraday', cls: 'intraday' };
  if (low.includes('eod') || low.includes('end of day')) return { short: 'EOD', cls: '' };
  return { short: raw || 'Trailing', cls: '' };
}

function sizeToken(lbl) {
  return String(lbl || '').replace(/[^0-9KM]/gi, '').toUpperCase();
}

function representativePlan(f, targetSize) {
  if (targetSize) {
    // Prefer lowest All-In Cost plan for the exact matching size
    const exact = f.plans.filter(p => sizeToken(p.label) === targetSize);
    if (exact.length > 0) {
      return [...exact].sort((a, b) => getAllInCost(a) - getAllInCost(b))[0];
    }
    return null;
  }
  return [...f.plans].sort((a, b) => getAllInCost(a) - getAllInCost(b))[0];
}

function bestPromo(f) {
  const withCode = f.plans.map(p => planPromo(f, p)).filter(pp => pp.code && pp.code !== '—');
  if (withCode.length === 0) return { code: f.promoCode || '—', pct: f.promoPct || 0 };
  return withCode.sort((a, b) => b.pct - a.pct)[0];
}

function firmUrl(slug) {
  return `${SITE_URL}/firms/${slug}/`;
}

function vsSlug(a, b) {
  return `${a}-vs-${b}`;
}

function vsUrl(a, b) {
  return `${SITE_URL}/compare/${vsSlug(a, b)}/`;
}

/* ── Shared HTML Shell Components ── */
function buildLogo(f, extraCls = '') {
  const fullBleed = f.logoFullBleed || String(f.logoUrl || '').startsWith('/assets/logos/');
  return `<div class="seo-logo ${fullBleed ? 'logo-fullbleed' : ''} ${extraCls}" style="background:${esc(f.logoBg)};">
    <img src="${esc(f.logoUrl || '')}" alt="${esc(f.name)} logo" loading="eager" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" onload="this.nextElementSibling.style.display='none';" />
    <span class="logo-fallback" style="color:${esc(f.logoColor || '#fff')};">${esc(f.logo || f.name.slice(0, 2).toUpperCase())}</span>
  </div>`;
}

function buildNav(activeKey) {
  const links = [
    { href: '/', label: 'Prop Firms', key: 'firms' },
    { href: '/#copiers', label: 'Trade Copiers', key: 'copiers' },
    { href: '/payout-calculator.html', label: 'Payout Calculator', key: 'calc' },
    { href: '/blog.html', label: 'Guides', key: 'blog' },
    { href: '/about.html', label: 'About', key: 'about' }
  ];
  const renderLinks = () => links.map(l =>
    `<a class="nav-link ${l.key === activeKey ? 'active' : ''}" href="${l.href}">${esc(l.label)}</a>`
  ).join('');
  return `<header class="site-nav">
  <div class="nav-inner">
    <a class="nav-logo" href="/">
      <div class="nav-logo-box"><img src="/main-logo.jpg" alt="Futures Prop Compare" /></div>
      <span class="logo-wordmark">
        <span class="lw-top">Futures prop</span>
        <span class="lw-bot">compare</span>
      </span>
    </a>
    <nav class="nav-links" aria-label="Primary">${renderLinks()}</nav>
    <button type="button" class="nav-hamburger" aria-label="Toggle navigation" aria-expanded="false" onclick="var n=this.closest('.site-nav');n.classList.toggle('nav-mobile-open');this.setAttribute('aria-expanded',n.classList.contains('nav-mobile-open'))">
      <span></span><span></span><span></span>
    </button>
  </div>
  <nav class="nav-mobile-menu" aria-label="Mobile">${renderLinks()}</nav>
</header>`;
}

function buildFooter() {
  return `<footer class="site-footer">
  <div class="footer-inner">
    <div class="footer-grid">
      <div>
        <a class="nav-logo" href="/">
          <div class="nav-logo-box"><img src="/main-logo.jpg" alt="Futures Prop Compare" /></div>
          <span class="logo-wordmark">
            <span class="lw-top">Futures prop</span>
            <span class="lw-bot">compare</span>
          </span>
        </a>
        <p class="footer-tagline">Independent comparison of the best futures prop firms — data-driven, trader-first, always free.</p>
      </div>
      <div>
        <div class="footer-title">Tools</div>
        <div class="footer-links">
          <a href="/">Compare Firms</a>
          <a href="/#h2h-section">Head-to-Head</a>
          <a href="/payout-calculator.html">Payout Calculator</a>
          <a href="/blog.html">Trading Guides</a>
        </div>
      </div>
      <div>
        <div class="footer-title">Company</div>
        <div class="footer-links">
          <a href="/about.html">About Us</a>
          <a href="/blog.html">Blog</a>
          <a href="/contact.html">Contact</a>
          <a href="/disclaimer.html">Disclaimer</a>
        </div>
      </div>
      <div>
        <div class="footer-title">Top Guides</div>
        <div class="footer-links">
          <a href="/compare-futures-prop-firms.html">Compare Prop Firms</a>
          <a href="/best-prop-firms-for-futures.html">Best Futures Firms</a>
          <a href="/futures-prop-firm-rules.html">Prop Firm Rules</a>
          <a href="/july-2026-prop-firm-industry-updates.html">Industry Updates</a>
        </div>
      </div>
      <div>
        <div class="footer-title">Legal</div>
        <div class="footer-links">
          <a href="/privacy.html">Privacy Policy</a>
          <a href="/terms.html">Terms &amp; Conditions</a>
          <a href="/disclaimer.html">Risk Disclaimer</a>
          <a href="/disclaimer.html">Affiliate Disclosure</a>
        </div>
      </div>
    </div>
    <div class="footer-disclaimer">
      <strong>Affiliate Disclosure:</strong> We may earn a commission when you sign up through links on this site — at no extra cost to you. This never affects our ratings or verified rule data. &middot; <strong>Not Financial Advice:</strong> Futures trading involves substantial risk of loss.
    </div>
    <div class="footer-copy">&copy; <span id="footer-year">2026</span> FuturesPropCompare. All rights reserved.</div>
  </div>
</footer>
<div class="seo-toast" id="seo-toast" role="status" aria-live="polite"></div>
<script src="/assets/seo-pages.js" defer></script>`;
}

function buildJsonLd({ canonicalUrl, title, description, breadcrumbs, faqs }) {
  const schema = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbs.map((b, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: b.name,
          item: b.url
        }))
      },
      {
        '@type': 'WebPage',
        '@id': `${canonicalUrl}#webpage`,
        url: canonicalUrl,
        name: title,
        description,
        dateModified: LAST_MOD,
        inLanguage: 'en-US',
        isPartOf: {
          '@type': 'WebSite',
          name: dataset.siteName || 'Futures Prop Compare',
          url: `${SITE_URL}/`
        }
      },
      {
        '@type': 'FAQPage',
        mainEntity: faqs.map(q => ({
          '@type': 'Question',
          name: q.q,
          acceptedAnswer: {
            '@type': 'Answer',
            text: q.a
          }
        }))
      }
    ]
  };
  return `<script type="application/ld+json">\n${JSON.stringify(schema, null, 2).replace(/<\//g, '<\\/')}\n</script>`;
}

function renderDocument({ canonicalUrl, title, description, activeNav, breadcrumbs, bodyHtml, faqs }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <meta name="robots" content="index, follow" />
  <link rel="canonical" href="${esc(canonicalUrl)}" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="${esc(dataset.siteName || 'Futures Prop Compare')}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:url" content="${esc(canonicalUrl)}" />
  <meta property="og:image" content="${SITE_URL}/main-logo.jpg" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:site" content="@FPC_Deals" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=JetBrains+Mono:wght@500;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/assets/seo-pages.css" />
  ${buildJsonLd({ canonicalUrl, title, description, breadcrumbs, faqs })}
</head>
<body>
${buildNav(activeNav)}
<main class="seo-main">
  <nav class="breadcrumbs" aria-label="Breadcrumb">
    ${breadcrumbs.map((b, i) => i < breadcrumbs.length - 1
      ? `<a href="${esc(b.href)}">${esc(b.name)}</a><span class="bc-sep">/</span>`
      : `<span class="bc-current">${esc(b.name)}</span>`).join('')}
  </nav>
  ${bodyHtml}
</main>
${buildFooter()}
</body>
</html>
`;
}

function buildFaqHtml(faqs) {
  return `<section class="seo-section" aria-labelledby="faq-heading">
  <div class="seo-section-hdr">
    <h2 id="faq-heading">Frequently Asked Questions</h2>
    <p>Direct answers built from verified rules and pricing as of ${esc(LAST_MOD_LABEL)}.</p>
  </div>
  <div class="faq-list">
    ${faqs.map((item, idx) => `<details class="faq-item"${idx === 0 ? ' open' : ''}>
      <summary>${esc(item.q)}</summary>
      <div class="faq-answer">${esc(item.a)}</div>
    </details>`).join('\n    ')}
  </div>
</section>`;
}

function buildCtaBox(f, headingLabel = 'Verified Promo Code') {
  const promo = bestPromo(f);
  const hasCode = promo.code && promo.code !== '—';
  const ctaLabel = hasCode ? `Copy ${promo.code} &amp; Visit ${esc(f.name)} →` : `Visit ${esc(f.name)} →`;
  return `<aside class="cta-box">
  <div class="cta-box-eyebrow">● ${esc(headingLabel)}</div>
  ${hasCode ? `<div class="cta-code-row">
    <div>
      <div class="cta-code-val">${esc(promo.code)}</div>
      <div class="cta-code-pct">${promo.pct > 0 ? `${promo.pct}% OFF Verified` : esc(f.promoDiscount || 'Active Offer')}</div>
    </div>
    <button type="button" class="btn-copy-chip" data-copy-code="${esc(promo.code)}" data-copy-pct="${promo.pct}">Copy</button>
  </div>` : `<div class="cta-code-row"><span class="cta-code-val">No Code Needed</span></div>`}
  <a class="btn-cta-primary" href="${esc(f.affiliateUrl)}" target="_blank" rel="noopener noreferrer" data-cta-code="${esc(promo.code)}" data-cta-firm="${esc(f.name)}">${ctaLabel}</a>
  <p class="cta-note">${hasCode ? `Clicking copies ${esc(promo.code)} and opens ${esc(f.name)} in a new tab.` : `Opens ${esc(f.name)} in a new tab.`} Last verified ${esc(LAST_MOD_LABEL)}.</p>
</aside>`;
}

/* ── Firm Page Data Builders ── */
function buildFirmFaqs(f) {
  const cheapest = [...f.plans].sort((a, b) => getAllInCost(a) - getAllInCost(b))[0];
  const promo = bestPromo(f);
  const actFees = [...new Set(f.plans.map(p => parseActFee(p)))].sort((a, b) => a - b);
  const actText = actFees.every(v => v === 0)
    ? `${f.name} charges $0 activation fees across all ${f.plans.length} plans listed on this page (${cheapest.activationFee}).`
    : actFees.includes(0)
      ? `Activation fees at ${f.name} depend on the plan tier, ranging from $0 on fee-free options up to ${fmtPrice(Math.max(...actFees))} (${[...new Set(f.plans.map(p => p.activationFee))].join('; ')}).`
      : `${f.name} charges a funded activation fee starting at ${fmtPrice(actFees[0])} up to ${fmtPrice(actFees[actFees.length - 1])} (${[...new Set(f.plans.map(p => p.activationFee))].join('; ')}).`;

  const ddTypes = [...new Set(f.plans.map(p => p.maxLossType))];
  const newsYes = f.plans.some(p => p.news);
  const ovnYes = f.plans.some(p => p.overnight);
  const wkndYes = f.plans.some(p => p.weekend);
  const payoutFreqs = [...new Set(f.plans.map(p => p.payoutFreq))];
  const minDays = Math.min(...f.plans.map(p => Number(p.minPayoutDays ?? 0)));
  const minAmt = Math.min(...f.plans.map(p => Number(p.minPayoutAmount ?? 0)));
  const consistencies = [...new Set(f.plans.map(p => p.consistency))];

  return [
    {
      q: `Does ${f.name} charge an activation fee?`,
      a: actText
    },
    {
      q: `What type of drawdown does ${f.name} use?`,
      a: `${f.name} uses ${ddTypes.join(' and ')} depending on the account plan selected. Across its current tiers, maximum drawdown ranges from ${fmtPrice(Math.min(...f.plans.map(parseMaxDD)))} to ${fmtPrice(Math.max(...f.plans.map(parseMaxDD)))}.`
    },
    {
      q: `How fast are payouts at ${f.name} and what is the profit split?`,
      a: `${f.name} offers ${[...new Set(f.plans.map(p => p.profitSplit))].join(' / ')} profit splits with payout schedules of ${payoutFreqs.join(', ')}. Minimum payout requests start at $${minAmt} with as few as ${minDays} minimum qualifying day${minDays === 1 ? '' : 's'}.`
    },
    {
      q: `Does ${f.name} allow news trading, overnight holds, or weekend holds?`,
      a: `At ${f.name}, news trading is ${newsYes ? 'allowed (check plan-specific buffer windows)' : 'restricted on standard plans'}, overnight holds are ${ovnYes ? 'allowed' : 'not allowed'}, and weekend holds are ${wkndYes ? 'allowed' : 'not allowed'}.`
    },
    {
      q: `What is ${f.name}'s consistency rule and best current promo code?`,
      a: `Consistency requirements vary by tier: ${consistencies.join('; ')}.${promo.code && promo.code !== '—' ? ` The current verified promo code is ${promo.code}${promo.pct > 0 ? ` for ${promo.pct}% off` : ''}, bringing the lowest all-in entry cost to ${fmtPrice(getAllInCost(cheapest))}.` : ` Lowest all-in entry cost starts at ${fmtPrice(getAllInCost(cheapest))}.`}`
    }
  ];
}

function buildFirmProsCons(f) {
  const prosSet = new Set();
  const consSet = new Set();
  for (const p of f.plans) {
    for (const r of (p.rules || [])) {
      if (r.t === 'pass') prosSet.add(r.x);
      if (r.t === 'fail') consSet.add(r.x);
    }
  }
  const ddTypes = [...new Set(f.plans.map(p => formatDDType(p).short))].join(', ');
  const dllVals = [...new Set(f.plans.map(p => p.dailyLoss))];
  const bufVals = [...new Set(f.plans.map(p => p.bufferReq ? p.bufferAmt : 'None'))];
  const scaleVals = [...new Set(f.plans.map(p => p.scaling))];

  if (f.plans.every(p => parseActFee(p) === 0)) prosSet.add('$0 activation fee across every active plan.');
  if (f.plans.some(p => p.news)) prosSet.add('News trading is permitted (verify any ±window restrictions in plan rules).');
  if (f.plans.some(p => p.overnight)) prosSet.add('Overnight holds are allowed.');
  if (f.plans.every(p => !p.overnight)) consSet.add('Overnight and weekend holds are not allowed; positions must close before session cut-off.');

  if (prosSet.size === 0) prosSet.add(`Profit splits up to ${[...new Set(f.plans.map(p => p.profitSplit))].join(', ')} with ${ddTypes} drawdown.`);
  if (consSet.size === 0) consSet.add(`Review consistency (${[...new Set(f.plans.map(p => p.consistency))].join('; ')}) before requesting payouts.`);

  return {
    pros: [...prosSet].slice(0, 7),
    cons: [...consSet].slice(0, 7),
    summaryRows: [
      `Daily Loss Limit: ${dllVals.join(' / ')}`,
      `Drawdown Type: ${ddTypes}`,
      `Buffer Requirement: ${bufVals.slice(0, 3).join(' · ')}`,
      `Scaling: ${scaleVals.join(' · ')}`
    ]
  };
}

function generateFirmPage(f) {
  const canonicalUrl = firmUrl(f.slug);
  const promo = bestPromo(f);
  const sortedByAllIn = [...f.plans].sort((a, b) => getAllInCost(a) - getAllInCost(b));
  const cheapest = sortedByAllIn[0];
  const bestCdd = [...f.plans].sort((a, b) => getCostPer1KDD(a) - getCostPer1KDD(b))[0];
  const splits = [...new Set(f.plans.map(p => p.profitSplit))].join(' / ');
  const minAllIn = getAllInCost(cheapest);
  const hasZeroAct = f.plans.some(p => parseActFee(p) === 0);

  const title = `${f.name} Rules, Plans & Promo Code (2026) | Futures Prop Compare`;
  const description = `Compare all ${f.plans.length} ${f.name} plans (${fmtPrice(minAllIn)} lowest all-in cost, ${splits} split, ${hasZeroAct ? '$0 activation options' : cheapest.activationFee}).${promo.code && promo.code !== '—' ? ` Verified code ${promo.code}${promo.pct > 0 ? ` saves ${promo.pct}%` : ''}.` : ''} Full drawdown, consistency & payout breakdown.`;

  const breadcrumbs = [
    { name: 'Home', href: '/', url: `${SITE_URL}/` },
    { name: 'Prop Firms', href: '/#firms-section', url: `${SITE_URL}/#firms-section` },
    { name: f.name, href: `/firms/${f.slug}/`, url: canonicalUrl }
  ];

  const planRows = f.plans.map(p => {
    const pp = planPromo(f, p);
    const act = parseActFee(p);
    const allIn = getAllInCost(p);
    const cdd = getCostPer1KDD(p);
    const strong = Number.isFinite(cdd) && cdd < 50;
    const ddInfo = formatDDType(p);
    const mo = isMonthly(f, p);
    const tierName = p.planType ? `${p.planType} ${p.label}` : p.label;
    return `<tr>
      <td><strong>${esc(tierName)}</strong><br><span style="color:var(--muted);font-size:11px;">${esc(p.accountSize)}</span></td>
      <td class="mono">${fmtPrice(pp.final)}${mo ? '/mo' : ''}${pp.pct > 0 ? `<span class="strike">${fmtPrice(pp.list)}</span>` : ''}</td>
      <td><span class="${act === 0 ? 'pill-free' : 'pill-paid'}">${act === 0 ? '$0 Activation' : `+${fmtPrice(act)}`}</span></td>
      <td class="mono"><strong>${fmtPrice(allIn)}</strong></td>
      <td class="mono">${esc(p.maxLoss)}<span class="pill-dd ${ddInfo.cls}">${esc(ddInfo.short)}</span></td>
      <td class="mono">${Number.isFinite(cdd) ? fmtPrice(cdd) : '—'}${strong ? '<span class="pill-val">Strong Value</span>' : ''}</td>
      <td class="mono">${esc(p.profitTarget)}</td>
      <td class="mono" style="color:var(--green);font-weight:700;">${esc(p.profitSplit)}</td>
      <td style="font-size:11.5px;color:var(--sub);">${esc(p.payoutFreq)}</td>
    </tr>`;
  }).join('\n          ');

  const { pros, cons, summaryRows } = buildFirmProsCons(f);
  const faqs = buildFirmFaqs(f);

  const firmMatchups = MATCHUPS.filter(([a, b]) => a === f.slug || b === f.slug);
  const matchupCards = firmMatchups.map(([a, b]) => {
    const fA = FIRM_BY_SLUG.get(a);
    const fB = FIRM_BY_SLUG.get(b);
    return `<a class="link-card" href="/compare/${vsSlug(a, b)}/">
      <span class="link-card-title">${esc(fA.name)} vs ${esc(fB.name)}</span>
      <span class="link-card-sub">Compare pricing, drawdown &amp; payouts →</span>
    </a>`;
  }).join('\n      ');

  const bodyHtml = `<section class="seo-hero">
  <div>
    <div class="hero-brand-row">
      ${buildLogo(f)}
      <div class="hero-meta-pills">
        <span class="meta-pill rating">★ ${Number(f.rating).toFixed(1)} / 5.0</span>
        <span class="meta-pill verified">✓ Last verified ${esc(LAST_MOD_LABEL)}</span>
        <span class="meta-pill">${f.plans.length} Active Plans</span>
      </div>
    </div>
    <h1>${esc(f.name)} Rules, Plans &amp; Promo Code (2026)</h1>
    <p class="hero-summary">${esc(f.tagline)}. Below is every active plan tier with discounted pricing, activation fees, all-in cost to funded, cost per $1K drawdown, and verified rule terms.</p>
    <div class="hero-quick-stats">
      <div class="hqs-box"><div class="hqs-val good">${fmtPrice(minAllIn)}</div><div class="hqs-lbl">Lowest All-In Cost</div></div>
      <div class="hqs-box"><div class="hqs-val good">${fmtPrice(getCostPer1KDD(bestCdd))}</div><div class="hqs-lbl">Best Cost / $1K DD</div></div>
      <div class="hqs-box"><div class="hqs-val">${esc(cheapest.profitSplit)}</div><div class="hqs-lbl">Profit Split</div></div>
      <div class="hqs-box"><div class="hqs-val">${hasZeroAct ? '$0' : fmtPrice(parseActFee(cheapest))}</div><div class="hqs-lbl">Min Activation Fee</div></div>
    </div>
  </div>
  ${buildCtaBox(f, 'Verified 2026 Discount')}
</section>

<section class="seo-section" aria-labelledby="plans-heading">
  <div class="seo-section-hdr">
    <h2 id="plans-heading">Complete ${esc(f.name)} Plan &amp; Pricing Table</h2>
    <p>All-In Cost equals discounted evaluation price plus funded activation fee. Cost / $1K DD highlights strong value plans under $50 per $1,000 of drawdown.</p>
  </div>
  <div class="tbl-scroll">
    <table class="seo-tbl">
      <thead>
        <tr>
          <th>Plan / Size</th>
          <th>Discounted (Retail)</th>
          <th>Activation Fee</th>
          <th>All-In Cost</th>
          <th>Max Drawdown</th>
          <th>Cost / $1K DD</th>
          <th>Profit Target</th>
          <th>Profit Split</th>
          <th>Payout Speed</th>
        </tr>
      </thead>
      <tbody>
        ${planRows}
      </tbody>
    </table>
  </div>
</section>

<section class="seo-section" aria-labelledby="rules-heading">
  <div class="seo-section-hdr">
    <h2 id="rules-heading">${esc(f.name)} Rule Breakdown</h2>
    <p>${esc(summaryRows.join(' · '))}</p>
  </div>
  <div class="rules-2col">
    <div class="rule-panel pros">
      <h3>✓ What Works in Your Favor</h3>
      <ul class="rule-list">
        ${pros.map(item => `<li><span class="rule-dot">✓</span><span>${esc(item)}</span></li>`).join('\n        ')}
      </ul>
    </div>
    <div class="rule-panel cons">
      <h3>! Watch Out For</h3>
      <ul class="rule-list">
        ${cons.map(item => `<li><span class="rule-dot">!</span><span>${esc(item)}</span></li>`).join('\n        ')}
      </ul>
    </div>
  </div>
  <div class="platform-chips" aria-label="Supported platforms">
    ${f.platforms.map(pl => `<span class="plat-chip">${esc(pl)}</span>`).join('')}
    ${(f.paymentMethods || []).map(pm => `<span class="plat-chip">Payout: ${esc(pm)}</span>`).join('')}
  </div>
</section>

${buildFaqHtml(faqs)}

<section class="seo-section" aria-labelledby="compare-links-heading">
  <div class="seo-section-hdr">
    <h2 id="compare-links-heading">${esc(f.name)} Head-to-Head Comparisons</h2>
    <p>See how ${esc(f.name)} stacks up side by side against other top futures prop firms.</p>
  </div>
  <div class="links-grid">
    ${matchupCards || `<a class="link-card" href="/#h2h-section"><span class="link-card-title">Open Interactive Head-to-Head</span><span class="link-card-sub">Compare ${esc(f.name)} against any firm →</span></a>`}
  </div>
  <div class="back-row">
    <a class="btn-secondary" href="/">← Back to All Prop Firms Comparison</a>
    <a class="btn-secondary" href="/payout-calculator.html">Calculate ${esc(f.name)} Payouts →</a>
  </div>
</section>`;

  const outDir = path.join(ROOT, 'firms', f.slug);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, 'index.html'),
    renderDocument({ canonicalUrl, title, description, activeNav: 'firms', breadcrumbs, bodyHtml, faqs }),
    'utf8'
  );
  return canonicalUrl;
}

/* ── Versus Page Generator ── */
function computeVerdictReasons(fA, fB) {
  const bestA = representativePlan(fA);
  const bestB = representativePlan(fB);
  const p50A = representativePlan(fA, '50K') || bestA;
  const p50B = representativePlan(fB, '50K') || bestB;

  const reasonsA = [];
  const reasonsB = [];

  const allInA = getAllInCost(p50A);
  const allInB = getAllInCost(p50B);
  if (allInA < allInB) reasonsA.push(`Lower all-in 50K cost to funded (${fmtPrice(allInA)} vs ${fmtPrice(allInB)}).`);
  else if (allInB < allInA) reasonsB.push(`Lower all-in 50K cost to funded (${fmtPrice(allInB)} vs ${fmtPrice(allInA)}).`);

  const cddA = getCostPer1KDD(p50A);
  const cddB = getCostPer1KDD(p50B);
  if (cddA < cddB) reasonsA.push(`Better value per $1K drawdown (${fmtPrice(cddA)} vs ${fmtPrice(cddB)} on 50K).`);
  else if (cddB < cddA) reasonsB.push(`Better value per $1K drawdown (${fmtPrice(cddB)} vs ${fmtPrice(cddA)} on 50K).`);

  const actA = parseActFee(p50A);
  const actB = parseActFee(p50B);
  if (actA < actB) reasonsA.push(`Lower activation fee (${actA === 0 ? '$0' : fmtPrice(actA)} vs ${actB === 0 ? '$0' : fmtPrice(actB)}).`);
  else if (actB < actA) reasonsB.push(`Lower activation fee (${actB === 0 ? '$0' : fmtPrice(actB)} vs ${actA === 0 ? '$0' : fmtPrice(actA)}).`);

  const spA = parseInt(p50A.profitSplit, 10) || 0;
  const spB = parseInt(p50B.profitSplit, 10) || 0;
  if (spA > spB) reasonsA.push(`Higher headline profit split (${p50A.profitSplit} vs ${p50B.profitSplit}).`);
  else if (spB > spA) reasonsB.push(`Higher headline profit split (${p50B.profitSplit} vs ${p50A.profitSplit}).`);

  const eodA = /eod|static/i.test(p50A.maxLossType) && !/intraday/i.test(p50A.maxLossType);
  const eodB = /eod|static/i.test(p50B.maxLossType) && !/intraday/i.test(p50B.maxLossType);
  if (eodA && !eodB) reasonsA.push(`Uses EOD/Static drawdown instead of intraday trailing.`);
  else if (eodB && !eodA) reasonsB.push(`Uses EOD/Static drawdown instead of intraday trailing.`);

  if (p50A.minPayoutDays < p50B.minPayoutDays) reasonsA.push(`Faster payout eligibility (${p50A.minPayoutDays}d vs ${p50B.minPayoutDays}d min days).`);
  else if (p50B.minPayoutDays < p50A.minPayoutDays) reasonsB.push(`Faster payout eligibility (${p50B.minPayoutDays}d vs ${p50A.minPayoutDays}d min days).`);

  const noConsA = /none/i.test(p50A.consistency);
  const noConsB = /none/i.test(p50B.consistency);
  if (noConsA && !noConsB) reasonsA.push(`More flexible consistency rules (${p50A.consistency}).`);
  else if (noConsB && !noConsA) reasonsB.push(`More flexible consistency rules (${p50B.consistency}).`);

  if (p50A.news && !p50B.news) reasonsA.push('Allows news trading across standard rules.');
  else if (p50B.news && !p50A.news) reasonsB.push('Allows news trading across standard rules.');

  if (p50A.overnight && !p50B.overnight) reasonsA.push('Permits overnight holds.');
  else if (p50B.overnight && !p50A.overnight) reasonsB.push('Permits overnight holds.');

  if (reasonsA.length === 0) reasonsA.push(`Offers ${fA.plans.length} active plan tiers starting at ${fmtPrice(getAllInCost(bestA))} all-in with ${p50A.payoutFreq}.`);
  if (reasonsB.length === 0) reasonsB.push(`Offers ${fB.plans.length} active plan tiers starting at ${fmtPrice(getAllInCost(bestB))} all-in with ${p50B.payoutFreq}.`);

  return { reasonsA: reasonsA.slice(0, 4), reasonsB: reasonsB.slice(0, 4), p50A, p50B };
}

function buildVersusFaqs(fA, fB, p50A, p50B) {
  const actA = parseActFee(p50A);
  const actB = parseActFee(p50B);
  const allInA = getAllInCost(p50A);
  const allInB = getAllInCost(p50B);
  const promoA = bestPromo(fA);
  const promoB = bestPromo(fB);

  return [
    {
      q: `Is ${fA.name} or ${fB.name} cheaper all-in to get funded?`,
      a: `Comparing each firm's lowest-cost ${sizeToken(p50A.label)} / ${sizeToken(p50B.label)} tier, ${fA.name} costs ${fmtPrice(allInA)} all-in (${fmtPrice(p50A.price)} eval + ${actA === 0 ? '$0' : fmtPrice(actA)} activation) while ${fB.name} costs ${fmtPrice(allInB)} all-in (${fmtPrice(p50B.price)} eval + ${actB === 0 ? '$0' : fmtPrice(actB)} activation).`
    },
    {
      q: `How do drawdown rules compare between ${fA.name} and ${fB.name}?`,
      a: `On entry ${sizeToken(p50A.label)}/${sizeToken(p50B.label)} tiers, ${fA.name} uses ${p50A.maxLoss} ${p50A.maxLossType} (${fmtPrice(getCostPer1KDD(p50A))}/$1K DD), while ${fB.name} uses ${p50B.maxLoss} ${p50B.maxLossType} (${fmtPrice(getCostPer1KDD(p50B))}/$1K DD).`
    },
    {
      q: `Which firm pays out faster: ${fA.name} or ${fB.name}?`,
      a: `${fA.name} lists "${p50A.payoutFreq}" (${p50A.minPayoutDays} min day${p50A.minPayoutDays === 1 ? '' : 's'}, $${p50A.minPayoutAmount} min) at ${p50A.profitSplit}. ${fB.name} lists "${p50B.payoutFreq}" (${p50B.minPayoutDays} min day${p50B.minPayoutDays === 1 ? '' : 's'}, $${p50B.minPayoutAmount} min) at ${p50B.profitSplit}.`
    },
    {
      q: `How do consistency and news trading rules differ between ${fA.name} and ${fB.name}?`,
      a: `${fA.name} uses "${p50A.consistency}" with news trading ${p50A.news ? 'allowed' : 'restricted'}, whereas ${fB.name} uses "${p50B.consistency}" with news trading ${p50B.news ? 'allowed' : 'restricted'}.`
    },
    {
      q: `What are the best verified promo codes for ${fA.name} and ${fB.name}?`,
      a: `${fA.name}: ${promoA.code !== '—' ? `${promoA.code} (${promoA.pct}% off)` : 'no code required'}. ${fB.name}: ${promoB.code !== '—' ? `${promoB.code} (${promoB.pct}% off)` : 'no code required'}. Always confirm final pricing at checkout.`
    }
  ];
}

function generateVersusPage(slugA, slugB) {
  const fA = FIRM_BY_SLUG.get(slugA);
  const fB = FIRM_BY_SLUG.get(slugB);
  const pairSlug = vsSlug(slugA, slugB);
  const canonicalUrl = vsUrl(slugA, slugB);

  const matchingSizes = ['50K', '100K', '150K', '25K'].filter(sz =>
    representativePlan(fA, sz) && representativePlan(fB, sz)
  );
  const tableSizes = matchingSizes.length > 0 ? matchingSizes : ['50K'];

  const { reasonsA, reasonsB, p50A, p50B } = computeVerdictReasons(fA, fB);
  const faqs = buildVersusFaqs(fA, fB, p50A, p50B);

  const title = `${fA.name} vs ${fB.name} (2026): Rules, Pricing & Payout Comparison`;
  const description = `${fA.name} (${fmtPrice(getAllInCost(p50A))} all-in, ${p50A.profitSplit}) vs ${fB.name} (${fmtPrice(getAllInCost(p50B))} all-in, ${p50B.profitSplit}): side-by-side comparison across matching account sizes, drawdown types, activation fees, payout speeds, and verified promo codes.`;

  const breadcrumbs = [
    { name: 'Home', href: '/', url: `${SITE_URL}/` },
    { name: 'Compare', href: '/#h2h-section', url: `${SITE_URL}/#h2h-section` },
    { name: `${fA.name} vs ${fB.name}`, href: `/compare/${pairSlug}/`, url: canonicalUrl }
  ];

  const comparisonSections = tableSizes.map(sz => {
    const pA = representativePlan(fA, sz) || p50A;
    const pB = representativePlan(fB, sz) || p50B;
    const ppA = planPromo(fA, pA);
    const ppB = planPromo(fB, pB);
    const actA = parseActFee(pA);
    const actB = parseActFee(pB);
    const allInA = getAllInCost(pA);
    const allInB = getAllInCost(pB);
    const cddA = getCostPer1KDD(pA);
    const cddB = getCostPer1KDD(pB);
    const spA = parseInt(pA.profitSplit, 10) || 0;
    const spB = parseInt(pB.profitSplit, 10) || 0;
    const ddInfoA = formatDDType(pA);
    const ddInfoB = formatDDType(pB);
    const noDllA = /none/i.test(pA.dailyLoss);
    const noDllB = /none/i.test(pB.dailyLoss);
    const noConsA = /none/i.test(pA.consistency);
    const noConsB = /none/i.test(pB.consistency);

    const row = (label, valA, valB, winner) => `<tr>
      <td><strong>${esc(label)}</strong></td>
      <td class="${winner === 'A' ? 'win-cell' : ''}">${valA}</td>
      <td class="${winner === 'B' ? 'win-cell' : ''}">${valB}</td>
    </tr>`;

    return `<tr class="sec-row"><td colspan="3">${esc(sz)} Account Comparison (Lowest All-In Tier Each)</td></tr>
    ${row('Tier Compared', esc(pA.planType ? `${pA.planType} ${pA.label}` : pA.label), esc(pB.planType ? `${pB.planType} ${pB.label}` : pB.label), '')}
    ${row('Eval Price (Retail)', `<span class="mono">${fmtPrice(ppA.final)}</span>${ppA.pct > 0 ? `<span class="strike">${fmtPrice(ppA.list)}</span>` : ''}`, `<span class="mono">${fmtPrice(ppB.final)}</span>${ppB.pct > 0 ? `<span class="strike">${fmtPrice(ppB.list)}</span>` : ''}`, ppA.final < ppB.final ? 'A' : ppB.final < ppA.final ? 'B' : '')}
    ${row('Activation Fee', `<span class="${actA === 0 ? 'pill-free' : 'pill-paid'}">${actA === 0 ? '$0' : `+${fmtPrice(actA)}`}</span>`, `<span class="${actB === 0 ? 'pill-free' : 'pill-paid'}">${actB === 0 ? '$0' : `+${fmtPrice(actB)}`}</span>`, actA < actB ? 'A' : actB < actA ? 'B' : '')}
    ${row('All-In Cost to Funded', `<span class="mono"><strong>${fmtPrice(allInA)}</strong></span>`, `<span class="mono"><strong>${fmtPrice(allInB)}</strong></span>`, allInA < allInB ? 'A' : allInB < allInA ? 'B' : '')}
    ${row('Max Drawdown', `<span class="mono">${esc(pA.maxLoss)}</span><span class="pill-dd ${ddInfoA.cls}">${esc(ddInfoA.short)}</span>`, `<span class="mono">${esc(pB.maxLoss)}</span><span class="pill-dd ${ddInfoB.cls}">${esc(ddInfoB.short)}</span>`, '')}
    ${row('Cost / $1K DD', `<span class="mono">${fmtPrice(cddA)}</span>`, `<span class="mono">${fmtPrice(cddB)}</span>`, cddA < cddB ? 'A' : cddB < cddA ? 'B' : '')}
    ${row('Profit Split', `<span class="mono">${esc(pA.profitSplit)}</span>`, `<span class="mono">${esc(pB.profitSplit)}</span>`, spA > spB ? 'A' : spB > spA ? 'B' : '')}
    ${row('Daily Loss Limit', esc(pA.dailyLoss), esc(pB.dailyLoss), noDllA && !noDllB ? 'A' : noDllB && !noDllA ? 'B' : '')}
    ${row('Consistency', esc(pA.consistency), esc(pB.consistency), noConsA && !noConsB ? 'A' : noConsB && !noConsA ? 'B' : '')}
    ${row('Payout Speed / Min Days', `${esc(pA.payoutFreq)} (${pA.minPayoutDays}d)`, `${esc(pB.payoutFreq)} (${pB.minPayoutDays}d)`, pA.minPayoutDays < pB.minPayoutDays ? 'A' : pB.minPayoutDays < pA.minPayoutDays ? 'B' : '')}
    ${row('News / Overnight', `${pA.news ? 'News ✓' : 'News ✗'} · ${pA.overnight ? 'O/N ✓' : 'O/N ✗'}`, `${pB.news ? 'News ✓' : 'News ✗'} · ${pB.overnight ? 'O/N ✓' : 'O/N ✗'}`, (pA.news + pA.overnight) > (pB.news + pB.overnight) ? 'A' : (pB.news + pB.overnight) > (pA.news + pA.overnight) ? 'B' : '')}`;
  }).join('\n        ');

  const related = MATCHUPS.filter(([a, b]) =>
    vsSlug(a, b) !== pairSlug && (a === slugA || b === slugA || a === slugB || b === slugB)
  ).slice(0, 4);

  const bodyHtml = `<section class="seo-hero seo-hero-single">
  <div>
    <div class="hero-brand-row">
      ${buildLogo(fA)}
      <span style="font-weight:800;color:var(--violet);font-size:1.1rem;">VS</span>
      ${buildLogo(fB)}
      <div class="hero-meta-pills">
        <span class="meta-pill verified">✓ Last verified ${esc(LAST_MOD_LABEL)}</span>
        <span class="meta-pill rating">${esc(fA.name)} ${Number(fA.rating).toFixed(1)} · ${esc(fB.name)} ${Number(fB.rating).toFixed(1)}</span>
      </div>
    </div>
    <h1>${esc(fA.name)} vs ${esc(fB.name)} (2026): Rules, Pricing &amp; Payout Comparison</h1>
    <p class="hero-summary">Side-by-side comparison across matching account sizes (${esc(tableSizes.join(', '))}) using each firm's lowest all-in cost tier, verified promo codes, drawdown mechanics, and payout terms.</p>
  </div>
</section>

<section class="seo-section" aria-labelledby="verdict-heading">
  <div class="seo-section-hdr">
    <h2 id="verdict-heading">Quick Verdict</h2>
    <p>Key data-driven differences based on current verified plan rules.</p>
  </div>
  <div class="verdict-2col">
    <div class="verdict-card">
      <h3>${buildLogo(fA)}<span>Choose ${esc(fA.name)} if…</span></h3>
      <ul class="verdict-list">
        ${reasonsA.map(r => `<li><span class="verdict-check">✓</span><span>${esc(r)}</span></li>`).join('\n        ')}
      </ul>
    </div>
    <div class="verdict-card">
      <h3>${buildLogo(fB)}<span>Choose ${esc(fB.name)} if…</span></h3>
      <ul class="verdict-list">
        ${reasonsB.map(r => `<li><span class="verdict-check">✓</span><span>${esc(r)}</span></li>`).join('\n        ')}
      </ul>
    </div>
  </div>
</section>

<section class="seo-section" aria-labelledby="matrix-heading">
  <div class="seo-section-hdr">
    <h2 id="matrix-heading">Side-by-Side Comparison by Account Size</h2>
    <p>Highlighted green cells indicate the advantage on cost, Cost / $1K DD, split, payout eligibility, or fewer restrictions.</p>
  </div>
  <div class="size-badge-bar">
    ${tableSizes.map(sz => `<span class="vs-summary-pill">${esc(sz)} Matched</span>`).join('')}
  </div>
  <div class="tbl-scroll">
    <table class="seo-tbl">
      <thead>
        <tr>
          <th>Metric</th>
          <th>${esc(fA.name)}</th>
          <th>${esc(fB.name)}</th>
        </tr>
      </thead>
      <tbody>
        ${comparisonSections}
      </tbody>
    </table>
  </div>
</section>

<section class="seo-section" aria-labelledby="cta-heading">
  <div class="seo-section-hdr">
    <h2 id="cta-heading">Verified Promo Codes</h2>
    <p>Click either CTA to copy the active coupon code and open the firm in a new tab.</p>
  </div>
  <div class="dual-cta-grid">
    ${buildCtaBox(fA, `${fA.name} Verified Offer`)}
    ${buildCtaBox(fB, `${fB.name} Verified Offer`)}
  </div>
</section>

${buildFaqHtml(faqs)}

<section class="seo-section" aria-labelledby="related-heading">
  <div class="seo-section-hdr">
    <h2 id="related-heading">Full Reviews &amp; Related Comparisons</h2>
    <p>Dive deeper into each firm's full plan table or explore related head-to-head matchups.</p>
  </div>
  <div class="links-grid">
    <a class="link-card" href="/firms/${fA.slug}/">
      <span class="link-card-title">${esc(fA.name)} Full Review</span>
      <span class="link-card-sub">All ${fA.plans.length} plans, rules &amp; FAQ →</span>
    </a>
    <a class="link-card" href="/firms/${fB.slug}/">
      <span class="link-card-title">${esc(fB.name)} Full Review</span>
      <span class="link-card-sub">All ${fB.plans.length} plans, rules &amp; FAQ →</span>
    </a>
    ${related.map(([a, b]) => `<a class="link-card" href="/compare/${vsSlug(a, b)}/">
      <span class="link-card-title">${esc(FIRM_BY_SLUG.get(a).name)} vs ${esc(FIRM_BY_SLUG.get(b).name)}</span>
      <span class="link-card-sub">Side-by-side comparison →</span>
    </a>`).join('\n    ')}
  </div>
  <div class="back-row">
    <a class="btn-secondary" href="/">← Back to All Prop Firms</a>
    <a class="btn-secondary" href="/#h2h-section">Open Interactive Head-to-Head</a>
  </div>
</section>`;

  const outDir = path.join(ROOT, 'compare', pairSlug);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, 'index.html'),
    renderDocument({ canonicalUrl, title, description, activeNav: 'firms', breadcrumbs, bodyHtml, faqs }),
    'utf8'
  );
  return canonicalUrl;
}

/* ── Update Homepage Static Matchup Links & Counts ── */
function updateHomepage() {
  if (!fs.existsSync(INDEX_PATH)) return;
  let html = fs.readFileSync(INDEX_PATH, 'utf8');
  const totalPlans = FIRMS.reduce((sum, f) => sum + f.plans.length, 0);

  // Sync static hero/about counts
  html = html.replace(
    /✦ Updated December 2026 — \d+ Firms, \d+ Plans/,
    `✦ Updated December 2026 — ${FIRMS.length} Firms, ${totalPlans} Plans`
  );
  html = html.replace(
    /(<div class="stat-num" id="stat-firms-count">)\d+(<\/div>)/,
    `$1${FIRMS.length}$2`
  );
  html = html.replace(
    /(<div class="stat-num" id="stat-plans-count">)\d+(<\/div>)/,
    `$1${totalPlans}$2`
  );
  html = html.replace(
    /(<div class="about-stat-num" id="about-firms-count">)\d+(<\/div>)/,
    `$1${FIRMS.length}$2`
  );
  html = html.replace(
    /(<div class="about-stat-num" id="about-plans-count">)\d+(<\/div>)/,
    `$1${totalPlans}$2`
  );

  // Inject static crawlable "Popular Head-to-Head Comparisons" link grid between markers
  const startMark = '<!-- SEO_POPULAR_MATCHUPS_START -->';
  const endMark = '<!-- SEO_POPULAR_MATCHUPS_END -->';
  const sIdx = html.indexOf(startMark);
  const eIdx = html.indexOf(endMark);
  if (sIdx !== -1 && eIdx !== -1) {
    const cardsHtml = MATCHUPS.map(([a, b]) => {
      const fA = FIRM_BY_SLUG.get(a);
      const fB = FIRM_BY_SLUG.get(b);
      return `      <a class="popular-vs-card" href="/compare/${vsSlug(a, b)}/">
        <span class="pvs-title">${esc(fA.name)} <span class="pvs-vs">vs</span> ${esc(fB.name)}</span>
        <span class="pvs-sub">Rules, pricing &amp; payouts →</span>
      </a>`;
    }).join('\n');
    const block = `${startMark}
  <section class="popular-vs-section" aria-labelledby="popular-vs-heading">
    <div class="popular-vs-hdr">
      <h3 id="popular-vs-heading">Popular Head-to-Head Comparisons</h3>
      <p>Static side-by-side comparison guides across the most requested futures prop firm matchups.</p>
    </div>
    <div class="popular-vs-grid">
${cardsHtml}
    </div>
  </section>
  ${endMark}`;
    html = html.slice(0, sIdx) + block + html.slice(eIdx + endMark.length);
  }
  fs.writeFileSync(INDEX_PATH, html, 'utf8');
}

/* ── Update sitemap.xml & robots.txt ── */
function updateSitemap(firmUrls, vsUrls) {
  const staticEntries = [
    { loc: `${SITE_URL}/`, lastmod: LAST_MOD, changefreq: 'weekly', priority: '1.0' },
    { loc: `${SITE_URL}/payout-calculator.html`, lastmod: LAST_MOD, changefreq: 'monthly', priority: '0.8' },
    { loc: `${SITE_URL}/blog.html`, lastmod: LAST_MOD, changefreq: 'weekly', priority: '0.8' },
    { loc: `${SITE_URL}/compare-futures-prop-firms.html`, lastmod: '2026-07-02', changefreq: 'monthly', priority: '0.9' },
    { loc: `${SITE_URL}/best-prop-firms-for-futures.html`, lastmod: '2026-07-02', changefreq: 'monthly', priority: '0.9' },
    { loc: `${SITE_URL}/futures-prop-firm-rules.html`, lastmod: '2026-07-02', changefreq: 'monthly', priority: '0.8' },
    { loc: `${SITE_URL}/july-2026-prop-firm-industry-updates.html`, lastmod: '2026-09-01', changefreq: 'weekly', priority: '0.9' },
    { loc: `${SITE_URL}/otp-vs-monthly-subscriptions-futures-prop-firms.html`, lastmod: '2026-09-01', changefreq: 'weekly', priority: '0.9' },
    { loc: `${SITE_URL}/about.html`, lastmod: '2026-06-20', changefreq: 'monthly', priority: '0.7' },
    { loc: `${SITE_URL}/contact.html`, lastmod: '2026-09-02', changefreq: 'monthly', priority: '0.6' },
    { loc: `${SITE_URL}/privacy.html`, lastmod: '2026-09-02', changefreq: 'monthly', priority: '0.5' },
    { loc: `${SITE_URL}/terms.html`, lastmod: '2026-09-01', changefreq: 'monthly', priority: '0.5' },
    { loc: `${SITE_URL}/disclaimer.html`, lastmod: '2026-06-20', changefreq: 'monthly', priority: '0.5' },
    ...firmUrls.map(loc => ({ loc, lastmod: LAST_MOD, changefreq: 'weekly', priority: '0.9' })),
    ...vsUrls.map(loc => ({ loc, lastmod: LAST_MOD, changefreq: 'weekly', priority: '0.85' }))
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${staticEntries.map(e => `  <url>
    <loc>${e.loc}</loc>
    <lastmod>${e.lastmod}</lastmod>
    <changefreq>${e.changefreq}</changefreq>
    <priority>${e.priority}</priority>
  </url>`).join('\n')}
</urlset>
`;
  fs.writeFileSync(SITEMAP_PATH, xml, 'utf8');

  const expectedLine = `Sitemap: ${SITE_URL}/sitemap.xml`;
  let robots = fs.existsSync(ROBOTS_PATH) ? fs.readFileSync(ROBOTS_PATH, 'utf8') : 'User-agent: *\nAllow: /\n';
  if (!robots.includes(expectedLine)) {
    robots = robots.trimEnd() + '\n\n' + expectedLine + '\n';
    fs.writeFileSync(ROBOTS_PATH, robots, 'utf8');
  }
  return staticEntries.length;
}

/* ── Main Build Execution ── */
const firmUrls = FIRMS.map(f => generateFirmPage(f));
const vsUrls = MATCHUPS.map(([a, b]) => generateVersusPage(a, b));
updateHomepage();
const sitemapCount = updateSitemap(firmUrls, vsUrls);

console.log(`Built ${firmUrls.length} firm pages, ${vsUrls.length} curated versus pages, and sitemap.xml (${sitemapCount} URLs).`);
