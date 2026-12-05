"use client";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef, type SortingState, type VisibilityState } from "@tanstack/react-table";
import { useSearchParams } from "next/navigation";
import { ChevronDown, ChevronLeft, ChevronRight, Download, Search, X } from "lucide-react";
import { fetchApiData, getSafeApiErrorMessage, shouldRetryApiRequest } from "@/lib/frontend/api-client";
import { canonicalFilterSearch, queryKeys } from "@/lib/frontend/query-keys";
import { transactionDetailResponseSchema, transactionsResponseSchema, type TransactionRowData } from "@/lib/frontend/transactions-contract";
import styles from "./transactions-dashboard.module.css";

type SortKey = "transaction_id" | "transaction_date" | "transaction_time" | "transaction_qty" | "unit_price" | "revenue" | "store_location" | "product_category" | "product_type" | "product_detail";
type ColumnKey = "transactionId" | "transactionDate" | "transactionTime" | "storeLocation" | "productDetail" | "transactionQty" | "unitPrice" | "revenue" | "productCategory" | "productType" | "productId" | "storeId";

const columns: Array<{ key: ColumnKey; label: string; sort?: SortKey; numeric?: boolean }> = [
  { key: "transactionId", label: "Transaction ID", sort: "transaction_id" },
  { key: "transactionDate", label: "Date", sort: "transaction_date" },
  { key: "transactionTime", label: "Time", sort: "transaction_time" },
  { key: "storeLocation", label: "Store", sort: "store_location" },
  { key: "productDetail", label: "Product", sort: "product_detail" },
  { key: "transactionQty", label: "Quantity", sort: "transaction_qty", numeric: true },
  { key: "unitPrice", label: "Unit price", sort: "unit_price", numeric: true },
  { key: "revenue", label: "Revenue", sort: "revenue", numeric: true },
  { key: "productCategory", label: "Category", sort: "product_category" },
  { key: "productType", label: "Product type", sort: "product_type" },
  { key: "productId", label: "Product ID", numeric: true },
  { key: "storeId", label: "Store ID", numeric: true },
];

const initialVisibility: Record<ColumnKey, boolean> = {
  transactionId: true, transactionDate: true, transactionTime: false, storeLocation: true,
  productDetail: true, transactionQty: true, unitPrice: true, revenue: true,
  productCategory: false, productType: false, productId: false, storeId: false,
};

function money(value: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return "N/A";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  try {
    let cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    if (fraction[2] && fraction[2] >= "5") cents += 1n;
    return (negative && cents > 0n ? "-" : "") + "$" + (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + (cents % 100n).toString().padStart(2, "0");
  } catch { return "N/A"; }
}

function count(value: number | string) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value.toLocaleString("en-US") : "N/A";
  if (!/^\d+$/.test(value)) return "N/A";
  try { return BigInt(value).toLocaleString("en-US"); } catch { return "N/A"; }
}

function rowValue(row: TransactionRowData, key: ColumnKey) {
  switch (key) {
    case "transactionId": return row.transactionId;
    case "transactionDate": return row.transactionDate;
    case "transactionTime": return row.transactionTime;
    case "storeLocation": return row.storeLocation;
    case "productDetail": return row.productDetail;
    case "transactionQty": return count(row.transactionQty);
    case "unitPrice": return money(row.unitPrice);
    case "revenue": return money(row.revenue);
    case "productCategory": return row.productCategory;
    case "productType": return row.productType;
    case "productId": return row.productId;
    case "storeId": return row.storeId;
  }
}

