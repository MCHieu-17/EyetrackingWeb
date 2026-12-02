"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { CourseTeacherAssignment } from "./course-teacher-assignment";
import { StudentPromotion } from "./student-promotion";

type AdminTab = "promotion" | "assignment";

const TABS: { key: AdminTab; label: string; hint: string; icon: string }[] = [
  {
    key: "promotion",
    label: "Nâng cấp giáo viên",
    hint: "Cấp quyền giảng viên cho sinh viên",
    icon: "ri-user-follow-line",
  },
  {
    key: "assignment",
    label: "Phân công giáo viên",
    hint: "Gán giáo viên vào khóa học",
    icon: "ri-group-line",
  },
];

function isAdminTab(value: string | null): value is AdminTab {
  return TABS.some((tab) => tab.key === value);
}

export function AdminManagement() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const active: AdminTab = isAdminTab(tabParam) ? tabParam : "promotion";
  const tabRefs = React.useRef<Record<AdminTab, HTMLButtonElement | null>>({
    promotion: null,
    assignment: null,
  });

  const select = (tab: AdminTab) => {
    const params = new URLSearchParams(searchParams.toString());
    if (tab === "promotion") params.delete("tab");
    else params.set("tab", tab);
    const query = params.toString();
    router.replace(query ? `/admin?${query}` : "/admin", { scroll: false });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const index = TABS.findIndex((tab) => tab.key === active);
    const offset = event.key === "ArrowRight" ? 1 : TABS.length - 1;
    const next = TABS[(index + offset) % TABS.length];
    select(next.key);
    tabRefs.current[next.key]?.focus();
  };

  return (
    <div className="space-y-6">
      <div
        role="tablist"
        aria-label="Quản lý giáo viên"
        onKeyDown={onKeyDown}
        className="flex flex-col gap-1.5 rounded-[18px] border border-border bg-card p-1.5 shadow-xs sm:flex-row"
      >
        {TABS.map((tab) => {
          const selected = tab.key === active;
          return (
            <button
              key={tab.key}
              ref={(node) => {
                tabRefs.current[tab.key] = node;
              }}
              type="button"
              role="tab"
              id={`admin-tab-${tab.key}`}
              aria-selected={selected}
              aria-controls={`admin-panel-${tab.key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => select(tab.key)}
              className={cn(
                "flex flex-1 items-start gap-3 rounded-[14px] px-4 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:bg-muted/60",
              )}
            >
              <Icon name={tab.icon} className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{tab.label}</span>
                <span className="block text-xs text-muted-foreground">
                  {tab.hint}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`admin-panel-${active}`}
        aria-labelledby={`admin-tab-${active}`}
      >
        {active === "promotion" ? (
          <StudentPromotion />
        ) : (
          <CourseTeacherAssignment />
        )}
      </div>
    </div>
  );
}
