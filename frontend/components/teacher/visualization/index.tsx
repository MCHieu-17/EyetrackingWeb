"use client";

import { useMemo, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import { useCourseTree } from "@/hooks/use-teacher";
import { cn } from "@/lib/utils";
import type { SummaryScope } from "@/lib/types/visualization";
import { ReplayPanel } from "./replay/replay-panel";
import { readReplaySeed, type ReplaySeed } from "./replay/use-replay-browser";
import { SummaryPanel } from "./summary/summary-panel";

type Mode = "replay" | "summary";

interface VisualizationSeed {
  mode: Mode;
  scope: SummaryScope;
  studentId: string;
  replay: ReplaySeed;
}

/**
 * Đọc URL một lần khi mở tab. Sau đó state React là nguồn sự thật và URL chỉ
 * được cập nhật bằng `history.replaceState` — đổi ca/đổi mode không điều hướng
 * router, nên không có RSC round-trip hay unmount player.
 */
function readSeed(): VisualizationSeed {
  const replay = readReplaySeed();
  if (typeof window === "undefined") {
    return { mode: "replay", scope: "cohort", studentId: "", replay };
  }
  const params = new URLSearchParams(window.location.search);
  const studentId = params.get("studentId") ?? "";
  const scopeParam = params.get("scope");
  return {
    mode: params.get("mode") === "summary" ? "summary" : "replay",
    scope:
      scopeParam === "visit" || scopeParam === "student" || scopeParam === "cohort"
        ? scopeParam
        : studentId
          ? "student"
          : "cohort",
    studentId,
    replay,
  };
}

function readScope(params: URLSearchParams, studentId: string): SummaryScope {
  const scopeParam = params.get("scope");
  if (scopeParam === "visit" || scopeParam === "student" || scopeParam === "cohort") {
    return scopeParam;
  }
  return studentId ? "student" : "cohort";
}

export function VisualizationTab({ courseId }: { courseId: string }) {
  const [seed] = useState(readSeed);
  const [mode, setMode] = useState<Mode>(seed.mode);
  const [replaySeed, setReplaySeed] = useState<ReplaySeed>(seed.replay);
  const [summaryStudentId, setSummaryStudentId] = useState(seed.studentId);
  const [summaryScope, setSummaryScope] = useState<SummaryScope>(seed.scope);

  const tree = useCourseTree(courseId);

  const changeMode = (next: Mode) => {
    if (next === mode) return;
    const params = new URLSearchParams(window.location.search);
    params.set("tab", "visualization");
    params.set("mode", next);
    if (next === "summary") {
      const studentId = params.get("studentId") ?? "";
      setSummaryStudentId(studentId);
      setSummaryScope(readScope(params, studentId));
    } else {
      // Quay lại replay: lấy đúng ca/bộ lọc đang ghi trong URL.
      setReplaySeed(readReplaySeed());
    }
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}?${params.toString()}`,
    );
    setMode(next);
  };

  const lessons = useMemo(
    () => tree.data?.flatMap((module) => module.lessons) ?? [],
    [tree.data],
  );

  const modeSwitch = (
    <div className="flex shrink-0 rounded-full border border-border bg-card p-1 shadow-xs">
      <button
        type="button"
        onClick={() => changeMode("replay")}
        className={cn(
          "flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors",
          mode === "replay"
            ? "bg-primary text-primary-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <Icon name="ri-play-circle-line" className="size-3.5" />
        Xem lại ca học
      </button>
      <button
        type="button"
        onClick={() => changeMode("summary")}
        className={cn(
          "flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors",
          mode === "summary"
            ? "bg-primary text-primary-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <Icon name="ri-bar-chart-line" className="size-3.5" />
        Tổng hợp
      </button>
    </div>
  );

  return (
    <div className="space-y-3">
      {mode === "replay" ? (
        <ReplayPanel
          courseId={courseId}
          seed={replaySeed}
          leading={modeSwitch}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            {modeSwitch}
            <p className="text-xs text-muted-foreground">
              Thống kê thời lượng nhìn theo AOI, bài học, học viên và ca.
            </p>
          </div>
          {tree.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-24 rounded-[20px]" />
              <Skeleton className="h-[360px] rounded-[20px]" />
            </div>
          ) : tree.isError ? (
            <div className="rounded-[18px] border border-destructive/20 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              Không tải được cấu trúc khóa học để lọc bài giảng.
            </div>
          ) : (
            <SummaryPanel
              courseId={courseId}
              tree={tree.data ?? []}
              initialStudentId={summaryStudentId}
              initialScope={summaryScope}
            />
          )}
        </>
      )}

      {mode === "summary" && lessons.length === 0 && !tree.isLoading && (
        <p className="text-xs text-muted-foreground">
          Khóa học chưa có bài học; một số bộ lọc sẽ trống.
        </p>
      )}
    </div>
  );
}
