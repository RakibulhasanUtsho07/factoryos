const DATE = /^\\d{4}-\\d{2}-\\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}
function validDate(value, field) {
  const date = clean(value);
  if (!DATE.test(date)) throw new Error(field + " must use YYYY-MM-DD.");
  const parsed = new Date(date + "T00:00:00.000Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(field + " must be a valid calendar date.");
  }
  return date;
}
function boundedInteger(value, field, min, max, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(field + " must be an integer between " + min + " and " + max + ".");
  }
  return number;
}

export function buildFinanceInsightsQuery(filters = {}) {
  const from = validDate(filters.from, "From date");
  const to = validDate(filters.to, "To date");
  if (from > to) throw new Error("From date must be earlier than or equal to To date.");
  const currencyInput = clean(filters.currency).toUpperCase();
  if (currencyInput && !CURRENCY.test(currencyInput)) throw new Error("Currency must be a three-letter ISO code.");
  const horizonDays = boundedInteger(filters.horizon_days, "Cash horizon", 1, 365, 30);
  const unreconciledLimit = boundedInteger(filters.unreconciled_limit, "Unreconciled limit", 1, 100, 50);
  const params = new URLSearchParams();
  params.set("from", from);
  params.set("to", to);
  if (currencyInput) params.set("currency", currencyInput);
  params.set("horizon_days", String(horizonDays));
  params.set("unreconciled_limit", String(unreconciledLimit));
  return "?" + params.toString();
}

function objectValue(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function arrayValue(value) {
  return Array.isArray(value) ? value : [];
}

export function normalizeFinanceInsights(value) {
  const outer = objectValue(value);
  const source = outer.data && typeof outer.data === "object" && !Array.isArray(outer.data)
    ? outer.data
    : outer;
  if (!Object.keys(source).length) return null;
  return {
    period: objectValue(source.period),
    cash_horizon: objectValue(source.cash_horizon),
    currency_policy: typeof source.currency_policy === "string" ? source.currency_policy : "",
    source_of_record_policy: typeof source.source_of_record_policy === "string" ? source.source_of_record_policy : "",
    actual_forecast_policy: typeof source.actual_forecast_policy === "string" ? source.actual_forecast_policy : "",
    period_margin: arrayValue(source.period_margin),
    operational_variance_attribution: arrayValue(source.operational_variance_attribution),
    working_capital: arrayValue(source.working_capital),
    reporting_domains: arrayValue(source.reporting_domains),
    missing_reporting_domains: arrayValue(source.missing_reporting_domains),
    uninitialized_reporting_domains: arrayValue(source.uninitialized_reporting_domains),
    unreconciled_fact_count: Number.isSafeInteger(Number(source.unreconciled_fact_count))
      ? Number(source.unreconciled_fact_count)
      : 0,
    unreconciled_facts: arrayValue(source.unreconciled_facts),
    reporting_ready: source.reporting_ready === true,
  };
}

/** Format a decimal string without converting the accounting amount to IEEE-754. */
export function formatFinanceAmount(value) {
  if (value === null || value === undefined || value === "") return "—";
  const raw = String(value).trim();
  const match = raw.match(/^(-?)(\\d+)(\\.\\d+)?$/);
  if (!match) return raw;
  const sign = match[1];
  const whole = match[2].replace(/\\B(?=(\\d{3})+(?!\\d))/g, ",");
  return sign + whole + (match[3] ?? "");
}

export function formatFinanceMoney(currency, amount) {
  const code = clean(currency).toUpperCase();
  const formatted = formatFinanceAmount(amount);
  return code && formatted !== "—" ? code + " " + formatted : formatted;
}

export function formatFinancePercentage(value) {
  if (value === null || value === undefined || value === "") return "—";
  return String(value) + "%";
}
