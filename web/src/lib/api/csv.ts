export const transactionExportColumns = [
  ["transaction_id", "transactionId"], ["transaction_date", "transactionDate"], ["transaction_time", "transactionTime"],
  ["transaction_qty", "transactionQty"], ["store_id", "storeId"], ["store_location", "storeLocation"],
  ["product_id", "productId"], ["unit_price", "unitPrice"], ["product_category", "productCategory"],
  ["product_type", "productType"], ["product_detail", "productDetail"], ["revenue", "revenue"],
  ["year", "year"], ["month", "month"], ["year_month", "yearMonth"], ["quarter", "quarter"],
  ["week", "week"], ["day_name", "dayName"], ["day_of_week", "dayOfWeek"], ["is_weekend", "isWeekend"],
  ["hour", "hour"], ["time_period", "timePeriod"],
] as const;

export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^[\s]*[=+@\-]/.test(value)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function csvRow(values: readonly unknown[]): string {
  return `${values.map(csvCell).join(",")}\r\n`;
}
