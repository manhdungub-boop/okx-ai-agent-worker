const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEZONE = "Asia/Ho_Chi_Minh";

function fail(code) {
  throw new Error(code);
}

function partsAt(timestamp, timezone, formatter) {
  const parts = formatter.formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts
    .filter(part => part.type !== "literal")
    .map(part => [part.type, part.value]));
  const year = Number(values.year);
  const month = Number(values.month);
  const day = Number(values.day);
  if (![year, month, day].every(Number.isInteger)) fail("RISK_WINDOW_DATE_PARTS_INVALID");
  return { year, month, day };
}

function offsetAt(timestamp, timezone, formatter) {
  const { year, month, day } = partsAt(timestamp, timezone, formatter);
  const timeParts = Object.fromEntries(formatter.formatToParts(new Date(timestamp))
    .filter(part => part.type !== "literal")
    .map(part => [part.type, part.value]));
  const hour = Number(timeParts.hour);
  const minute = Number(timeParts.minute);
  const second = Number(timeParts.second);
  if (![hour, minute, second].every(Number.isInteger)) fail("RISK_WINDOW_TIME_PARTS_INVALID");
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return localAsUtc - Math.floor(timestamp / 1000) * 1000;
}

function localMidnightUtc(year, month, day, timezone, formatter) {
  const localAsUtc = Date.UTC(year, month - 1, day);
  const first = localAsUtc - offsetAt(localAsUtc, timezone, formatter);
  const resolved = localAsUtc - offsetAt(first, timezone, formatter);
  if (resolved !== first) fail("RISK_WINDOW_TIMEZONE_TRANSITION_UNSUPPORTED");
  return resolved;
}

/**
 * Returns trusted daily and Monday-based weekly risk boundaries for a fixed
 * IANA timezone. The provider performs no I/O and never mutates account state.
 */
export function createOkxLiveRiskWindowProvider({
  timezone = DEFAULT_TIMEZONE,
  clock = () => Date.now(),
  maxSnapshotAgeMs = 5000
} = {}) {
  if (typeof timezone !== "string" || !timezone.trim() ||
      typeof clock !== "function" ||
      !Number.isSafeInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 0) {
    fail("RISK_WINDOW_PROVIDER_CONFIGURATION_INVALID");
  }

  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    });
    formatter.format(new Date(0));
  } catch {
    fail("RISK_WINDOW_TIMEZONE_INVALID");
  }

  return function getRiskWindow() {
    const now = clock();
    if (!Number.isSafeInteger(now) || now <= 0) fail("RISK_WINDOW_CLOCK_INVALID");

    const local = partsAt(now, timezone, formatter);
    const localDateUtc = Date.UTC(local.year, local.month - 1, local.day);
    const weekday = new Date(localDateUtc).getUTCDay();
    const daysSinceMonday = (weekday + 6) % 7;
    const mondayDate = new Date(localDateUtc - daysSinceMonday * DAY_MS);

    const dayStart = localMidnightUtc(local.year, local.month, local.day, timezone, formatter);
    const weekStart = localMidnightUtc(
      mondayDate.getUTCFullYear(),
      mondayDate.getUTCMonth() + 1,
      mondayDate.getUTCDate(),
      timezone,
      formatter
    );

    if (!Number.isSafeInteger(dayStart) || !Number.isSafeInteger(weekStart) ||
        dayStart > now || weekStart > dayStart) {
      fail("RISK_WINDOW_BOUNDARY_INVALID");
    }

    return Object.freeze({ now, dayStart, weekStart, maxSnapshotAgeMs, timezone });
  };
}
