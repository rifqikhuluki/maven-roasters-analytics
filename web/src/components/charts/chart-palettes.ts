export const sequentialChartPalette = {
  orange: "#F97316",
  lightOrange: "#FFA64D",
  peach: "#FFD2A6",
  palePeach: "#FFF3E7",
} as const;

export const categoryChartPalette: Readonly<Record<string, string>> = {
  coffee: "#F97316",
  tea: "#729B87",
  bakery: "#E9B65D",
  "drinking chocolate": "#9C7560",
  "coffee beans": "#819BB5",
  branded: "#A28CB5",
  "loose tea": "#B5BC79",
  flavours: "#D58B87",
  "packaged chocolate": "#9299A3",
};

function stableCategoryHash(category: string) {
  let hash = 2166136261;
  for (const character of category) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

export function categoryChartColor(category: string) {
  const normalized = category.trim().toLocaleLowerCase("en-US");
  const mappedColor = Object.hasOwn(categoryChartPalette, normalized) ? categoryChartPalette[normalized] : undefined;
  if (mappedColor) return mappedColor;

  const hash = stableCategoryHash(normalized);
  const hue = hash % 360;
  const saturation = 28 + ((hash >>> 8) % 10);
  const lightness = 42 + ((hash >>> 16) % 13);
  return `hsl(${hue} ${saturation}% ${lightness}%)`;
}
