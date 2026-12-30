import { need } from "./types.ts";

/** One thing to verify. Exactly one of equals, contains, absent and changes_by is set. */
export type Check = { id: string; what: string; after?: "reload"; equals?: string; contains?: string; absent?: string; changes_by?: number };

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

/** The one number in a text such as "Total: 1,234". Nepali digits count too. */
export function readNumber(text: string): number {
  const latin = text.replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966));
  const found = latin.match(/-?\d[\d,]*(?:\.\d+)?/g) ?? [];
  need(found.length === 1, `Point at an element with exactly one number. Found: "${clean(text).slice(0, 100)}"`);
  return Number(found[0]!.replaceAll(",", ""));
}

/** Compares the text of the page with the check. `before` is the earlier number, for changes_by. */
export function compare(check: Check, text: string, before?: number): { matched: boolean; expected: string } {
  const found = clean(text);
  if (check.equals !== undefined) return { matched: found === clean(check.equals), expected: `"${check.equals}"` };
  if (check.contains !== undefined) return { matched: found.includes(clean(check.contains)), expected: `contains "${check.contains}"` };
  if (check.absent !== undefined) return { matched: !found.includes(clean(check.absent)), expected: `"${check.absent}" is not on the page` };
  need(before !== undefined, `Check ${check.id} counts a change: run "qa case before" first.`);
  const expected = before + check.changes_by!;
  return { matched: Math.abs(readNumber(text) - expected) < 1e-9, expected: `${expected} (was ${before})` };
}
