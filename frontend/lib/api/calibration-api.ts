// lib/api/calibration-api.ts — HTTP calls tới gaze service (/gaze/*) và
// backend calibration (/api/calibrations). Storage nằm ở calibration-session.ts.

import type { CalPoint } from "@/lib/calibration-geometry";
import { ensureGazeAffinityCookie } from "./calibration-session";
import { getGazeToken } from "./gaze-token";

/**
 * Gọi gaze service kèm Bearer token ngắn hạn của khoá học. 401 (token hết
 * hạn hoặc secret đổi) thì xin token mới và thử lại đúng một lần.
 */
async function gazeFetch(
  courseId: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const send = async (force: boolean) => {
    const token = await getGazeToken(courseId, force);
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(path, { ...init, headers });
  };
  const res = await send(false);
  if (res.status !== 401) return res;
  return send(true);
}

interface SessionCreateResult {
  ok: boolean;
  sessionId?: string;
  error?: string;
}

export async function createGazeSession(
  courseId: string,
  points: CalPoint[],
): Promise<SessionCreateResult> {
  ensureGazeAffinityCookie();
  try {
    const res = await gazeFetch(courseId, "/gaze/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ points }),
    });
    // 1 phiên/user: tab khác đang theo dõi.
    if (res.status === 409) return { ok: false, error: "session_active" };
    if (res.status === 401 || res.status === 403)
      return { ok: false, error: "unauthorized" };
    const data = (await res.json().catch(() => ({}))) as { session_id?: string };
    if (data.session_id) return { ok: true, sessionId: data.session_id };
    return { ok: false, error: `session_${res.status}` };
  } catch {
    return { ok: false, error: "network_error" };
  }
}

interface SampleResult {
  ok: boolean;
  status?: string;
  count?: number;
  error?: string;
}

export async function submitCalibrationSample(
  courseId: string,
  sessionId: string,
  imageBlob: Blob,
  pointId: string,
): Promise<SampleResult> {
  const form = new FormData();
  form.append("image", imageBlob, "frame.jpg");
  form.append("point_id", pointId);
  try {
    const res = await gazeFetch(
      courseId,
      `/gaze/session/${sessionId}/calibrate`,
      { method: "POST", body: form },
    );
    if (res.status === 429) {
      return { ok: false, status: "rate_limited", error: "http_429" };
    }
    const data = (await res.json().catch(() => ({}))) as {
      status?: string;
      count?: number;
    };
    return {
      ok: res.ok,
      status: data.status,
      count: data.count,
      error: res.ok ? undefined : `http_${res.status}`,
    };
  } catch {
    return { ok: false, error: "network_error" };
  }
}

interface TrainResult {
  ok: boolean;
  error?: string;
}

export async function trainGazeSession(
  courseId: string,
  sessionId: string,
): Promise<TrainResult> {
  try {
    const res = await gazeFetch(courseId, `/gaze/session/${sessionId}/train`, {
      method: "POST",
    });
    const data = (await res.json().catch(() => ({}))) as { status?: string };
    if (data.status === "ok") return { ok: true };
    if (data.status === "insufficient_samples")
      return { ok: false, error: "insufficient_samples" };
    return { ok: false, error: `train_${res.status}` };
  } catch {
    return { ok: false, error: "network_error" };
  }
}

export function deleteGazeSession(courseId: string, sessionId: string): void {
  try {
    void gazeFetch(courseId, `/gaze/session/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
      // keepalive để request sống qua pagehide/đóng tab.
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* ignore */
  }
}

export async function checkFace(
  courseId: string,
  imageBlob: Blob,
): Promise<{ ok: boolean; error?: string }> {
  const session = await createGazeSession(courseId, [{ id: "check", x: 0.5, y: 0.5 }]);
  if (!session.ok || !session.sessionId) {
    return { ok: false, error: session.error ?? "network_error" };
  }
  try {
    const r = await submitCalibrationSample(
      courseId,
      session.sessionId,
      imageBlob,
      "check",
    );
    if (r.status === "accepted") return { ok: true };
    if (r.status === "no_face") return { ok: false, error: "no_face" };
    return { ok: false, error: r.status === "invalid_image" ? "invalid_image" : "network_error" };
  } finally {
    deleteGazeSession(courseId, session.sessionId);
  }
}

// Lưu / khôi phục model hiệu chỉnh (.ubj)

/** Tải model .ubj của session (binary) từ gaze service. */
export async function downloadGazeModel(
  courseId: string,
  sessionId: string,
): Promise<Uint8Array | null> {
  try {
    const res = await gazeFetch(
      courseId,
      `/gaze/session/${encodeURIComponent(sessionId)}/model`,
    );
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export async function saveCalibrationToBackend(params: {
  deviceFingerprint: string;
  numPoints: number;
  modelUbjBase64: string;
  screenWidth: number;
  screenHeight: number;
  screenX?: number;
  screenY?: number;
}): Promise<boolean> {
  try {
    const { apiFetch } = await import("./client");
    await apiFetch("/api/calibrations", {
      method: "POST",
      body: {
        deviceFingerprint: params.deviceFingerprint,
        numPoints: params.numPoints,
        modelUbjBase64: params.modelUbjBase64,
        screenWidthPx: params.screenWidth,
        screenHeightPx: params.screenHeight,
        viewportWidthPx: params.screenWidth,
        viewportHeightPx: params.screenHeight,
        devicePixelRatio: globalThis.devicePixelRatio || 1,
        screenXPx: params.screenX,
        screenYPx: params.screenY,
      },
    });
    return true;
  } catch {
    return false;
  }
}

function getGazeWsOrigin(): string {
  const raw = (process.env.NEXT_PUBLIC_GAZE_URL?.trim() || "").replace(/\/+$/, "");

  // Same-origin: để trống hoặc "/gaze" -> nối qua rewrite của Next.js.
  if (!raw || raw === "/gaze") {
    if (typeof window === "undefined") return "";
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    return `${scheme}://${window.location.host}/gaze`;
  }

  // URL tuyệt đối: đổi http(s) -> ws(s).
  if (/^wss?:\/\//i.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
  }

  // Giá trị tương đối khác (vd "gaze.example.com") -> coi là host.
  if (typeof window === "undefined") return "";
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${raw.replace(/^\/+/, "")}`;
}

export function gazeStreamUrl(sessionId: string): string {
  return `${getGazeWsOrigin()}/session/${sessionId}/stream`;
}