function DetailDrawer({ transactionId, onClose, triggerRef }: { transactionId: string; onClose: () => void; triggerRef: RefObject<HTMLButtonElement | null> }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const detail = useQuery({
    queryKey: queryKeys.transactionDetail(transactionId),
    queryFn: ({ signal }) => fetchApiData("/api/v1/transactions/" + encodeURIComponent(transactionId), transactionDetailResponseSchema, signal),
    enabled: Boolean(transactionId), staleTime: 30_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false, retry: shouldRetryApiRequest,
  });
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      (triggerRef.current ?? previous)?.focus();
    };
  }, [onClose, triggerRef]);

  const row = detail.data?.data;
  const details: Array<[string, string]> = row ? [
    ["Transaction ID", row.transactionId], ["Date", row.transactionDate], ["Time", row.transactionTime],
    ["Quantity", count(row.transactionQty)], ["Store ID", row.storeId], ["Store", row.storeLocation],
    ["Product ID", row.productId], ["Product", row.productDetail], ["Category", row.productCategory],
    ["Product type", row.productType], ["Unit price", money(row.unitPrice)], ["Revenue", money(row.revenue)],
    ["Year", String(row.year)], ["Month", String(row.month)], ["Year month", row.yearMonth],
    ["Quarter", String(row.quarter)], ["ISO week", row.week], ["Day", row.dayName],
    ["ISO weekday", String(row.dayOfWeek)], ["Weekend", row.isWeekend ? "Yes" : "No"],
    ["Hour", String(row.hour).padStart(2, "0") + ":00"], ["Time period", row.timePeriod],
  ] : [];

  return <div className={styles.drawerBackdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <aside className={styles.drawer} role="dialog" aria-modal="true" aria-labelledby="transaction-detail-title">
      <header className={styles.drawerHeader}><div><span>Read-only transaction</span><h2 id="transaction-detail-title">Transaction {transactionId}</h2></div><button ref={closeRef} type="button" className={styles.iconButton} onClick={onClose} aria-label="Close transaction details"><X size={17} /></button></header>
      {detail.isPending ? <div className={styles.drawerState} role="status">Loading transaction details…</div>
        : detail.isError ? <div className={styles.drawerError} role="alert"><p>{getSafeApiErrorMessage(detail.error)}</p><button type="button" onClick={() => void detail.refetch()}>Try again</button></div>
        : row ? <dl className={styles.detailGrid}>{details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd className={label.includes("ID") ? styles.mono : ""}>{value}</dd></div>)}</dl>
        : <div className={styles.drawerState}>Transaction not found.</div>}
    </aside>
  </div>;
}

