"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { CalendarDays, ChevronDown, RotateCcw, SlidersHorizontal } from "lucide-react";
import {
  filterMetadataResponseSchema,
  readGlobalFilterDraft,
  updateGlobalFilterSearch,
  type FilterMetadata,
  type GlobalFilterDraft,
} from "@/lib/frontend/filters";
import { fetchApiData, shouldRetryApiRequest } from "@/lib/frontend/api-client";
import { queryKeys } from "@/lib/frontend/query-keys";
import styles from "./dashboard-shell.module.css";

const emptyDraft: GlobalFilterDraft = {
  startDate: "",
  endDate: "",
  storeIds: [],
  categories: [],
  productTypes: [],
  productIds: [],
  dayOfWeeks: [],
  dayType: "",
  hours: [],
  timePeriods: [],
};

type FilterOption = { value: string | number; label: string };

function optionsIncludingApplied(options: FilterOption[], selected: string[]): FilterOption[] {
  const known = new Set(options.map((option) => String(option.value)));
  const retained = selected.filter((value) => !known.has(value)).map((value) => ({ value, label: value }));
  return [...options, ...retained];
}

function MultiSelectField({
  label,
  options,
  selected,
  loading,
  onChange,
}: {
  label: string;
  options: FilterOption[];
  selected: string[];
  loading: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <details className={styles.filterMulti}>
      <summary aria-label={`${label}, ${selected.length} selected`}>
        <span>{label}</span>
        <span className={styles.filterCount}>{selected.length || "All"}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div className={styles.filterPopover}>
        {loading && options.length === 0 ? <p className={styles.filterHint}>Loading available options…</p> : null}
        {!loading && options.length === 0 ? <p className={styles.filterHint}>No options are currently available.</p> : null}
        {options.map((option) => {
          const value = String(option.value);
          return (
            <label className={styles.filterOption} key={value}>
              <input type="checkbox" checked={selected.includes(value)} onChange={() => onChange(value)} />
              <span>{option.label}</span>
            </label>
          );
        })}
      </div>
    </details>
  );
}

