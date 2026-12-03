"use client";

import type { RefObject } from "react";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { CourseVisitSort, CourseVisitStatus } from "@/lib/api/visits";
import { DATE_PRESETS } from "../date-range";
import type { ActivePreset } from "./use-visit-browser";

const STATUS_OPTIONS: { value: CourseVisitStatus | ""; label: string }[] = [
  { value: "", label: "Tất cả" },
  { value: "active", label: "Đang diễn ra" },
  { value: "ended", label: "Đã kết thúc" },
  { value: "expired", label: "Hết hạn" },
];

const SORT_OPTIONS: { value: CourseVisitSort; label: string }[] = [
  { value: "recent", label: "Mới nhất" },
  { value: "oldest", label: "Cũ nhất" },
  { value: "gaze", label: "Nhiều gaze" },
  { value: "duration", label: "Thời lượng" },
  { value: "student", label: "Tên A→Z" },
];

const selectClass =
  "h-10 rounded-2xl border border-border bg-muted/40 px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40";

export function VisitFilters({
  search,
  onSearch,
  searchRef,
  from,
  to,
  onFrom,
  onTo,
  activePreset,
  onPreset,
  status,
  onStatus,
  sort,
  onSort,
  hasData,
  onHasData,
  hasActiveFilters,
  onReset,
  studentName,
  onClearStudent,
  visitCount,
  studentCount,
  limit,
}: {
  search: string;
  onSearch: (value: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  activePreset: ActivePreset;
  onPreset: (preset: (typeof DATE_PRESETS)[number]["key"]) => void;
  status: CourseVisitStatus | "";
  onStatus: (value: CourseVisitStatus | "") => void;
  sort: CourseVisitSort;
  onSort: (value: CourseVisitSort) => void;
  hasData: boolean;
  onHasData: (value: boolean) => void;
  hasActiveFilters: boolean;
  onReset: () => void;
  studentName: string;
  onClearStudent: () => void;
  visitCount: number;
  studentCount: number;
  limit: number;
}) {
  return (
    <section className="space-y-3 rounded-[20px] border border-border bg-card p-3 shadow-xs sm:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Icon
            name="ri-search-line"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            placeholder="Tìm theo tên, mã sinh viên hoặc email (⌘K)"
            aria-label="Tìm ca học"
            className="h-10 rounded-2xl border-border bg-muted/40 pl-9"
          />
        </div>
        <label className="flex items-center gap-1.5">
          <span className="sr-only">Sắp xếp</span>
          <Icon name="ri-sort-desc" className="size-4 text-muted-foreground" />
          <select
            value={sort}
            onChange={(event) => onSort(event.target.value as CourseVisitSort)}
            aria-label="Sắp xếp ca học"
            className={selectClass}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={onReset}
          disabled={!hasActiveFilters}
          className="rounded-full px-3 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        >
          Xoá lọc
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap rounded-full border border-border bg-muted/40 p-1">
          {DATE_PRESETS.map((preset) => {
            const active = activePreset === preset.key;
            return (
              <button
                key={preset.key}
                type="button"
                onClick={() => onPreset(preset.key)}
                aria-pressed={active}
                className={cn(
                  "rounded-full px-3 py-1.5 text-xs font-semibold transition-colors",
                  active
                    ? "bg-primary text-primary-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <label className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          Từ
          <Input
            type="date"
            value={from}
            onChange={(event) => onFrom(event.target.value)}
            aria-label="Từ ngày"
            className="h-10 w-[150px] rounded-2xl border-border bg-muted/40 px-3 text-sm font-normal normal-case tracking-normal"
          />
        </label>
        <label className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          Đến
          <Input
            type="date"
            value={to}
            onChange={(event) => onTo(event.target.value)}
            aria-label="Đến ngày"
            className="h-10 w-[150px] rounded-2xl border-border bg-muted/40 px-3 text-sm font-normal normal-case tracking-normal"
          />
        </label>
        {activePreset === "custom" && (
          <span className="rounded-full bg-warning/10 px-2 py-1 text-[10px] font-semibold text-warning">
            Khoảng tuỳ chọn
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap rounded-full border border-border bg-muted/40 p-1">
          {STATUS_OPTIONS.map((option) => {
            const active = status === option.value;
            return (
              <button
                key={option.value || "all"}
                type="button"
                onClick={() => onStatus(option.value)}
                aria-pressed={active}
                className={cn(
                  "rounded-full px-3 py-1.5 text-xs font-semibold transition-colors",
                  active
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch
            checked={hasData}
            onCheckedChange={onHasData}
            ariaLabel="Chỉ ca có dữ liệu gaze"
          />
          Chỉ ca có dữ liệu
        </label>
        {studentName && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-xs font-semibold text-success">
            <Icon name="ri-user-line" className="size-3.5" />
            Học viên: {studentName}
            <button
              type="button"
              onClick={onClearStudent}
              aria-label="Bỏ lọc học viên"
              className="rounded-full p-0.5 hover:bg-success/10"
            >
              <Icon name="ri-close-line" className="size-3.5" />
            </button>
          </span>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {visitCount} ca · {studentCount} học viên
          {visitCount >= limit && (
            <>
              {" · "}
              <span className="text-warning">
                đang hiển thị {limit} ca gần nhất, thu hẹp khoảng ngày để xem
                thêm
              </span>
            </>
          )}
        </span>
      </div>
    </section>
  );
}
