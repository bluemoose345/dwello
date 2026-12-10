import type { CONTRACTOR_TRADES } from "@/modules/contractors/schema";

type Trade = (typeof CONTRACTOR_TRADES)[number];

const TRADE_WORDS: [Trade, RegExp][] = [
  ["masonry", /mason|brick|stone|concrete|foundation|tuckpoint|repoint/i],
  ["hvac", /hvac|heating|cooling|furnace|air condition|\bac\b/i],
  ["roofing", /roof/i],
  ["snow_removal", /snow/i],
  ["landscaping", /yard|lawn|landscap|tree|garden/i],
  ["plumbing", /plumb|drain/i],
  ["electrical", /electric/i],
  ["fire_safety", /fire|alarm|sprinkler/i],
  ["cleaning", /clean|maid|janitor|junk|haul/i],
  ["painting", /paint/i],
  ["flooring", /floor|carpet/i],
  ["appliances", /appliance/i],
  ["locksmith", /locksmith|\block/i],
  ["windows_doors", /window|door|glass|siding|exterior/i],
  ["pest_control", /pest|extermin/i],
  ["restoration", /restor|water damage/i],
];

/** Trades suggested by a company name, e.g. "Westside Roofing Co" → roofing. "Maintenance" alone means handyman. */
export function guessTrades(text: string): Trade[] {
  const trades = TRADE_WORDS.filter(([, pattern]) => pattern.test(text)).map(([trade]) => trade);
  if (trades.length === 0 && /handy|maintenance|repair/i.test(text)) trades.push("handyman");
  return trades;
}