export function TransactionsDashboard() {
  const searchParams = useSearchParams();
  const filterSearch = canonicalFilterSearch(searchParams.toString());
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sortBy, setSortBy] = useState<SortKey>("transaction_date");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [visibility, setVisibility] = useState(initialVisibility);
  const [selectedTransactionId, setSelectedTransactionId] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState("");
  const detailTriggerRef = useRef<HTMLButtonElement>(null);
  const lastFilterRef = useRef(filterSearch);

  useEffect(() => {
    const timeout = window.setTimeout(() => setSearch(searchInput.trim()), 250);
    return () => window.clearTimeout(timeout);
  }, [searchInput]);
  useEffect(() => {
    if (lastFilterRef.current !== filterSearch) { lastFilterRef.current = filterSearch; setPage(1); }
  }, [filterSearch]);
  useEffect(() => { setPage(1); }, [search, pageSize]);

  const requestSearch = useMemo(() => {
    const params = new URLSearchParams(filterSearch);
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    if (search) params.set("search", search);
    params.set("sortBy", sortBy);
    params.set("sortDirection", sortDirection);
    return params.toString();
  }, [filterSearch, page, pageSize, search, sortBy, sortDirection]);
  const query = useQuery({
    queryKey: queryKeys.transactions({ filters: filterSearch, page, pageSize, search, sortBy, sortDirection }),
    queryFn: ({ signal }) => fetchApiData("/api/v1/transactions?" + requestSearch, transactionsResponseSchema, signal),
    staleTime: 30_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false, retry: shouldRetryApiRequest,
  });
  const searchIsCurrent = searchInput.trim() === search;
  const data = searchIsCurrent ? query.data?.data : undefined;

  useEffect(() => {
    if (data && page > Math.max(data.totalPages, 1)) setPage(Math.max(data.totalPages, 1));
  }, [data, page]);

  const exportHref = useMemo(() => {
    const params = new URLSearchParams(filterSearch);
    if (searchInput.trim()) params.set("search", searchInput.trim());
    params.set("sortBy", sortBy);
    params.set("sortDirection", sortDirection);
    return "/api/v1/transactions/export?" + params.toString();
  }, [filterSearch, searchInput, sortBy, sortDirection]);

  const items = data?.items ?? [];
  const total = data?.totalItems ?? "0";
  const start = items.length ? (page - 1) * pageSize + 1 : 0;
  const end = items.length ? start + items.length - 1 : 0;
  const activeSortKey = columns.find((column) => column.sort === sortBy)?.key ?? "transactionDate";
  const tableColumns = useMemo<ColumnDef<TransactionRowData>[]>(() => [
    ...columns.map((column): ColumnDef<TransactionRowData> => ({
      id: column.key,
      accessorFn: (row) => row[column.key],
      enableSorting: Boolean(column.sort),
      enableHiding: column.key !== "transactionId",
      sortDescFirst: column.sort !== "transaction_id",
      header: ({ column: tableColumn }) => column.sort
        ? <button type="button" onClick={tableColumn.getToggleSortingHandler()}>{column.label}<span aria-hidden="true">{tableColumn.getIsSorted() === "asc" ? " ↑" : tableColumn.getIsSorted() === "desc" ? " ↓" : " ↕"}</span></button>
        : column.label,
      cell: ({ row }) => rowValue(row.original, column.key),
    })),
    {
      id: "details",
      header: "Details",
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => <button ref={selectedTransactionId === row.original.transactionId ? detailTriggerRef : undefined} type="button" className={styles.detailButton} onClick={() => setSelectedTransactionId(row.original.transactionId)}>View</button>,
    },
  ], [selectedTransactionId]);
  const table = useReactTable({
    data: items,
    columns: tableColumns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.transactionId,
    manualFiltering: true,
    manualSorting: true,
    manualPagination: true,
    pageCount: data?.totalPages ?? 0,
    enableMultiSort: false,
    enableSortingRemoval: false,
    state: {
      pagination: { pageIndex: page - 1, pageSize },
      sorting: [{ id: activeSortKey, desc: sortDirection === "desc" }],
      columnVisibility: visibility,
    },
    onSortingChange: (updater) => {
      const current: SortingState = [{ id: activeSortKey, desc: sortDirection === "desc" }];
      const next = typeof updater === "function" ? updater(current) : updater;
      const selected = next[0];
      const selectedColumn = selected && columns.find((column) => column.key === selected.id && column.sort);
      if (!selected || !selectedColumn?.sort) return;
      setSortBy(selectedColumn.sort);
      setSortDirection(selected.desc ? "desc" : "asc");
      setPage(1);
    },
    onPaginationChange: (updater) => {
      const current = { pageIndex: page - 1, pageSize };
      const next = typeof updater === "function" ? updater(current) : updater;
      if (next.pageSize !== pageSize) setPage(1);
      else setPage(next.pageIndex + 1);
      setPageSize(next.pageSize);
    },
    onColumnVisibilityChange: (updater) => setVisibility((current) => {
      const next: VisibilityState = typeof updater === "function" ? updater(current) : updater;
      return { ...current, ...next } as Record<ColumnKey, boolean>;
    }),
  });

  return <main className={styles.page}>
    <section className={styles.toolbar} aria-label="Transaction table controls">
      <label className={styles.searchBox}><Search size={16} aria-hidden="true" /><span className="sr-only">Search transaction ID or product name</span><input value={searchInput} maxLength={100} placeholder="Search transaction ID or product…" onChange={(event) => { setSearchInput(event.target.value); setPage(1); }} /><button type="button" onClick={() => { setSearchInput(""); setSearch(""); setPage(1); }} disabled={!searchInput} aria-label="Clear search"><X size={14} /></button></label>
      <details className={styles.columnMenu}><summary><ChevronDown size={14} aria-hidden="true" /> Columns</summary><div className={styles.columnOptions}>{columns.map((column) => <label key={column.key}><input type="checkbox" checked={table.getColumn(column.key)?.getIsVisible() ?? visibility[column.key]} disabled={!table.getColumn(column.key)?.getCanHide()} onChange={() => table.getColumn(column.key)?.toggleVisibility()} />{column.label}</label>)}</div></details>
      <a className={styles.exportButton} href={exportHref} download onClick={(event) => { if (!searchIsCurrent) { event.preventDefault(); setExportMessage("Wait for the current search to finish updating before exporting."); return; } setExportMessage("CSV download requested for all matching records."); }}><Download size={14} aria-hidden="true" /> Export CSV</a>
    </section>
    {exportMessage && <p className={styles.exportStatus} role="status">{exportMessage} Check browser downloads for completion.</p>}
    <section className={styles.tableCard} aria-label="Matching transactions">
      <div className={styles.resultSummary} aria-live="polite"><strong>{count(total)}</strong><span>matching records</span>{data && <small>Page {data.page} of {Math.max(data.totalPages, 1)} · {items.length} rows on this page</small>}{query.isFetching && <small role="status">Updating…</small>}</div>
      {query.isPending || !searchIsCurrent ? <div className={styles.state} role="status" aria-live="polite">{searchIsCurrent ? "Loading transactions…" : "Updating search…"}</div>
      : query.isError || !data ? <section className={styles.error} role="alert"><h2>Transaction data is unavailable</h2><p>{getSafeApiErrorMessage(query.error)}</p><button type="button" onClick={() => void query.refetch()}>Try again</button></section>
      : !items.length ? <section className={styles.empty}><h2>No transactions found</h2><p>Try changing the search or global filters.</p>{searchInput && <button type="button" onClick={() => { setSearchInput(""); setSearch(""); }}>Clear search</button>}</section>
      : <div className={styles.tableScroll}><table className={styles.table}><caption className="sr-only">Read-only transactions matching the active filters and search.</caption><thead>{table.getHeaderGroups().map((headerGroup) => <tr key={headerGroup.id}>{headerGroup.headers.map((header) => {
        const columnConfig = columns.find((column) => column.key === header.column.id);
        const direction = header.column.getIsSorted();
        return <th key={header.id} scope="col" className={columnConfig?.numeric ? styles.numeric : ""} aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none"}>{header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}</th>;
      })}</tr>)}</thead><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getVisibleCells().map((cell) => {
        const columnConfig = columns.find((column) => column.key === cell.column.id);
        const isIdentifier = columnConfig?.key === "transactionId" || columnConfig?.key === "productId" || columnConfig?.key === "storeId";
        return <td key={cell.id} className={(columnConfig?.numeric ? styles.numeric + " " : "") + (isIdentifier ? styles.mono : "")}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>;
      })}</tr>)}</tbody></table></div>}
      {data && <footer className={styles.pagination}><div className={styles.pageInfo}><span>Showing {start.toLocaleString("en-US")}–{end.toLocaleString("en-US")} of {count(total)}</span><label>Rows per page<select value={pageSize} onChange={(event) => table.setPageSize(Number(event.target.value))}><option value={25}>25</option><option value={50}>50</option><option value={100}>100</option></select></label></div><div className={styles.pageActions}><button type="button" onClick={() => table.previousPage()} disabled={!data.hasPreviousPage || query.isFetching} aria-label="Previous page"><ChevronLeft size={16} /></button><span>Page {data.page} of {Math.max(data.totalPages, 1)}</span><button type="button" onClick={() => table.nextPage()} disabled={!data.hasNextPage || query.isFetching} aria-label="Next page"><ChevronRight size={16} /></button></div></footer>}
    </section>
    {selectedTransactionId && <DetailDrawer transactionId={selectedTransactionId} onClose={() => setSelectedTransactionId(null)} triggerRef={detailTriggerRef} />}
  </main>;
}
