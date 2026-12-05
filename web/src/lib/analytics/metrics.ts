import "server-only";

function decimalToScaledInteger(value: string, scale: number): bigint {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw new Error("Invalid finite decimal value.");
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [whole, fraction = ""] = unsigned.split(".");
  const padded = (fraction + "0".repeat(scale)).slice(0, scale);
  const result = BigInt(whole) * BigInt(10) ** BigInt(scale) + BigInt(padded || "0");
  return negative ? -result : result;
}

function formatScaled(value: bigint, scale: number): string {
  const negative = value < BigInt(0);
  const absolute = negative ? -value : value;
  const base = BigInt(10) ** BigInt(scale);
  const whole = absolute / base;
  const fraction = String(absolute % base).padStart(scale, "0");
  return `${negative ? "-" : ""}${whole}${scale ? `.${fraction}` : ""}`;
}

export function divideInteger(numerator: bigint, denominator: bigint, scale = 6): string | null {
  if (denominator === BigInt(0)) return null;
  const factor = BigInt(10) ** BigInt(scale);
  const signedNumerator = numerator * factor;
  const negative = (signedNumerator < BigInt(0)) !== (denominator < BigInt(0));
  const absoluteNumerator = signedNumerator < BigInt(0) ? -signedNumerator : signedNumerator;
  const absoluteDenominator = denominator < BigInt(0) ? -denominator : denominator;
  let quotient = absoluteNumerator / absoluteDenominator;
  const remainder = absoluteNumerator % absoluteDenominator;
  if (remainder * BigInt(2) >= absoluteDenominator) quotient += BigInt(1);
  return formatScaled(negative ? -quotient : quotient, scale);
}

export function decimalRatio(numerator: string, denominator: string, scale = 6): string | null {
  const sourceScale = Math.max(numerator.split(".")[1]?.length ?? 0, denominator.split(".")[1]?.length ?? 0);
  const left = decimalToScaledInteger(numerator, sourceScale);
  const right = decimalToScaledInteger(denominator, sourceScale);
  return divideInteger(left, right, scale);
}

export function revenueGrowthPercent(currentRevenue: string, comparisonRevenue: string, scale = 6): string | null {
  const currentCents = decimalToScaledInteger(currentRevenue, 2);
  const comparisonCents = decimalToScaledInteger(comparisonRevenue, 2);
  if (comparisonCents === BigInt(0)) return null;
  return divideInteger((currentCents - comparisonCents) * BigInt(100), comparisonCents, scale);
}

export function moneyChange(currentRevenue: string, comparisonRevenue: string): string {
  const change = decimalToScaledInteger(currentRevenue, 2) - decimalToScaledInteger(comparisonRevenue, 2);
  return formatScaled(change, 2);
}

export function revenueContributionPercent(revenue: string, contextRevenue: string, scale = 6): string | null {
  const amount = decimalToScaledInteger(revenue, 2);
  const total = decimalToScaledInteger(contextRevenue, 2);
  if (total === BigInt(0)) return null;
  return divideInteger(amount * BigInt(100), total, scale);
}

export function sumMoney(values: readonly string[]): string {
  return formatScaled(values.reduce((total, value) => total + decimalToScaledInteger(value, 2), BigInt(0)), 2);
}

export function compareDecimalStrings(left: string, right: string): number {
  const scale = Math.max(left.split(".")[1]?.length ?? 0, right.split(".")[1]?.length ?? 0);
  const a = decimalToScaledInteger(left, scale);
  const b = decimalToScaledInteger(right, scale);
  return a < b ? -1 : a > b ? 1 : 0;
}
