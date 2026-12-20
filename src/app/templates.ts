import { BusinessType, IntentType, OutlineItem, Section } from './model';
import { toTitleCase } from './text';

// Fallback templates, used when AI generation is off, busy or over its limit.
// Each builds clusters and supporting articles around a keyword (K), shaped
// for how that kind of business earns money. Square brackets mark
// placeholders to replace, such as [Area 1] or [Model A].

interface Ctx {
  k: string;
  inLocation: string;
  year: number;
}

type Title = (c: Ctx) => string;

interface TemplateNode {
  title: Title;
  intent: IntentType;
  section?: Section;
  children?: TemplateNode[];
}

const n = (title: Title, intent: IntentType, children: TemplateNode[] = [], section?: Section): TemplateNode => ({
  title,
  intent,
  section,
  children,
});
const s = (title: Title, intent: IntentType = 'informational') => n(title, intent);

const TEMPLATES: Record<BusinessType, TemplateNode[]> = {
  local: [
    n(c => `${c.k}${c.inLocation}`, 'transactional', [
      s(c => `${c.k} Prices${c.inLocation}`, 'commercial'),
      s(() => 'Emergency and Same-Day Appointments', 'transactional'),
      s(c => `${c.k} Reviews and Case Studies`, 'commercial'),
      s(() => 'Our Guarantees and Insurance', 'commercial'),
    ], 'core'),
    n(() => 'Areas We Cover', 'navigational', [
      s(c => `${c.k} in [Area 1]`, 'transactional'),
      s(c => `${c.k} in [Area 2]`, 'transactional'),
      s(c => `${c.k} in [Area 3]`, 'transactional'),
    ], 'core'),
    n(() => 'Choosing a Provider', 'commercial', [
      s(() => 'Questions to Ask Before You Book', 'commercial'),
      s(() => 'Licences and Certifications to Check', 'commercial'),
      s(() => 'How Quotes Are Worked Out', 'commercial'),
      s(() => 'What to Expect on the Day'),
    ], 'core'),
    n(c => `${c.k} Advice`, 'informational', [
      s(() => 'Common Problems and What Causes Them'),
      s(() => 'What You Can Safely Fix Yourself'),
      s(() => 'When to Call a Professional'),
      s(() => 'How to Prevent Problems'),
    ], 'outer'),
    n(() => 'About Us', 'navigational', [
      s(() => 'Meet the Team', 'navigational'),
      s(() => 'Customer Reviews', 'commercial'),
      s(() => 'Contact and Opening Hours', 'navigational'),
    ], 'core'),
  ],
  saas: [
    n(c => `${c.k} Features`, 'commercial', [
      s(c => `${c.k} Feature Overview`, 'commercial'),
      s(c => `${c.k} Integrations`, 'commercial'),
      s(c => `${c.k} Security and Compliance`, 'commercial'),
      s(c => `${c.k} Reporting and Analytics`, 'commercial'),
    ], 'core'),
    n(c => `${c.k} by Use Case`, 'commercial', [
      s(c => `${c.k} for Small Businesses`, 'commercial'),
      s(c => `${c.k} for Agencies`, 'commercial'),
      s(c => `${c.k} for Enterprise Teams`, 'commercial'),
      s(c => `${c.k} for [Industry]`, 'commercial'),
    ], 'core'),
    n(c => `${c.k} Comparisons`, 'commercial', [
      s(c => `Best ${c.k} in ${c.year}`, 'commercial'),
      s(c => `${c.k} Alternatives`, 'commercial'),
      s(() => '[Your Product] vs [Competitor]', 'commercial'),
      s(c => `Free vs Paid ${c.k}`, 'commercial'),
    ], 'core'),
    n(c => `${c.k} Pricing`, 'transactional', [
      s(c => `${c.k} Pricing Plans Explained`, 'transactional'),
      s(c => `${c.k} Free Trial`, 'transactional'),
      s(c => `${c.k} ROI Calculator`, 'commercial'),
    ], 'core'),
    n(c => `${c.k} Guides`, 'informational', [
      s(c => `What Is ${c.k}`),
      s(c => `How to Choose ${c.k}`, 'commercial'),
      s(c => `How to Implement ${c.k}`),
      s(c => `${c.k} Best Practices`),
    ], 'outer'),
    n(c => `${c.k} Glossary`, 'informational', [
      s(c => `${c.k} Terms Explained`),
      s(c => `${c.k} Metrics That Matter`),
    ], 'outer'),
  ],
  ecommerce: [
    n(c => `Shop ${c.k}`, 'transactional', [
      s(c => `[Subcategory] ${c.k}`, 'transactional'),
      s(c => `${c.k} for Men`, 'transactional'),
      s(c => `${c.k} for Women`, 'transactional'),
      s(c => `${c.k} Sale`, 'transactional'),
    ], 'core'),
    n(c => `${c.k} Buying Guides`, 'commercial', [
      s(c => `Best ${c.k} in ${c.year}`, 'commercial'),
      s(c => `How to Choose ${c.k}`, 'commercial'),
      s(c => `${c.k} Size Guide`, 'commercial'),
      s(c => `${c.k} for Beginners`, 'commercial'),
    ], 'core'),
    n(c => `${c.k} Comparisons`, 'commercial', [
      s(c => `${c.k} Brands Compared`, 'commercial'),
      s(c => `Budget vs Premium ${c.k}`, 'commercial'),
      s(() => '[Product A] vs [Product B]', 'commercial'),
    ], 'core'),
    n(c => `${c.k} Care and Use`, 'informational', [
      s(c => `How to Clean ${c.k}`),
      s(c => `How Long ${c.k} Last`),
      s(c => `How to Store ${c.k}`),
    ], 'outer'),
    n(c => `${c.k} Explained`, 'informational', [
      s(c => `Types of ${c.k}`),
      s(c => `${c.k} Materials Explained`),
      s(c => `${c.k} Features That Matter`, 'commercial'),
    ], 'outer'),
    n(() => 'Customer Help', 'navigational', [
      s(() => 'Delivery Options', 'navigational'),
      s(() => 'Returns and Exchanges', 'navigational'),
      s(c => `${c.k} FAQs`),
    ], 'core'),
  ],
  affiliate: [
    n(c => `Best ${c.k}`, 'commercial', [
      s(c => `Best ${c.k} in ${c.year}`, 'commercial'),
      s(c => `Best Budget ${c.k}`, 'commercial'),
      s(c => `Best ${c.k} for Beginners`, 'commercial'),
      s(c => `Best Premium ${c.k}`, 'commercial'),
    ], 'core'),
    n(c => `${c.k} Reviews`, 'commercial', [
      s(c => `[Brand] ${c.k} Review`, 'commercial'),
      s(() => '[Model] Review', 'commercial'),
      s(c => `How We Test ${c.k}`),
    ], 'core'),
    n(c => `${c.k} Comparisons`, 'commercial', [
      s(() => '[Model A] vs [Model B]', 'commercial'),
      s(c => `${c.k} Types Compared`, 'commercial'),
      s(c => `${c.k} Brands Compared`, 'commercial'),
    ], 'core'),
    n(c => `${c.k} Buying Guide`, 'commercial', [
      s(c => `How to Choose ${c.k}`, 'commercial'),
      s(c => `${c.k} Features That Matter`, 'commercial'),
      s(c => `${c.k} Prices Explained`, 'commercial'),
      s(c => `When to Buy ${c.k}`, 'commercial'),
    ], 'outer'),
    n(c => `Using ${c.k}`, 'informational', [
      s(c => `How to Use ${c.k}`),
      s(c => `${c.k} Maintenance`),
      s(c => `Common ${c.k} Problems`),
    ], 'outer'),
    n(c => `${c.k} Basics`, 'informational', [
      s(c => `${c.k} Explained`),
      s(c => `${c.k} Glossary`),
      s(c => `History of ${c.k}`),
    ], 'outer'),
  ],
  publisher: [
    n(c => `${c.k} Basics`, 'informational', [
      s(c => `What Is ${c.k}`),
      s(c => `${c.k} for Beginners`),
      s(c => `${c.k} Terms Explained`),
    ], 'outer'),
    n(c => `${c.k} How-To Guides`, 'informational', [
      s(c => `How to Get Started With ${c.k}`),
      s(c => `Step-by-Step ${c.k} Guides`),
      s(c => `Common ${c.k} Mistakes`),
    ], 'outer'),
    n(c => `${c.k} News and Trends`, 'informational', [
      s(c => `${c.k} Trends in ${c.year}`),
      s(c => `${c.k} Statistics`),
      s(c => `What’s Changing in ${c.k}`),
    ], 'outer'),
    n(c => `${c.k} Analysis`, 'informational', [
      s(c => `${c.k} Myths`),
      s(c => `Expert Views on ${c.k}`),
      s(c => `${c.k} Case Studies`),
    ], 'outer'),
    n(c => `${c.k} Tools and Resources`, 'commercial', [
      s(c => `Best ${c.k} Tools`, 'commercial'),
      s(c => `Free ${c.k} Templates`, 'commercial'),
      s(c => `${c.k} Calculators`, 'commercial'),
      s(c => `${c.k} Courses and Books`, 'commercial'),
    ], 'core'),
    n(() => 'Newsletter and Community', 'navigational', [
      s(c => `${c.k} Newsletter`, 'navigational'),
      s(() => 'Ask an Expert', 'navigational'),
      s(() => 'Reader Stories'),
    ], 'core'),
  ],
  other: [
    n(c => `What Is ${c.k}`, 'informational', [
      s(c => `${c.k} Definition & Meaning`),
      s(c => `History of ${c.k}`),
      s(c => `Why ${c.k} Matters`),
    ], 'outer'),
    n(c => `How to Use ${c.k}`, 'informational', [
      s(c => `${c.k} for Beginners`),
      s(c => `${c.k} Best Practices`),
      s(c => `Common ${c.k} Mistakes`),
      s(c => `${c.k} Tips & Tricks`),
    ], 'outer'),
    n(c => `Best ${c.k} Tools`, 'commercial', [
      s(c => `Top ${c.k} Software Compared`, 'commercial'),
      s(c => `Free vs Paid ${c.k} Tools`, 'commercial'),
      s(c => `${c.k} Tool Reviews`, 'transactional'),
    ], 'core'),
    n(c => `${c.k} Strategies`, 'informational', [
      s(c => `Advanced ${c.k} Techniques`),
      s(c => `${c.k} Case Studies`),
      s(c => `${c.k} ROI & Metrics`, 'commercial'),
    ], 'outer'),
  ],
};

function context(keyword: string, location = ''): Ctx {
  const place = location.trim();
  return { k: toTitleCase(keyword), inLocation: place ? ` in ${toTitleCase(place)}` : '', year: new Date().getFullYear() };
}

function build(node: TemplateNode, c: Ctx): OutlineItem {
  return {
    title: node.title(c),
    intent: node.intent,
    ...(node.section ? { section: node.section } : {}),
    children: (node.children ?? []).map(child => build(child, c)),
  };
}

/** Clusters and supporting articles for a pillar about `keyword`. */
export function businessTemplate(type: BusinessType, keyword: string, location = ''): OutlineItem[] {
  const c = context(keyword, location);
  return TEMPLATES[type].map(node => build(node, c));
}

export function templateClusterTitles(type: BusinessType, keyword: string, location = ''): string[] {
  const c = context(keyword, location);
  return TEMPLATES[type].map(node => node.title(c));
}

/** The Phase 1 generic template, kept for callers that don't know the business type. */
export function pillarTemplate(keyword: string): OutlineItem[] {
  return businessTemplate('other', keyword);
}
