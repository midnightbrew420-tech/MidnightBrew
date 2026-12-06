// Match a Midnight Brew order item to a product of the Euphoria POS ("midnight" branch).
// "Latte (Iced)" -> "Iced Latte", "Hash Browns" -> "Hash Brown", "Popcorn Chicken" -> "Chicken Popcorn".

export type PosProduct = { id: number | string; name: string; stock: number | null };

// "Hash Browns" == "hash brown", "Honey lemon" == "Honey Lemon", ...
export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .join(" ");

// Names that are worded differently in the POS (normalised).
const ALIASES: Record<string, string> = {
  "popcorn chicken": "chicken popcorn",
};

export function matchProduct<P extends PosProduct>(item: { name: string; variant: string | null }, products: P[]): P | null {
  const suffix = item.name.match(/\((hot|iced?)\)\s*$/i)?.[1] ?? "";
  const base = item.name.replace(/\s*\((hot|iced?)\)\s*$/i, "").trim();
  const variant = (item.variant || suffix).toLowerCase();
  const b = ALIASES[norm(base)] ?? norm(base);
  const tries =
    variant === "hot" ? [`hot ${b}`, b] : variant.startsWith("ice") ? [`iced ${b}`, `ice ${b}`, b] : [b, `hot ${b}`, `iced ${b}`];
  const byName = new Map(products.map((p) => [norm(p.name), p]));
  for (const t of tries) {
    const p = byName.get(t);
    if (p) return p;
  }
  return null;
}