export function GlobalFilterBar({ currentSearch }: { currentSearch: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [draft, setDraft] = useState(() => readGlobalFilterDraft(new URLSearchParams(currentSearch)));
  const [dateError, setDateError] = useState("");
  const metadataQuery = useQuery({
    queryKey: queryKeys.filters(currentSearch),
    queryFn: ({ signal }) => {
      const filterSearch = queryKeys.filters(currentSearch)[1];
      return fetchApiData(`/api/v1/filters${filterSearch ? `?${filterSearch}` : ""}`, filterMetadataResponseSchema, signal);
    },
    staleTime: 30_000,
    retry: (failureCount, error) => shouldRetryApiRequest(failureCount, error),
  });
  const metadata: FilterMetadata | null = metadataQuery.data?.data ?? null;

  useEffect(() => {
    setDraft(readGlobalFilterDraft(new URLSearchParams(currentSearch)));
    setDateError("");
  }, [currentSearch]);

  function toggleValue(key: "storeIds" | "categories" | "productTypes" | "productIds" | "dayOfWeeks" | "hours" | "timePeriods", value: string) {
    setDraft((current) => ({
      ...current,
      [key]: current[key].includes(value)
        ? current[key].filter((item) => item !== value)
        : [...current[key], value],
    }));
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.startDate && draft.endDate && draft.startDate > draft.endDate) {
      setDateError("Tanggal mulai harus sama dengan atau sebelum tanggal akhir.");
      return;
    }

    setDateError("");
    const search = updateGlobalFilterSearch(currentSearch, draft);
    router.push(search ? `${pathname}?${search}` : pathname, { scroll: false });
  }

  function resetFilters() {
    setDraft(emptyDraft);
    setDateError("");
    const search = updateGlobalFilterSearch(currentSearch, emptyDraft);
    router.push(search ? `${pathname}?${search}` : pathname, { scroll: false });
  }

  const stores = optionsIncludingApplied(metadata?.filters.stores ?? [], draft.storeIds);
  const categories = optionsIncludingApplied(metadata?.filters.categories ?? [], draft.categories);
  const productTypes = optionsIncludingApplied(metadata?.filters.productTypes ?? [], draft.productTypes);
  const products = optionsIncludingApplied(metadata?.filters.products ?? [], draft.productIds);
  const weekdays = optionsIncludingApplied(metadata?.filters.weekdays ?? [], draft.dayOfWeeks);
  const hours = optionsIncludingApplied(metadata?.filters.hours ?? [], draft.hours);
  const periods = optionsIncludingApplied(metadata?.filters.timePeriods ?? [], draft.timePeriods);
  const coverage = metadata?.globalCoverage;
  const moreFilterCount = draft.productTypes.length + draft.productIds.length + draft.dayOfWeeks.length + draft.hours.length + draft.timePeriods.length + (draft.dayType ? 1 : 0);

  return (
    <section className={styles.filterRegion} aria-label="Global dashboard filters">
      <form className={styles.filterForm} onSubmit={applyFilters}>
        <div className={styles.filterDateGroup}>
          <span className={styles.filterLabel}><CalendarDays size={14} aria-hidden="true" /> Date range</span>
          <label className={styles.dateField}>
            <span className={styles.srOnly}>Start date</span>
            <input type="date" value={draft.startDate} onChange={(event) => setDraft((current) => ({ ...current, startDate: event.target.value }))} />
          </label>
          <span className={styles.dateSeparator} aria-hidden="true">to</span>
          <label className={styles.dateField}>
            <span className={styles.srOnly}>End date</span>
            <input type="date" value={draft.endDate} onChange={(event) => setDraft((current) => ({ ...current, endDate: event.target.value }))} />
          </label>
        </div>

        <div className={styles.filterMultiGroup}>
          <MultiSelectField label="Stores" options={stores} selected={draft.storeIds} loading={metadataQuery.isLoading} onChange={(value) => toggleValue("storeIds", value)} />
          <MultiSelectField label="Categories" options={categories} selected={draft.categories} loading={metadataQuery.isLoading} onChange={(value) => toggleValue("categories", value)} />
        </div>

        <details className={styles.moreFilters}>
          <summary aria-label={`More Filters${moreFilterCount ? `, ${moreFilterCount} selections` : ""}`}>
            <SlidersHorizontal size={14} aria-hidden="true" /> More Filters
            {moreFilterCount ? <span className={styles.moreFilterCount}>{moreFilterCount}</span> : null}
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className={styles.moreFiltersPanel}>
            <MultiSelectField label="Product types" options={productTypes} selected={draft.productTypes} loading={metadataQuery.isLoading} onChange={(value) => toggleValue("productTypes", value)} />
            <MultiSelectField label="Products" options={products} selected={draft.productIds} loading={metadataQuery.isLoading} onChange={(value) => toggleValue("productIds", value)} />
            <MultiSelectField label="Weekday" options={weekdays} selected={draft.dayOfWeeks} loading={metadataQuery.isLoading} onChange={(value) => toggleValue("dayOfWeeks", value)} />
            <label className={styles.dayTypeField}>
              <span className={styles.srOnly}>Day type</span>
              <select value={draft.dayType} onChange={(event) => setDraft((current) => ({ ...current, dayType: event.target.value as GlobalFilterDraft["dayType"] }))}>
                <option value="">All days</option>
                <option value="weekday">Weekdays</option>
                <option value="weekend">Weekends</option>
              </select>
            </label>
            <MultiSelectField label="Hour" options={hours} selected={draft.hours} loading={metadataQuery.isLoading} onChange={(value) => toggleValue("hours", value)} />
            <MultiSelectField label="Time period" options={periods} selected={draft.timePeriods} loading={metadataQuery.isLoading} onChange={(value) => toggleValue("timePeriods", value)} />
          </div>
        </details>

        <div className={styles.filterActions}>
          <button className={styles.resetFilters} type="button" onClick={resetFilters}><RotateCcw size={14} aria-hidden="true" /> Reset</button>
          <button className={styles.applyFilters} type="submit">Apply</button>
        </div>
      </form>

      <div className={styles.filterContext} aria-live="polite">
        {metadataQuery.isSuccess && coverage?.startDate && coverage.endDate ? (
          <span>Data coverage <strong>{coverage.startDate} – {coverage.endDate}</strong></span>
        ) : null}
        {metadataQuery.isSuccess && !coverage?.startDate ? <span>Belum ada tanggal transaksi yang tersedia.</span> : null}
        {metadataQuery.isLoading ? <span>Memuat pilihan filter...</span> : null}
        {metadataQuery.isError ? (
          <span className={styles.filterError}>Pilihan filter belum tersedia. Pilihan pada URL tetap tersimpan. <button type="button" onClick={() => void metadataQuery.refetch()}>Retry</button></span>
        ) : null}
        {dateError ? <span className={styles.filterError} role="alert">{dateError}</span> : null}
      </div>
    </section>
  );
}
