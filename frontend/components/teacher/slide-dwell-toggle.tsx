"use client";

import { useState } from "react";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { SlideDwellScope } from "@/lib/types/domain";

/** Khớp ràng buộc CHECK của cột `courses.slide_min_dwell_seconds`. */
export const SLIDE_DWELL_MIN_SECONDS = 1;
export const SLIDE_DWELL_MAX_SECONDS = 600;

const SCOPE_OPTIONS: { value: SlideDwellScope; label: string }[] = [
  { value: "forward", label: "Chỉ chặn chuyển tới" },
  { value: "backward", label: "Chỉ chặn chuyển lui" },
  { value: "both", label: "Chặn cả hai chiều" },
];

export interface SlideDwellPatch {
  enabled?: boolean;
  seconds?: number;
  scope?: SlideDwellScope;
}

/**
 * Thiết lập cấp KHÓA HỌC: bắt buộc sinh viên ở lại mỗi slide ít nhất N giây
 * trước khi được chuyển slide theo hướng giáo viên chọn.
 *
 * Ô số giữ bản nháp tại chỗ và chỉ gọi API khi blur/Enter, tránh bắn request
 * mỗi ký tự. Giá trị luôn được kẹp trong [1, 600] như ràng buộc DB.
 */
export function CourseSlideDwellToggle({
  enabled,
  seconds,
  scope,
  disabled,
  busy,
  onChange,
}: {
  enabled: boolean;
  seconds: number;
  scope: SlideDwellScope;
  disabled?: boolean;
  busy?: boolean;
  onChange: (patch: SlideDwellPatch) => void;
}) {
  // `null` = đang hiển thị giá trị từ server. Chỉ giữ bản nháp khi ô số đang
  // được gõ, nhờ vậy không cần effect đồng bộ lại khi prop đổi (rollback,
  // optimistic update, đổi khóa).
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? String(seconds);

  const commitSeconds = () => {
    const parsed = Number.parseInt(value, 10);
    setDraft(null);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(
      SLIDE_DWELL_MAX_SECONDS,
      Math.max(SLIDE_DWELL_MIN_SECONDS, parsed),
    );
    if (clamped !== seconds) onChange({ seconds: clamped });
  };

  const controlsDisabled = Boolean(disabled) || Boolean(busy) || !enabled;

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-border bg-accent/45 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Icon name="ri-timer-line" className="size-4 text-accent-foreground" />
            Bắt buộc xem đủ thời gian mỗi slide
          </h4>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Sinh viên phải ở lại slide ít nhất N giây rồi mới được chuyển sang slide khác.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {busy && (
            <Icon name="ri-loader-4-line" className="size-4 animate-spin text-accent-foreground" />
          )}
          <Switch
            checked={enabled}
            disabled={disabled || busy}
            onCheckedChange={(value) => onChange({ enabled: value })}
            ariaLabel="Bắt buộc xem đủ thời gian mỗi slide cho cả khóa học"
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)] sm:items-end">
        <div className="space-y-1.5">
          <label
            htmlFor="slide-dwell-seconds"
            className="block text-xs font-medium text-foreground"
          >
            Số giây mỗi slide
          </label>
          <Input
            id="slide-dwell-seconds"
            type="number"
            inputMode="numeric"
            min={SLIDE_DWELL_MIN_SECONDS}
            max={SLIDE_DWELL_MAX_SECONDS}
            step={1}
            value={value}
            disabled={controlsDisabled}
            aria-label="Số giây tối thiểu phải ở lại mỗi slide"
            onFocus={() => setDraft(String(seconds))}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitSeconds}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="slide-dwell-scope"
            className="block text-xs font-medium text-foreground"
          >
            Hướng chặn
          </label>
          <select
            id="slide-dwell-scope"
            value={scope}
            disabled={controlsDisabled}
            aria-label="Hướng chặn khi chuyển slide"
            onChange={(event) =>
              onChange({ scope: event.target.value as SlideDwellScope })
            }
            className="flex h-10 w-full rounded-full border border-input bg-card px-4 py-2 text-sm text-foreground shadow-xs outline-none transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-55"
          >
            {SCOPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {enabled
          ? `Đang bật: mỗi slide giữ tối thiểu ${seconds} giây.`
          : "Đang tắt: sinh viên chuyển slide tự do."}
      </p>
    </div>
  );
}
