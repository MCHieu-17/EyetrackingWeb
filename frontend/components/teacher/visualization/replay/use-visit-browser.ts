"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type {
  CourseVisitsQuery,
  CourseVisitSort,
  CourseVisitStatus,
} from "@/lib/api/visits";
import {
  DATE_PRESETS,
  localDateIso,
  presetDateRange,
  REPLAY_WINDOW_DAYS,
  type DatePreset,
} from "../date-range";

/** Trễ trước khi gửi `q` lên server để không bắn một request mỗi phím. */
const SEARCH_DEBOUNCE_MS = 300;
/** Trần API cho phép; danh sách ca của một khóa thường nhỏ hơn nhiều. */
export const VISIT_LIMIT = 1000;

export type ActivePreset = DatePreset | "custom";

interface BrowserDefaults {
  q: string;
  from: string;
  to: string;
  status: CourseVisitStatus | "";
  sort: CourseVisitSort;
  hasData: boolean;
  studentId: string;
}

function statusValue(value: string | null): CourseVisitStatus | "" {
  return value === "active" || value === "ended" || value === "expired"
    ? value
    : "";
}

function sortValue(value: string | null): CourseVisitSort {
  return value === "oldest" ||
    value === "gaze" ||
    value === "duration" ||
    value === "student"
    ? value
    : "recent";
}

/** Đọc bộ lọc từ URL; lần đầu mở tab thì mặc định 30 ngày gần nhất. */
function defaultsFromParams(params: URLSearchParams): BrowserDefaults {
  const hasRange = params.has("from") || params.has("to");
  const range = hasRange
    ? { from: params.get("from") ?? "", to: params.get("to") ?? "" }
    : presetDateRange(REPLAY_WINDOW_DAYS);
  return {
    q: params.get("q") ?? "",
    from: range.from,
    to: range.to,
    status: statusValue(params.get("status")),
    sort: sortValue(params.get("sort")),
    hasData: params.get("hasData") === "1",
    studentId: params.get("studentId") ?? "",
  };
}

/** Preset nào khớp đúng cặp ngày hiện tại (nếu có) để highlight chip. */
function matchPreset(from: string, to: string): ActivePreset {
  if (!from && !to) return "all";
  for (const preset of DATE_PRESETS) {
    if (preset.days === null) continue;
    const range = presetDateRange(preset.days);
    if (range.from === from && range.to === to) return preset.key;
  }
  return "custom";
}

export function useVisitBrowser({
  courseId,
  initialStudentId,
}: {
  courseId: string;
  initialStudentId?: string | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [initial] = useState(() => defaultsFromParams(searchParams));

  const [search, setSearch] = useState(initial.q);
  const [query, setQuery] = useState(initial.q);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [status, setStatusState] = useState<CourseVisitStatus | "">(
    initial.status,
  );
  const [sort, setSort] = useState<CourseVisitSort>(initial.sort);
  const [hasData, setHasData] = useState(initial.hasData);
  const [studentId, setStudentId] = useState(
    initial.studentId || initialStudentId || "",
  );
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setQuery(search.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [search]);

  const selectedVisitId = searchParams.get("visitId") ?? "";
  const activePreset = matchPreset(from, to);

  const hasActiveFilters = Boolean(
    query ||
      from ||
      to ||
      status ||
      hasData ||
      studentId ||
      sort !== "recent",
  );

  const queryValue = useMemo<CourseVisitsQuery>(
    () => ({
      q: query || undefined,
      from: localDateIso(from),
      to: localDateIso(to, true),
      status: status || undefined,
      sort,
      hasData: hasData || undefined,
      studentId: studentId || undefined,
      limit: VISIT_LIMIT,
    }),
    [query, from, to, status, sort, hasData, studentId],
  );

  const buildUrl = useCallback(
    (base: URLSearchParams, mutate: (params: URLSearchParams) => void) => {
      const params = new URLSearchParams(base.toString());
      params.set("tab", "visualization");
      params.set("mode", "replay");
      mutate(params);
      return `/teacher/courses/${courseId}?${params.toString()}`;
    },
    [courseId],
  );

  // Đồng bộ bộ lọc lên URL (replace: không tạo lịch sử cho từng phím).
  const filterKey = useMemo(
    () => [query, from, to, status, sort, hasData, studentId].join("|"),
    [query, from, to, status, sort, hasData, studentId],
  );
  const lastFilterKey = useRef(filterKey);
  useEffect(() => {
    if (lastFilterKey.current === filterKey) return;
    lastFilterKey.current = filterKey;
    const timer = window.setTimeout(() => {
      const url = buildUrl(
        // Đọc URL tại thời điểm timer bắn để không ghi đè `visitId` vừa chọn
        // trong lúc bộ lọc còn đang debounce.
        new URLSearchParams(window.location.search),
        (params) => {
          const values: [string, string][] = [
            ["q", query],
            ["from", from],
            ["to", to],
            ["status", status],
            ["hasData", hasData ? "1" : ""],
            ["studentId", studentId],
          ];
          for (const [key, value] of values) {
            if (value) params.set(key, value);
            else params.delete(key);
          }
          if (sort === "recent") params.delete("sort");
          else params.set("sort", sort);
        },
      );
      router.replace(url, { scroll: false });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [buildUrl, filterKey, from, hasData, query, router, sort, status, studentId, to]);

  const selectVisit = useCallback(
    (visitId: string) => {
      // push để nút Back quay lại đúng ca vừa xem.
      router.push(
        buildUrl(
          new URLSearchParams(window.location.search),
          (params) => params.set("visitId", visitId),
        ),
        { scroll: false },
      );
    },
    [buildUrl, router],
  );

  /** Chọn ca mặc định không ghi lịch sử (mở tab chỉ để xem). */
  const replaceVisit = useCallback(
    (visitId: string) => {
      router.replace(
        buildUrl(
          new URLSearchParams(window.location.search),
          (params) => params.set("visitId", visitId),
        ),
        { scroll: false },
      );
    },
    [buildUrl, router],
  );

  const applyPreset = useCallback((preset: DatePreset) => {
    const range = presetDateRange(
      DATE_PRESETS.find((item) => item.key === preset)?.days ?? null,
    );
    setFrom(range.from);
    setTo(range.to);
  }, []);

  const reset = useCallback(() => {
    setSearch("");
    setQuery("");
    setFrom("");
    setTo("");
    setStatusState("");
    setSort("recent");
    setHasData(false);
    setStudentId("");
  }, []);

  const clearStudent = useCallback(() => setStudentId(""), []);

  // ⌘K / Ctrl+K đưa con trỏ vào ô tìm kiếm.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") {
        return;
      }
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return {
    search,
    setSearch,
    searchRef,
    query: queryValue,
    from,
    setFrom,
    to,
    setTo,
    activePreset,
    applyPreset,
    status,
    setStatus: setStatusState,
    sort,
    setSort,
    hasData,
    setHasData,
    studentId,
    clearStudent,
    hasActiveFilters,
    reset,
    selectedVisitId,
    selectVisit,
    replaceVisit,
  };
}

