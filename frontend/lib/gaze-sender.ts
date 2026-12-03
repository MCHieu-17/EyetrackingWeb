import { API_BASE_URL, ApiError } from "@/lib/api/client";
import { postGazeBatch, type GazeBatchInput } from "@/lib/api/student";
import {
  deleteGazeBatch,
  enqueueGazeBatch,
  ensureQueueGeneration,
  gazeBatchQueueId,
  pendingGazeBatches,
  updateGazeBatchAttempt,
  updateGazeBatchGeneration,
} from "@/lib/gaze-queue";

let flushing = false;
let generation: string | null = null;
const queuedFlushes: Array<{ sessionId?: string; keepalive: boolean }> = [];

const retries = new Map<string, { at: number; timer: number }>();
const DELIVERY_EVENT = "eyelearning:gaze-delivery";

export interface GazeDeliveryEvent {
  sessionId: string;
  batchId?: string;
  presentationId?: string;
  state: "retry" | "stored" | "rejected" | "storage_error";
  code?: string;
  status?: number;
  samples?: number;
  stored?: number;
  duplicate?: number;
}

function reportDelivery(event: GazeDeliveryEvent): void {
  if (event.state === "rejected" || event.state === "storage_error") {
    console.warn("Gaze batch delivery", event);
  }
  window.dispatchEvent(new CustomEvent(DELIVERY_EVENT, { detail: event }));
}

export function onGazeDelivery(callback: (event: GazeDeliveryEvent) => void) {
  const listener = (event: Event) =>
    callback((event as CustomEvent<GazeDeliveryEvent>).detail);
  window.addEventListener(DELIVERY_EVENT, listener);
  return () => window.removeEventListener(DELIVERY_EVENT, listener);
}

function deliveryCode(error: unknown): string {
  if (!(error instanceof ApiError)) return "network_error";
  const body = error.detail as { detail?: { code?: unknown } } | undefined;
  return typeof body?.detail?.code === "string"
    ? body.detail.code
    : `http_${error.status}`;
}

function scheduleRetry(sessionId: string, attempts: number, error: unknown): void {
  const backoff = Math.min(30, 2 ** Math.min(attempts, 5));
  const retryAfter = error instanceof ApiError ? error.retryAfter ?? 0 : 0;
  const delay = Math.max(retryAfter, backoff) * 1000 + Math.random() * 250;
  const timer = window.setTimeout(() => {
    retries.delete(sessionId);
    void flushGazeQueue(sessionId);
  }, delay);
  retries.set(sessionId, { timer, at: Date.now() + delay });
}

async function currentGeneration(
  keepIds: readonly string[] = [],
): Promise<string | null> {
  if (generation) return generation;
  try {
    const response = await fetch(`${API_BASE_URL}/api/health`, {
      credentials: "include",
      cache: "no-store",
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      schemaGeneration?: string | null;
      dbInstanceId?: string | null;
    };
    if (!data.schemaGeneration || !data.dbInstanceId) return null;
    generation = `${data.schemaGeneration}:${data.dbInstanceId}`;
    await ensureQueueGeneration(generation, keepIds);
    return generation;
  } catch {
    return null;
  }
}

/**
 * Lỗi 4xx (trừ 408/425/429) là lỗi payload/quyền: gửi lại mãi cũng không
 * qua, nên bỏ batch thay vì để queue kẹt và chặn các batch sau.
 */
function isUnrecoverable(error: { status: number }): boolean {
  const { status } = error;
  if (status < 400 || status >= 500) return false;
  return status !== 408 && status !== 425 && status !== 429;
}

async function flushPass(
  sessionId: string | undefined,
  keepalive: boolean,
): Promise<void> {
  await currentGeneration();
  const pending = await pendingGazeBatches(sessionId);
  for (const item of pending) {
    const retry = retries.get(item.sessionId);
    if (retry && retry.at > Date.now()) continue;
    if (retry) {
      window.clearTimeout(retry.timer);
      retries.delete(item.sessionId);
    }
    const details = {
      sessionId: item.sessionId,
      batchId: item.batch.batchId,
      presentationId: item.batch.presentationId,
      samples: item.batch.samples.length,
    };
    let ack;
    try {
      ack = await postGazeBatch(item.sessionId, item.batch, keepalive);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : undefined;
      const code = deliveryCode(error);
      if (error instanceof ApiError && isUnrecoverable(error)) {
        await deleteGazeBatch(item.id);
        reportDelivery({ ...details, state: "rejected", status, code });
        continue;
      }
      scheduleRetry(item.sessionId, item.attempts, error);
      reportDelivery({ ...details, state: "retry", status, code });
      await updateGazeBatchAttempt(item.id, item.attempts + 1);
      continue;
    }
    await deleteGazeBatch(item.id);
    reportDelivery({
      ...details,
      state: ack.rejected > 0 ? "rejected" : "stored",
      code: ack.rejected > 0 ? "partial_ack" : undefined,
      stored: ack.stored,
      duplicate: ack.duplicate,
    });
  }
}

export async function queueGazeBatch(
  sessionId: string,
  batch: GazeBatchInput,
  keepalive = false,
): Promise<void> {
  // Persist trước khi gọi /health: lúc unload, request health có thể bị hủy
  // nhưng batch vẫn nằm trong IndexedDB cho lần flush sau.
  const id = gazeBatchQueueId(sessionId, batch.batchId);
  try {
    const evicted = await enqueueGazeBatch(sessionId, batch, generation ?? undefined);
    for (const item of evicted) {
      reportDelivery({
        sessionId: item.sessionId,
        batchId: item.batch.batchId,
        presentationId: item.batch.presentationId,
        samples: item.batch.samples.length,
        state: "rejected",
        code: "queue_evicted",
      });
    }
    const gen = await currentGeneration([id]);
    if (gen) await updateGazeBatchGeneration(id, gen);
  } catch {
    reportDelivery({
      sessionId,
      batchId: batch.batchId,
      presentationId: batch.presentationId,
      samples: batch.samples.length,
      state: "storage_error",
      code: "indexed_db",
    });
  }
  void flushGazeQueue(sessionId, keepalive);
}

export async function flushGazeQueue(
  sessionId?: string,
  keepalive = false,
): Promise<void> {
  const request = { sessionId, keepalive };
  if (flushing) {
    // Không bỏ request đến trong lúc đang flush; chạy thêm một lượt sau đó để
    // batch vừa enqueue không bị kẹt lại (đặc biệt khi trang sắp unload).
    queuedFlushes.push(request);
    return;
  }
  flushing = true;
  try {
    let next: { sessionId?: string; keepalive: boolean } | undefined = request;
    while (next) {
      try {
        await flushPass(next.sessionId, next.keepalive);
      } catch {
        if (next.sessionId) {
          reportDelivery({ sessionId: next.sessionId, state: "storage_error", code: "indexed_db" });
        }
      }
      next = queuedFlushes.shift();
    }
  } finally {
    flushing = false;
  }
}
