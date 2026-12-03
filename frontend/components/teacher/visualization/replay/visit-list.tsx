"use client";

import {
  useEffect,
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { CourseVisitRow } from "@/lib/api/visits";
import { dateInputValue } from "../date-range";
import { formatDuration } from "./replay-geometry";

interface DayGroup {
  key: string;
  label: string;
  items: CourseVisitRow[];
}

function dayLabel(key: string): string {
  const today = dateInputValue(new Date());
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (key === today) return "Hôm nay";
  if (key === dateInputValue(yesterday)) return "Hôm qua";
  const date = new Date(`${key}T00:00:00`);
  return date.toLocaleDateString("vi-VN", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

/** Nhóm theo ngày địa phương; danh sách đã được backend sắp xếp sẵn. */
function groupByDay(visits: CourseVisitRow[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const visit of visits) {
    const key = dateInputValue(new Date(visit.startedAt));
    const last = groups.at(-1);
    if (last && last.key === key) {
      last.items.push(visit);
    } else {
      groups.push({ key, label: dayLabel(key), items: [visit] });
    }
  }
  return groups;
}

function timeOnly(value: string): string {
  return new Date(value).toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function rangeLabel(visit: CourseVisitRow): string {
  if (!visit.endedAt) return `${timeOnly(visit.startedAt)} · đang mở`;
  return `${timeOnly(visit.startedAt)}–${timeOnly(visit.endedAt)}`;
}

function StatusBadge({ status }: { status: CourseVisitRow["status"] }) {
  const label =
    status === "active"
      ? "Đang diễn ra"
      : status === "ended"
        ? "Đã kết thúc"
        : "Hết hạn";
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold leading-none",
        status === "active" && "bg-success/10 text-success",
        status === "ended" && "bg-muted text-muted-foreground",
        status === "expired" && "bg-warning/10 text-warning",
      )}
    >
      {label}
    </span>
  );
}

export function VisitList({
  visits,
  selectedVisitId,
  onSelect,
  onReset,
  hasActiveFilters,
  className,
}: {
  visits: CourseVisitRow[];
  selectedVisitId: string;
  onSelect: (visitId: string) => void;
  onReset: () => void;
  hasActiveFilters: boolean;
  className?: string;
}) {
  const groups = useMemo(() => groupByDay(visits), [visits]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);

  // Mở lại danh sách thì cuộn tới ca đang xem thay vì luôn về đầu.
  useEffect(() => {
    const container = listRef.current;
    const row = selectedRef.current;
    if (!container || !row) return;
    const viewport = container.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    if (rect.top >= viewport.top && rect.bottom <= viewport.bottom) return;
    row.scrollIntoView({ block: "nearest" });
  }, []);

  const moveFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) ||
      !listRef.current
    ) {
      return;
    }
    const options = Array.from(
      listRef.current.querySelectorAll<HTMLButtonElement>("[data-visit-option]"),
    );
    if (options.length === 0) return;
    const current = options.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    let next: number;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    else if (current === -1) next = 0;
    else next = current + (event.key === "ArrowDown" ? 1 : -1);
    event.preventDefault();
    options[Math.max(0, Math.min(options.length - 1, next))].focus();
  };

  if (visits.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-[18px] border border-dashed border-border bg-card px-6 py-10 text-center">
        <Icon name="ri-filter-off-line" className="size-6 text-muted-foreground" />
        <p className="text-sm font-semibold text-foreground">
          Không có ca học nào khớp bộ lọc
        </p>
        <p className="max-w-sm text-xs text-muted-foreground">
          Thử mở rộng khoảng ngày (ví dụ 90 ngày) hoặc xoá từ khoá tìm kiếm.
        </p>
        {hasActiveFilters && (
          <button
            type="button"
            onClick={onReset}
            className="mt-1 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground"
          >
            Xoá bộ lọc
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      ref={listRef}
      onKeyDown={moveFocus}
      className={cn(
        "min-h-0 overflow-y-auto rounded-[18px] border border-border bg-card shadow-xs",
        className,
      )}
    >
      <div className="min-h-full">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-card/95 px-4 py-2 backdrop-blur">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            Danh sách ca học
          </p>
          <p className="text-[11px] text-muted-foreground">
            ↑↓ di chuyển · Enter mở
          </p>
        </div>
        <div className="space-y-3 p-2">
          {groups.map((group) => (
            <div key={group.key}>
              <p className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                {group.label}
              </p>
              <div className="space-y-1">
                {group.items.map((visit) => {
                  const active = visit.id === selectedVisitId;
                  return (
                    <button
                      key={visit.id}
                      type="button"
                      data-visit-option="true"
                      data-visit-id={visit.id}
                      aria-current={active ? "true" : undefined}
                      ref={active ? selectedRef : undefined}
                      onClick={() => onSelect(visit.id)}
                      className={cn(
                        "block w-full rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
                        active ? "bg-accent" : "hover:bg-muted/50",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate text-xs font-semibold",
                            active ? "text-success" : "text-foreground",
                          )}
                        >
                          {visit.studentName}
                          {visit.studentCode ? (
                            <span className="ml-1 font-normal text-muted-foreground">
                              · {visit.studentCode}
                            </span>
                          ) : null}
                        </span>
                        <StatusBadge status={visit.status} />
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-muted-foreground">
                        <span>{rangeLabel(visit)}</span>
                        <span>·</span>
                        <span>{visit.lessonSessionCount} bài</span>
                        <span>·</span>
                        <span>{formatDuration(visit.trackedDurationMs)}</span>
                        <span>·</span>
                        <span>{visit.gazeCount} gaze</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
