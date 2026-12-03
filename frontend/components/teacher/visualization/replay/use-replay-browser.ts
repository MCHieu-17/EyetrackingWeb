"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { CourseVisitsQuery } from "@/lib/api/visits";
import {
  DATE_PRESETS,
  localDateIso,
  matchDatePreset,
  presetDateRange,
  REPLAY_WINDOW_DAYS,
  type DatePreset,
} from "../date-range";

/** Trần API cho phép; danh sách ca của một khóa thường nhỏ hơn nhiều. */
export const VISIT_LIMIT = 1000;

export interface ReplaySeed {
  from: string;
  to: string;
  studentId: string;
  visitId: string;
}

/**
 * Đọc bộ lọc ban đầu từ URL một lần khi mở tab (deep link từ tab Học viên).
 * Sau đó state React là nguồn sự thật — URL chỉ được ghi lại bằng
 * `history.replaceState`, không điều hướng router.
 */
export function readReplaySeed(): ReplaySeed {
  const range = presetDateRange(REPLAY_WINDOW_DAYS);
  if (typeof window === "undefined") {
    return { from: range.from, to: range.to, studentId: "", visitId: "" };
  }
  const params = new URLSearchParams(window.location.search);
  const hasRange = params.has("from") || params.has("to");
  return {
    from: hasRange ? (params.get("from") ?? "") : range.from,
    to: hasRange ? (params.get("to") ?? "") : range.to,
    studentId: params.get("studentId") ?? "",
    visitId: params.get("visitId") ?? "",
  };
}

export function useReplayBrowser({
  courseId,
  seed,
}: {
  courseId: string;
  seed: ReplaySeed;
}) {
  const [from, setFrom] = useState(seed.from);
  const [to, setTo] = useState(seed.to);
  const [studentId, setStudentId] = useState(seed.studentId);
  const [visitId, setVisitId] = useState(seed.visitId);
  const [includeNoData, setIncludeNoDataState] = useState(false);
  // Tăng mỗi khi người dùng chủ động đổi bộ lọc: panel chỉ tự chọn ca khác
  // sau thao tác đó, còn deep link thì giữ nguyên ca đang mở.
  const [filterEpoch, setFilterEpoch] = useState(0);
  const bumpFilter = useCallback(() => setFilterEpoch((value) => value + 1), []);

  /** Bộ lọc dùng chung cho danh sách ca và danh sách học viên. */
  const baseQuery = useMemo<CourseVisitsQuery>(
    () => ({
      from: localDateIso(from),
      to: localDateIso(to, true),
      sort: "recent",
      hasData: includeNoData ? undefined : true,
      limit: VISIT_LIMIT,
    }),
    [from, to, includeNoData],
  );

  const listQuery = useMemo<CourseVisitsQuery>(
    () => (studentId ? { ...baseQuery, studentId } : baseQuery),
    [baseQuery, studentId],
  );

  const activePreset = matchDatePreset(from, to);

  const applyPreset = useCallback(
    (preset: DatePreset) => {
      const range = presetDateRange(
        DATE_PRESETS.find((item) => item.key === preset)?.days ?? null,
      );
      setFrom(range.from);
      setTo(range.to);
      bumpFilter();
    },
    [bumpFilter],
  );

  const setCustomRange = useCallback(
    (nextFrom: string, nextTo: string) => {
      setFrom(nextFrom);
      setTo(nextTo);
      bumpFilter();
    },
    [bumpFilter],
  );

  /** Nới khoảng ngày cho deep link mà không tính là thao tác lọc của người dùng. */
  const adjustRange = useCallback((nextFrom: string, nextTo: string) => {
    setFrom(nextFrom);
    setTo(nextTo);
  }, []);

  const selectVisit = useCallback((next: string) => setVisitId(next), []);

  const setStudent = useCallback(
    (next: string) => {
      setStudentId(next);
      bumpFilter();
    },
    [bumpFilter],
  );

  const setIncludeNoData = useCallback(
    (next: boolean) => {
      setIncludeNoDataState(next);
      bumpFilter();
    },
    [bumpFilter],
  );

  const clearStudent = useCallback(() => {
    setStudentId("");
    bumpFilter();
  }, [bumpFilter]);

  // Đồng bộ URL "im lặng": replaceState không kích hoạt navigation của Next,
  // nên không có RSC round-trip và không thêm history entry cho mỗi ca.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    params.set("tab", "visualization");
    params.set("mode", "replay");
    const values: [string, string][] = [
      ["from", from],
      ["to", to],
      ["studentId", studentId],
      ["visitId", visitId],
    ];
    for (const [key, value] of values) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    for (const legacy of ["q", "status", "sort", "hasData", "scope"]) {
      params.delete(legacy);
    }
    const search = `?${params.toString()}`;
    if (search === window.location.search) return;
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${search}`,
    );
  }, [from, studentId, to, visitId]);

  return {
    courseId,
    from,
    to,
    studentId,
    visitId,
    includeNoData,
    filterEpoch,
    baseQuery,
    listQuery,
    activePreset,
    applyPreset,
    setCustomRange,
    adjustRange,
    selectVisit,
    setStudent,
    setIncludeNoData,
    clearStudent,
  };
}
