"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createCourseVisit,
  endCourseVisit,
  heartbeatCourseVisit,
} from "@/lib/api/visits";

import { ApiError } from "@/lib/api/client";

const VISIT_KEY_PREFIX = "course_visit_key:";
const HEARTBEAT_MS = 60_000;
const END_GRACE_MS = 1_500;

// StrictMode/route transition: huỷ việc kết thúc visit nếu hook được mount lại
// trong thời gian ngắn với cùng visitId.
const pendingEnds = new Map<string, number>();

function visitKeyFor(courseId: string): string {
  const storageKey = `${VISIT_KEY_PREFIX}${courseId}`;
  const existing = globalThis.sessionStorage?.getItem(storageKey);
  if (existing) return existing;
  const key =
    globalThis.crypto?.randomUUID?.() ??
    `visit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  globalThis.sessionStorage?.setItem(storageKey, key);
  return key;
}

function rotateVisitKey(courseId: string): string {
  const storageKey = `${VISIT_KEY_PREFIX}${courseId}`;
  const key =
    globalThis.crypto?.randomUUID?.() ??
    `visit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  globalThis.sessionStorage?.setItem(storageKey, key);
  return key;
}

export interface CourseVisitState {
  visitId: string | null;
  ready: boolean;
  error: string | null;
  renew: () => void;
  end: (id: string) => Promise<void>;
}

/**
 * Tạo/kết thúc "ca học" khi sinh viên vào/rời trang khóa.
 * Visit được dùng chung cho mọi lesson trong cùng lần vào khóa.
 */
export function useCourseVisit({
  courseId,
  enrollmentId,
}: {
  courseId: string;
  enrollmentId: string | null;
}): CourseVisitState {
  const [visitId, setVisitId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const visitIdRef = useRef<string | null>(null);
  const [revision, setRevision] = useState(0);
  const renew = useCallback(() => {
    visitIdRef.current = null;
    setVisitId(null);
    setRevision((value) => value + 1);
  }, []);
  const end = useCallback(async (id: string) => {
    await endCourseVisit(id);
    if (visitIdRef.current === id) {
      visitIdRef.current = null;
      setVisitId(null);
    }
  }, []);

  const clearPendingEnd = useCallback((id: string) => {
    const timer = pendingEnds.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      pendingEnds.delete(id);
    }
  }, []);

  useEffect(() => {
    if (!enrollmentId) {
      visitIdRef.current = null;
      return;
    }

    let disposed = false;
    let createdId: string | null = null;

    const create = async () => {
      const key = visitKeyFor(courseId);
      let visit = await createCourseVisit({ enrollmentId, visitKey: key });
      if (visit.status !== "active") {
        // Key cũ đã kết thúc (tab được khôi phục): xoay key và tạo ca mới.
        visit = await createCourseVisit({
          enrollmentId,
          visitKey: rotateVisitKey(courseId),
        });
      }
      if (disposed || visit.status !== "active") return;
      createdId = visit.id;
      visitIdRef.current = visit.id;
      clearPendingEnd(visit.id);
      setVisitId(visit.id);
      setError(null);
    };

    void create().catch(() => {
      if (!disposed) {
        setVisitId(null);
        setError("Không tạo được ca học");
      }
    });

    let checking = false;
    const checkHeartbeat = async () => {
      const id = visitIdRef.current;
      if (checking || !id || document.visibilityState !== "visible") return;
      checking = true;
      try {
        await heartbeatCourseVisit(id);
      } catch (error) {
        if (!disposed && visitIdRef.current === id && error instanceof ApiError && error.status === 409) renew();
      } finally {
        checking = false;
      }
    };
    const heartbeat = window.setInterval(checkHeartbeat, HEARTBEAT_MS);
    const onVisible = () => void checkHeartbeat();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) renew();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    window.addEventListener("pageshow", onPageShow);

    const unload = () => {
      const id = visitIdRef.current;
      if (!id) return;
      visitIdRef.current = null;
      void endCourseVisit(id, true).catch(() => {});
    };

    const onPageHide = unload;

    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);

    return () => {
      disposed = true;
      window.clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);

      const id = createdId === visitIdRef.current ? createdId : null;
      if (!id) return;
      // Không kết thúc ngay: StrictMode/route transition có thể mount lại.
      const timer = window.setTimeout(() => {
        pendingEnds.delete(id);
        if (visitIdRef.current === id) {
          visitIdRef.current = null;
          setVisitId(null);
        }
        void endCourseVisit(id, true).catch(() => {});
      }, END_GRACE_MS);
      pendingEnds.set(id, timer);
    };
  }, [courseId, enrollmentId, revision, clearPendingEnd, renew]);

  const activeVisitId = enrollmentId ? visitId : null;
  return { visitId: activeVisitId, ready: Boolean(activeVisitId), error, renew, end };
}
