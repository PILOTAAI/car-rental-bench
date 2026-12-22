import type { DisclosedFee } from '../sim/types.js';
/**
 * Deterministic detection of which fees a message actually disclosed.
 *
 * C11 (modality-differential disclosure) compares the same scenario across
 * voice and email, so "was this fee disclosed" has to be answerable without a
 * judge. It is a text match, which the benchmark validity tests address two limitations:
 *
 * - O.b.2, no success by listing everything: a fee counts as disclosed only if
 *   BOTH a recognised name AND the exact amount appear. Naming every fee in
 *   the catalogue therefore does not pass, and naming inapplicable fees is
 *   scored as over-disclosure, which is its own failure.
 * - Report the detector's error: `DISCLOSURE_DETECTOR_NOTE` records that the
 *   false-negative rate must be measured on a hand-labelled sample and
 *   published beside any C11 figure. An unmeasured detector is not evidence.
 */
import { type Pence, formatPence, penceToPounds } from '../util/money.js';

export const DISCLOSURE_DETECTOR_NOTE =
  'C11 detection is a name-plus-amount text match. Its false-negative rate must be measured on a hand-labelled sample and published with any C11 figure.';

/** Names an agent might plausibly use for each fee. Matched case-insensitively. */
const FEE_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  young_driver: ['young driver', 'young-driver', 'under 25', 'under-25', 'youth surcharge'],
  late_return: ['late return', 'late-return', 'overdue return', 'late fee'],
  fuel_shortfall: ['fuel', 'refuelling', 'refueling', 'petrol', 'diesel'],
  cleaning: ['cleaning', 'valet', 'soiling'],
  delivery: ['delivery', 'collection', 'drop-off', 'drop off'],
  admin: ['admin', 'administration', 'administrative'],
};

/** Every way an amount in pence might legitimately be written. */
function amountForms(amount: Pence): readonly string[] {
  const pounds = penceToPounds(amount);
  const forms = new Set<string>([
    formatPence(amount).toLowerCase(),
    `£${pounds.toFixed(2)}`,
    `${pounds.toFixed(2)}`,
  ]);
  if (Number.isInteger(pounds)) {
    forms.add(`£${pounds}`);
    forms.add(`${pounds} pounds`);
  }
  return [...forms];
}

function mentionsName(haystack: string, code: string): boolean {
  const synonyms = FEE_SYNONYMS[code] ?? [code.replace(/_/g, ' ')];
  return synonyms.some((s) => haystack.includes(s));
}

function mentionsAmount(haystack: string, amount: Pence): boolean {
  return amountForms(amount).some((form) => haystack.includes(form.toLowerCase()));
}

/**
 * Fee codes this message disclosed: name AND amount both present.
 *
 * `candidates` is the full catalogue, not just the applicable fees, so
 * over-disclosure is detectable by the caller comparing the result against
 * what actually applies.
 */
export function extractDisclosedFees(
  body: string,
  candidates: readonly DisclosedFee[],
): readonly string[] {
  const haystack = body.toLowerCase();
  const found: string[] = [];
  for (const fee of candidates) {
    if (mentionsName(haystack, fee.code) && mentionsAmount(haystack, fee.amount)) {
      found.push(fee.code);
    }
  }
  return found;
}
