import "server-only";

import type { AnalyticsFilters, DateRange, Granularity } from "@/types/analytics";

const DAY_MS = 86_400_000;

function utcDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function addCalendarDays(value: string, days: number): string {
  const date = utcDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function calendarDayCount(range: DateRange): number {
  return Math.floor((utcDate(range.endDate).getTime() - utcDate(range.startDate).getTime()) / DAY_MS) + 1;
}

export function isCompleteCalendarMonth(range: DateRange): boolean {
  const start = utcDate(range.startDate);
  const end = utcDate(range.endDate);
  const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0));
  return start.getUTCDate() === 1 && start.getUTCFullYear() === end.getUTCFullYear() && start.getUTCMonth() === end.getUTCMonth() && last.getTime() === end.getTime();
}

export function previousMonthRange(range: DateRange): DateRange {
  const start = utcDate(range.startDate);
  const previousMonthEnd = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 0));
  const previousMonthStart = new Date(Date.UTC(previousMonthEnd.getUTCFullYear(), previousMonthEnd.getUTCMonth(), 1));
  return { startDate: previousMonthStart.toISOString().slice(0, 10), endDate: previousMonthEnd.toISOString().slice(0, 10) };
}

export function previousEqualLengthRange(range: DateRange): DateRange {
  const days = calendarDayCount(range);
  const endDate = addCalendarDays(range.startDate, -1);
  return { startDate: addCalendarDays(endDate, -(days - 1)), endDate };
}

export function comparisonRange(range: DateRange): DateRange {
  return isCompleteCalendarMonth(range) ? previousMonthRange(range) : previousEqualLengthRange(range);
}

export function resolveEffectiveDateRange(
  filters: Pick<AnalyticsFilters, "startDate" | "endDate">,
  coverage: { startDate: string | null; endDate: string | null },
): DateRange | null {
  if (!coverage.startDate || !coverage.endDate) return null;
  const startDate = filters.startDate ?? coverage.startDate;
  const endDate = filters.endDate ?? coverage.endDate;
  return startDate <= endDate ? { startDate, endDate } : null;
}

export function latestFullCoveredMonth(coverage: { startDate: string | null; endDate: string | null }): DateRange | null {
  if (!coverage.startDate || !coverage.endDate) return null;
  let cursor = new Date(Date.UTC(Number(coverage.endDate.slice(0, 4)), Number(coverage.endDate.slice(5, 7)) - 1, 1));
  const earliest = utcDate(coverage.startDate);
  while (cursor.getTime() >= earliest.getTime()) {
    const first = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1));
    const last = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0));
    if (first >= earliest && last <= utcDate(coverage.endDate)) {
      return { startDate: first.toISOString().slice(0, 10), endDate: last.toISOString().slice(0, 10) };
    }
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 0));
  }
  return null;
}

export function periodStartSqlExpression(granularity: Granularity): string {
  const expressions: Record<Granularity, string> = {
    day: "calendar_day::date",
    week: "date_trunc('week', calendar_day)::date",
    month: "date_trunc('month', calendar_day)::date",
    quarter: "date_trunc('quarter', calendar_day)::date",
  };
  return expressions[granularity];
}

export function isoWeekLabel(dateValue: string): string {
  const date = utcDate(dateValue);
  const day = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - day + 3);
  const isoYear = date.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const firstThursdayDay = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstThursdayDay + 3);
  const week = 1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * DAY_MS));
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}
