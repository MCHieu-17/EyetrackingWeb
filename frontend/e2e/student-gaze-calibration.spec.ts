import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { GazeBatchInput } from "../lib/api/student";
import { apiToken, authenticate, fixtures } from "./support/fixtures";

const enabled = process.env.E2E_GAZE === "1";
const FACE = path.resolve(
  __dirname,
  "../../services/gaze/tests/fixtures/face_sample.jpg",
);

/**
 * Camera giả: ghép fixture mặt tĩnh vào canvas 960×640 rồi trả captureStream.
 * Gaze service thật vẫn chạy MediaPipe + UniGaze trên từng ảnh calibration.
 */
async function stubCamera(page: Page): Promise<void> {
  await page.route("**/__e2e__/face.jpg", (route) =>
    route.fulfill({ path: FACE, contentType: "image/jpeg" }),
  );
  await page.addInitScript(() => {
    const media = navigator.mediaDevices;
    if (!media) return;
    const original = media.getUserMedia.bind(media);
    media.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      if (!constraints || constraints.video === false) {
        return original(constraints);
      }
      const image = new Image();
      image.src = "/__e2e__/face.jpg";
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = 640;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("không tạo được 2d context");
      const paint = () => {
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        requestAnimationFrame(paint);
      };
      paint();
      return canvas.captureStream(15);
    };
  });
}

