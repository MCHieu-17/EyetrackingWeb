"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { DATE_PRESETS, dateRangeLabel, type DatePreset } from "../date-range";
import { StudentPicker, type StudentOption } from "./student-picker";

export function ReplayToolbar({
  leading,
  from,
  to,
  activePreset,
  onPreset,
  onCustomRange,
  includeNoData,
  onIncludeNoData,
  students,
  studentId,
  selectedStudentName,
  onStudent,
  visitCount,
  studentCount,
  isFetching,
  limitReached,
}: {
  /** Công tắc Replay/Tổng hợp, đặt cùng hàng để tiết kiệm chiều cao. */
  leading?: ReactNode;
  from: string;
  to: string;
  activePreset: DatePreset | "custom";
  onPreset: (preset: DatePreset) => void;
  onCustomRange: (from: string, to: string) => void;
  includeNoData: boolean;
  onIncludeNoData: (value: boolean) => void;
  students: StudentOption[];
  studentId: string;
  selectedStudentName?: string;
  onStudent: (studentId: string) => void;
  visitCount: number;
  studentCount: number;
  isFetching: boolean;
  limitReached: boolean;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {leading}
      <DateRangeControl
        from={from}
        to={to}
        activePreset={activePreset}
        onPreset={onPreset}
        onCustomRange={onCustomRange}
        includeNoData={includeNoData}
        onIncludeNoData={onIncludeNoData}
      />
      <StudentPicker
        students={students}
        value={studentId}
        selectedName={selectedStudentName}
        onChange={onStudent}
      />
      <span className="ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground">
        {isFetching ? (
          <Icon name="ri-loader-4-line" className="size-3.5 animate-spin" />
        ) : null}
        {visitCount} ca · {studentCount} học viên
        {limitReached ? (
          <span className="text-warning">
            · đang hiển thị {visitCount} ca gần nhất
          </span>
        ) : null}
      </span>
    </div>
  );
}

function DateRangeControl({
  from,
  to,
  activePreset,
  onPreset,
  onCustomRange,
  includeNoData,
  onIncludeNoData,
}: {
  from: string;
  to: string;
  activePreset: DatePreset | "custom";
  onPreset: (preset: DatePreset) => void;
  onCustomRange: (from: string, to: string) => void;
  includeNoData: boolean;
  onIncludeNoData: (value: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex h-10 items-center gap-2 rounded-2xl border border-border bg-card px-3 text-sm font-medium text-foreground shadow-xs transition-colors hover:border-primary/30"
      >
        <Icon name="ri-calendar-line" className="size-4 text-muted-foreground" />
        <span className="whitespace-nowrap">{dateRangeLabel(activePreset, from, to)}</span>
        <Icon
          name="ri-arrow-down-s-line"
          className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")}
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Chọn khoảng thời gian"
          className="absolute left-0 top-[calc(100%+6px)] z-40 w-[min(340px,calc(100vw-2rem))] rounded-[18px] border border-border bg-popover p-2 shadow-lg"
        >
          <div className="space-y-0.5">
            {DATE_PRESETS.map((preset) => {
              const active = activePreset === preset.key;
              return (
                <button
                  key={preset.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    onPreset(preset.key);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-sm transition-colors",
                    active ? "bg-accent font-semibold text-success" : "hover:bg-muted/60",
                  )}
                >
                  <span className="min-w-0 flex-1">{preset.label}</span>
                  {active ? <Icon name="ri-check-line" className="size-4" /> : null}
                </button>
              );
            })}
          </div>

          <div className="mt-2 border-t border-border pt-2">
            <p className="px-1 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
              Tùy chọn
            </p>
            <div className="flex items-center gap-2">
              <Input
                type="date"
                value={from}
                onChange={(event) => onCustomRange(event.target.value, to)}
                aria-label="Từ ngày"
                className="h-9 flex-1 rounded-xl bg-muted/40 px-2 text-xs"
              />
              <span className="text-xs text-muted-foreground">→</span>
              <Input
                type="date"
                value={to}
                onChange={(event) => onCustomRange(from, event.target.value)}
                aria-label="Đến ngày"
                className="h-9 flex-1 rounded-xl bg-muted/40 px-2 text-xs"
              />
            </div>
            <label className="mt-2 flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={includeNoData}
                onChange={(event) => onIncludeNoData(event.target.checked)}
                className="size-3.5 accent-[var(--primary)]"
              />
              Bao gồm ca không có dữ liệu gaze
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
