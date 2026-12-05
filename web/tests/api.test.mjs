import test from "node:test";
import assert from "node:assert/strict";
import { errorResponse, jsonSafe, parseApiQuery, successResponse } from "../src/lib/api/http.ts";
import { csvCell, csvRow } from "../src/lib/api/csv.ts";

function request(query = "", pathname = "/api/v1/overview") {
  return new Request(`http://localhost${pathname}${query ? `?${query}` : ""}`);
}

test("API query parser normalizes repeated filters and transaction controls", () => {
  const parsed = parseApiQuery(request("startDate=2024-02-29&storeId=8&storeId=9&dayOfWeek=1&dayOfWeek=7&hour=6&timePeriod=Morning&rankingLimit=20", "/api/v1/products"), false, true);
  assert.equal(parsed.filters.startDate, "2024-02-29");
  assert.deepEqual(parsed.filters.storeIds, ["8", "9"]);
  assert.deepEqual(parsed.filters.dayOfWeeks, [1, 7]);
  assert.deepEqual(parsed.filters.hours, [6]);
  assert.deepEqual(parsed.filters.timePeriods, ["Morning"]);
  assert.equal(parsed.filters.granularity, "day");
  assert.equal(parsed.filters.rankingLimit, 20);
  assert.equal(parsed.transactions.page, 1);
  assert.equal(parsed.transactions.pageSize, 25);
});

test("API query parser rejects malformed, duplicate singleton, unknown and reversed parameters", () => {
  assert.throws(() => parseApiQuery(request("startDate=2023-02-29")));
  assert.throws(() => parseApiQuery(request("startDate=2024-02-01&startDate=2024-02-02")));
  assert.throws(() => parseApiQuery(request("startDate=2024-03-02&endDate=2024-03-01")));
  assert.throws(() => parseApiQuery(request("hour=24")));
  assert.throws(() => parseApiQuery(request("sortBy=transaction_id%3BDROP%20TABLE%20analytics.fact_transactions"), true));
  assert.throws(() => parseApiQuery(request("unknown=1")));
  assert.throws(() => parseApiQuery(request("pageSize=101"), true));
  assert.throws(() => parseApiQuery(request("rankingLimit=20")));
});

test("API query parser accepts valid empty-result and dynamic filter values", () => {
  const parsed = parseApiQuery(request("startDate=2024-02-29&endDate=2024-02-29&storeId=9223372036854775807"));
  assert.equal(parsed.filters.startDate, "2024-02-29");
  assert.deepEqual(parsed.filters.storeIds, ["9223372036854775807"]);
});

test("JSON serialization preserves exact integer identifiers and decimal values", async () => {
  assert.deepEqual(jsonSafe({ id: 9223372036854775807n, revenue: "698812.33", ratio: Number.NaN }), { id: "9223372036854775807", revenue: "698812.33", ratio: null });
  const response = successResponse({ revenue: "0.10", transactionId: 9223372036854775807n }, { page: 1 });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { data: { revenue: "0.10", transactionId: "9223372036854775807" }, meta: { page: 1 } });
});

test("unexpected API errors are sanitized and expose no internal diagnostic", async () => {
  const response = errorResponse(new Error("secret-host password=private SELECT * FROM analytics.fact_transactions"));
  assert.equal(response.status, 500);
  const body = await response.text();
  assert.match(body, /INTERNAL_ERROR/);
  assert.doesNotMatch(body, /secret-host|private|SELECT|fact_transactions/);
});

test("database connection failures have a generic unavailable response", async () => {
  class PostgresError extends Error {}
  const response = errorResponse(new PostgresError("private connection details"));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: { code: "DATABASE_UNAVAILABLE", message: "The requested data is temporarily unavailable.", details: [] } });
});

test("CSV values are escaped, Unicode-safe, and protected against formula injection", () => {
  assert.equal(csvCell('Café, "Roast"'), '"Café, ""Roast"""');
  assert.equal(csvCell(" =1+1"), '"\' =1+1"');
  assert.equal(csvCell("-cmd"), '"\'-cmd"');
  assert.equal(csvRow(["value", "text"]), '"value","text"\r\n');
});