test.describe("hiệu chỉnh điểm nhìn", () => {
  test.skip(!enabled, "Đặt E2E_GAZE=1 và chạy stack gaze thật");

  test("student hiệu chỉnh rồi ghi gaze khi thiếu randomUUID và phải gửi lại batch", async ({ page, request }) => {
    test.setTimeout(180_000);
    const data = fixtures();
    const teacher = await apiToken(request, "teacher@school.edu.vn");
    const setCalibration = (requireCalibration: boolean) => request.patch(
      `/api/teacher/courses/${data.course_id}/require-calibration`,
      { data: { requireCalibration }, headers: { Authorization: `Bearer ${teacher}` } },
    );
    expect((await setCalibration(true)).ok()).toBeTruthy();
    try {
      await stubCamera(page);
      await page.addInitScript(() => {
        Object.defineProperty(Crypto.prototype, "randomUUID", { value: undefined });
        // Headless đặt screen bằng viewport khi resize. Mô phỏng phần chrome
        // của cửa sổ bình thường để heuristic F11 vẫn chạy đúng.
        Object.defineProperty(window, "outerHeight", { get: () => window.innerHeight + 80 });
      });

      let releasePdf: (() => void) | undefined;
      const pdfReady = new Promise<void>((resolve) => { releasePdf = resolve; });
      await page.route("**/media/assets/*/file", async (route) => {
        await pdfReady;
        await route.continue();
      });
      const entries: GazeBatchInput[] = [];
      let batchId: string | undefined;
      let firstStored = 0;
      await page.route("**/api/learning-sessions/*/gaze-batches", async (route) => {
        const payload = route.request().postDataJSON() as GazeBatchInput;
        batchId ??= payload.batchId;
        if (batchId !== payload.batchId) {
          await route.continue();
          return;
        }
        entries.push(payload);
        if (entries.length === 1) {
          await route.fulfill({
            status: 429,
            headers: { "Retry-After": "1" },
            json: { detail: { code: "rate_limited" } },
          });
        } else if (entries.length === 2) {
          const response = await route.fetch();
          expect(response.ok(), await response.text()).toBeTruthy();
          firstStored = (await response.json()).stored;
          await route.abort("connectionreset");
        } else {
          await route.continue();
        }
      });
      await authenticate(page, request, "student");
      await page.goto("/student");
      await expect(page).toHaveURL(/\/student/);

      await page.goto(
        `/student/courses/${data.course_id}/calibrate?lesson=${encodeURIComponent(data.lesson_id)}`,
      );
      const dot = page.getByRole("button", { name: /Điểm hiệu chỉnh/ });
      await expect(dot).toBeVisible({ timeout: 30_000 });

      for (let index = 0; index < 25; index += 1) {
        await expect(dot).toHaveAccessibleName(
          `Điểm hiệu chỉnh ${index + 1}/25`,
          { timeout: 30_000 },
        );
        await dot.click();
        if (index < 24) {
          await expect(dot).toHaveAccessibleName(
            `Điểm hiệu chỉnh ${index + 2}/25`,
            { timeout: 30_000 },
          );
        }
      }

      await page.waitForURL(
        (url) => url.pathname === `/student/courses/${data.course_id}`,
        { timeout: 60_000 },
      );
      const sessionId = await page.evaluate(() =>
        localStorage.getItem("gaze_session_id"),
      );
      expect(sessionId).toBeTruthy();
      await expect(page.getByText("Đang chờ đo vị trí trang PDF để ghi điểm nhìn."))
        .toBeVisible({ timeout: 15_000 });
      // Vượt mốc 5 giây của fallback cũ để phát hiện batch lấy khung slide
      // khi PDF chưa báo kích thước trang.
      await expect(page.waitForRequest("**/gaze-batches", { timeout: 5_700 }))
        .rejects.toThrow(/Timeout/);
      expect(entries).toHaveLength(0);
      const layoutSaved = page.waitForResponse(
        (response) => response.url().endsWith("/layouts") && response.status() === 201,
        { timeout: 20_000 },
      );
      releasePdf?.();
      const recordedLayout = await (await layoutSaved).json();
      expect(recordedLayout.id).toMatch(/^[0-9a-f-]{36}$/);
      const retry = await page.waitForResponse(async (response) => {
        if (!response.url().endsWith("/gaze-batches") || !response.ok()) return false;
        const ack = await response.json();
        return ack.batchId === batchId && ack.duplicate > 0;
      }, { timeout: 30_000 });
      expect(firstStored).toBeGreaterThan(0);
      expect(await retry.json()).toMatchObject({ stored: 0, duplicate: firstStored });
      expect(entries).toHaveLength(3);
      expect(entries[1]).toEqual(entries[0]);
      expect(entries[2]).toEqual(entries[0]);
      expect(entries[0]).toMatchObject({
        batchId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        layoutId: recordedLayout.id,
        layouts: [{ id: recordedLayout.id }],
      });

      const nextPresentation = page.waitForResponse((response) =>
        response.url().endsWith("/presentations") &&
        response.ok() &&
        response.request().postDataJSON()?.slideId === data.slide_ids[1],
        { timeout: 15_000 },
      );
      await page.keyboard.press("ArrowRight");
      const view = await (await nextPresentation).json();
      const nextBatch = await page.waitForResponse((response) =>
        response.url().endsWith("/gaze-batches") &&
        response.ok() &&
        response.request().postDataJSON()?.presentationId === view.id,
        { timeout: 15_000 },
      );
      const slideBatch = nextBatch.request().postDataJSON() as GazeBatchInput;
      expect(slideBatch.presentationId).not.toBe(entries[0].presentationId);
      expect(slideBatch.layoutId).not.toBe(entries[0].layoutId);

      const resizedBatch = page.waitForResponse((response) => {
        if (!response.url().endsWith("/gaze-batches") || !response.ok()) return false;
        const batch = response.request().postDataJSON() as GazeBatchInput;
        return batch.presentationId === view.id && batch.layoutId !== slideBatch.layoutId;
      }, { timeout: 15_000 });
      await page.setViewportSize({ width: 1120, height: 760 });
      const updated = (await resizedBatch).request().postDataJSON() as GazeBatchInput;
      expect(updated.layouts?.[0].id).toBe(updated.layoutId);
      expect(updated.layouts?.[0].layoutNo).toBeGreaterThan(slideBatch.layouts?.[0].layoutNo ?? 0);
      const closedVisit = page.waitForResponse(
        (response) => response.request().method() === "PATCH" &&
          /\/api\/course-visits\/[^/]+$/.test(response.url()) && response.ok(),
        { timeout: 15_000 },
      );
      await page.getByRole("button", { name: "Kết thúc ca học" }).click();
      expect(await (await closedVisit).json()).toMatchObject({ status: "ended" });
      await expect(page).toHaveURL(/\/student$/);
    } finally {
      expect((await setCalibration(false)).ok()).toBeTruthy();
    }
  });
});
