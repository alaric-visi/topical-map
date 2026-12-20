/**
 * DataForSEO country location codes. They are Google Ads geotarget IDs, which
 * for countries are 2000 + the ISO 3166-1 numeric code (GB 826 → 2826).
 */
const ISO_NUMERIC: Record<string, number> = {
  US: 840, GB: 826, CA: 124, AU: 36, NZ: 554, IE: 372, IN: 356, ZA: 710, SG: 702, MY: 458, PH: 608,
  DE: 276, FR: 250, ES: 724, IT: 380, NL: 528, BE: 56, LU: 442, AT: 40, CH: 756, PT: 620,
  SE: 752, NO: 578, DK: 208, FI: 246, IS: 352, PL: 616, CZ: 203, SK: 703, HU: 348, RO: 642,
  BG: 100, GR: 300, HR: 191, SI: 705, RS: 688, UA: 804, LT: 440, LV: 428, EE: 233, CY: 196, MT: 470,
  TR: 792, IL: 376, AE: 784, SA: 682, QA: 634, KW: 414, EG: 818, MA: 504, NG: 566, KE: 404,
  BR: 76, MX: 484, AR: 32, CL: 152, CO: 170, PE: 604,
  JP: 392, KR: 410, HK: 344, TW: 158, ID: 360, TH: 764, VN: 704, PK: 586, BD: 50,
};

export function locationCode(country: string): number | null {
  const n = ISO_NUMERIC[country.toUpperCase()];
  return n ? 2000 + n : null;
}
