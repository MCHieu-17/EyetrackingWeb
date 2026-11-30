// lib/api/gaze-token.ts — token ngắn hạn cho gaze service.
//
// Backend cấp qua `POST /api/courses/{id}/gaze-token` sau khi kiểm tra đăng
// nhập + enrollment. Token HMAC sống 15 phút và gaze service verify offline
// (không gọi backend theo từng frame). Cache theo courseId và tự xin lại khi
// gần hết hạn (mặc định còn < 60 giây).

import { apiFetch } from "./client";

interface GazeTokenResponse {
  token: string;
  expiresIn: number;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

const REFRESH_MARGIN_MS = 60_000;
const cache = new Map<string, CachedToken>();
const inflight = new Map<string, Promise<string | null>>();

/** Token còn hạn trong bộ nhớ (không gọi mạng); null nếu chưa có/hết hạn. */
export function peekGazeToken(courseId: string): string | null {
  const cached = cache.get(courseId);
  if (!cached) return null;
  return cached.expiresAt - Date.now() > REFRESH_MARGIN_MS ? cached.token : null;
}

/**
 * Lấy token còn hạn cho khoá học. `force` bỏ qua cache (dùng khi gaze trả 401).
 * Trả null khi backend từ chối cấp (chưa đăng nhập/chưa enroll).
 */
export function getGazeToken(courseId: string, force = false): Promise<string | null> {
  if (!force) {
    const cached = cache.get(courseId);
    if (cached && cached.expiresAt - Date.now() > REFRESH_MARGIN_MS) {
      return Promise.resolve(cached.token);
    }
  }
  const pending = inflight.get(courseId);
  if (pending) return pending;

  const request = apiFetch<GazeTokenResponse>(
    `/api/courses/${encodeURIComponent(courseId)}/gaze-token`,
    { method: "POST" },
  )
    .then((data) => {
      cache.set(courseId, {
        token: data.token,
        expiresAt: Date.now() + data.expiresIn * 1000,
      });
      return data.token;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(courseId);
    });

  inflight.set(courseId, request);
  return request;
}

/** Xoá token khỏi cache (đăng xuất, đổi tài khoản, hoặc backend đổi secret). */
export function clearGazeToken(courseId?: string): void {
  if (courseId) cache.delete(courseId);
  else cache.clear();
}
