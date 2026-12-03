"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface StudentOption {
  id: string;
  name: string;
  code: string;
  visitCount: number;
}

/**
 * Combobox chọn học viên: một nút + panel tìm kiếm. Không dùng thư viện ngoài
 * để giữ phạm vi thay đổi nhỏ; đủ a11y cơ bản (listbox + bàn phím + Escape).
 */
export function StudentPicker({
  students,
  value,
  selectedName,
  onChange,
}: {
  students: StudentOption[];
  value: string;
  /** Tên dự phòng khi học viên đang chọn không còn trong khoảng ngày. */
  selectedName?: string;
  onChange: (studentId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listId = useId();

  const selected = students.find((student) => student.id === value) ?? null;
  const label = value ? (selected?.name ?? selectedName ?? "Học viên") : "Tất cả học viên";

  const options = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase("vi");
    if (!needle) return students;
    return students.filter((student) =>
      `${student.name} ${student.code}`.toLocaleLowerCase("vi").includes(needle),
    );
  }, [search, students]);

  const choices = useMemo(
    () => [{ id: "", name: "Tất cả học viên" } as const, ...options],
    [options],
  );

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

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

  const choose = (studentId: string) => {
    onChange(studentId);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            setOpen(false);
            return;
          }
          setSearch("");
          setHighlight(0);
          setOpen(true);
        }}
        className={cn(
          "flex h-10 max-w-[260px] items-center gap-2 rounded-2xl border bg-card px-3 text-sm shadow-xs transition-colors",
          value
            ? "border-primary/40 text-foreground"
            : "border-border text-muted-foreground hover:text-foreground",
        )}
      >
        <Icon name="ri-user-line" className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left font-medium">{label}</span>
        <Icon
          name="ri-arrow-down-s-line"
          className={cn("size-4 shrink-0 transition-transform", open && "rotate-180")}
        />
      </button>

      {open && (
        <div
          className="absolute left-0 top-[calc(100%+6px)] z-40 w-[min(320px,calc(100vw-2rem))] overflow-hidden rounded-[18px] border border-border bg-popover shadow-lg"
          role="dialog"
          aria-label="Chọn học viên"
        >
          <div className="border-b border-border p-2">
            <Input
              ref={inputRef}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setHighlight(0);
              }}
              placeholder="Tìm học viên..."
              aria-label="Tìm học viên"
              aria-controls={listId}
              className="h-9 rounded-xl bg-muted/40 px-3 text-sm"
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setHighlight((index) => Math.min(choices.length - 1, index + 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setHighlight((index) => Math.max(0, index - 1));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const choice = choices[highlight];
                  if (choice) choose(choice.id);
                }
              }}
            />
          </div>
          <div
            id={listId}
            role="listbox"
            aria-label="Danh sách học viên"
            className="max-h-[280px] overflow-y-auto p-1"
          >
            {choices.length === 1 ? (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                Không có học viên khớp tìm kiếm.
              </p>
            ) : null}
            {choices.map((choice, index) => {
              const active = choice.id === value;
              return (
                <button
                  key={choice.id || "all"}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-highlight={index === highlight || undefined}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={() => choose(choice.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-sm transition-colors",
                    active ? "bg-accent font-semibold text-success" : "text-foreground",
                    index === highlight && !active && "bg-muted/60",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {choice.name}
                    {"code" in choice && choice.code ? (
                      <span className="ml-1 text-[11px] font-normal text-muted-foreground">
                        · {choice.code}
                      </span>
                    ) : null}
                  </span>
                  {"visitCount" in choice && choice.visitCount > 0 ? (
                    <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                      {choice.visitCount} ca
                    </span>
                  ) : null}
                  {active ? <Icon name="ri-check-line" className="size-4 shrink-0" /> : null}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
