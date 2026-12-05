export type DecimalString = string;
export type IntegerString = string;
export type TransactionId = string;
export type IsoDate = string;

export type DayType = "weekday" | "weekend";
export type TimePeriod = "Morning" | "Afternoon" | "Evening" | "Other";
export type Granularity = "day" | "week" | "month" | "quarter";

export type AnalyticsFilters = {
  startDate?: IsoDate;
  endDate?: IsoDate;
  storeIds: string[];
  productCategories: string[];
  productTypes: string[];
  productIds: string[];
  dayOfWeeks: number[];
  dayType?: DayType;
  hours: number[];
  timePeriods: TimePeriod[];
  granularity: Granularity;
  rankingLimit: number;
};

export type DateRange = { startDate: IsoDate; endDate: IsoDate };

export type MetricSummary = {
  revenue: DecimalString;
  transactions: IntegerString;
  quantity: IntegerString;
  averageTransactionValue: DecimalString | null;
  averageUnitsPerTransaction: DecimalString | null;
  averageDailyRevenue: DecimalString | null;
  averageDailyTransactions: DecimalString | null;
  activeProducts: IntegerString;
  calendarDays: IntegerString | null;
};

export type RevenueGrowth = {
  currentPeriod: DateRange;
  comparisonPeriod: DateRange;
  currentRevenue: DecimalString;
  comparisonRevenue: DecimalString | null;
  revenueChange: DecimalString | null;
  growthPercent: DecimalString | null;
  status: "available" | "comparison_unavailable" | "zero_denominator";
};

export type RankedProduct = {
  productId: string;
  productDetail: string;
  productCategory: string;
  productType: string;
  transactions: string;
  quantity: string;
  revenue: DecimalString;
  revenueContributionPercent: DecimalString;
  revenueRank: number;
  quantityRank: number;
};

export type CategoryMetric = {
  productCategory: string;
  transactions: string;
  quantity: string;
  revenue: DecimalString;
  contributionPercent: DecimalString;
};

export type StoreMetric = {
  storeId: string;
  storeLocation: string;
  transactions: string;
  quantity: string;
  revenue: DecimalString;
  contributionPercent: DecimalString;
  averageTransactionValue: DecimalString | null;
  averageUnitsPerTransaction: DecimalString | null;
  averageDailyRevenue: DecimalString | null;
  averageDailyTransactions: DecimalString | null;
  revenueRank: number;
};

export type TimeSeriesPoint = {
  periodStart: IsoDate;
  periodLabel: string;
  revenue: DecimalString;
  transactions: string;
  quantity: string;
  cumulativeRevenue?: DecimalString;
  revenueGrowthPercent?: DecimalString | null;
};

export type TransactionRow = {
  transactionId: TransactionId;
  transactionDate: IsoDate;
  transactionTime: string;
  transactionQty: number;
  storeId: string;
  storeLocation: string;
  productId: string;
  unitPrice: DecimalString;
  productCategory: string;
  productType: string;
  productDetail: string;
  revenue: DecimalString;
  year: number;
  month: number;
  yearMonth: string;
  quarter: number;
  week: string;
  dayName: string;
  dayOfWeek: number;
  isWeekend: boolean;
  hour: number;
  timePeriod: TimePeriod;
};

export type Page<T> = {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: string;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
};

export type FilterOption<T extends string | number = string> = {
  value: T;
  label: string;
};

export type DatasetMetadata = {
  globalCoverage: { startDate: IsoDate | null; endDate: IsoDate | null; transactionCount: string };
  filteredCoverage: { startDate: IsoDate | null; endDate: IsoDate | null; transactionCount: string };
  filters: {
    stores: Array<FilterOption>;
    categories: Array<FilterOption>;
    productTypes: Array<FilterOption>;
    products: Array<FilterOption>;
    years: Array<FilterOption<number>>;
    yearMonths: Array<FilterOption>;
    weekdays: Array<FilterOption<number>>;
    hours: Array<FilterOption<number>>;
    timePeriods: Array<FilterOption<TimePeriod>>;
  };
};

export type TransactionQuery = {
  filters: AnalyticsFilters;
  page: number;
  pageSize: number;
  search?: string;
  sortBy:
    | "transaction_id"
    | "transaction_date"
    | "transaction_time"
    | "transaction_qty"
    | "unit_price"
    | "revenue"
    | "store_location"
    | "product_category"
    | "product_type"
    | "product_detail";
  sortDirection: "asc" | "desc";
};
