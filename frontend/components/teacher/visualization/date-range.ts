/**
 * Helper khoảng ngày dùng chung cho tab Trực quan hoá (Tổng hợp + Xem lại ca).
 *
 * Input `type="date"` là ngày theo giờ địa phương, còn API nhận ISO UTC; gom
 * một chỗ để hai tab không lệch nhau nửa ngày.
 */

const SUMMARY_WINDOW_DAYS = 90;
export const REPLAY_WINDOW_DAYS = 30;

export type DatePreset = "today" | "7d" | "30d" | "90d" | "all";

export const DATE_PRESETS: { key: DatePreset; label: string; days: number | null }[] = [
  { key: "today", label: "Hôm nay", days: 0 },
  { key: "7d", label: "7 ngày", days: 7 },
  { key: "30d", label: "30 ngày", days: 30 },
  { key: "90d", label: "90 ngày", days: 90 },
  { key: "all", label: "Tất cả", days: null },
];

/** `YYYY-MM-DD` theo lịch địa phương của một `Date`. */
export function dateInputValue(date: Date): string {
  const offsetMs = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 10);
}

/** Đổi `YYYY-MM-DD` của input ngày thành ISO; `undefined` khi rỗng. */
export function localDateIso(
  value: string,
  endOfDay = false,
): string | undefined {
  if (!value) return undefined;
  const date = new Date(
    `${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}`,
  );
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Khoảng `days` ngày gần nhất (bao gồm hôm nay); `null` = toàn bộ lịch sử. */
export function presetDateRange(days: number | null): {
  from: string;
  to: string;
} {
  if (days === null) return { from: "", to: "" };
  const to = new Date();
  const from = new Date(to);
  from.setDate(from.getDate() - Math.max(days - 1, 0));
  return { from: dateInputValue(from), to: dateInputValue(to) };
}

/** Khoảng mặc định của tab Tổng hợp (giữ nguyên cửa sổ 90 ngày như trước). */
export function defaultSummaryRange(): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to);
  from.setDate(from.getDate() - SUMMARY_WINDOW_DAYS);
  return { from: dateInputValue(from), to: dateInputValue(to) };
}

/** Preset khớp đúng cặp ngày hiện tại, hoặc `custom` khi người dùng tự nhập. */
export function matchDatePreset(
  from: string,
  to: string,
): DatePreset | "custom" {
  if (!from && !to) return "all";
  for (const preset of DATE_PRESETS) {
    if (preset.days === null) continue;
    const range = presetDateRange(preset.days);
    if (range.from === from && range.to === to) return preset.key;
  }
  return "custom";
}

/** `2026-11-03` → `03/11`. */
function shortDate(value: string): string {
  const [, month, day] = value.split("-");
  return month && day ? `${day}/${month}` : value;
}

/** Nhãn ngắn cho nút khoảng thời gian (không mở popover). */
export function dateRangeLabel(
  preset: DatePreset | "custom",
  from: string,
  to: string,
): string {
  if (preset !== "custom") {
    return DATE_PRESETS.find((item) => item.key === preset)?.label ?? "Khoảng thời gian";
  }
  if (from && to) return `${shortDate(from)} – ${shortDate(to)}`;
  if (from) return `Từ ${shortDate(from)}`;
  if (to) return `Đến ${shortDate(to)}`;
  return "Khoảng thời gian";
}
