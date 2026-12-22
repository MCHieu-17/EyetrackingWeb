import { expect, test, type WebSocketRoute } from "@playwright/test";
import { apiToken, authenticate, fixtures } from "./support/fixtures";

test("cảnh báo khuôn mặt tự ẩn và không cản học hay làm quiz", async ({ page, request }) => {
  test.setTimeout(60_000);
  const data = fixtures();
  const teacher = await apiToken(request, "teacher@school.edu.vn");
  const setCalibration = (requireCalibration: boolean) => request.patch(
    `/api/teacher/courses/${data.course_id}/require-calibration`,
    { data: { requireCalibration }, headers: { Authorization: `Bearer ${teacher}` } },
  );
  expect((await setCalibration(true)).ok()).toBeTruthy();
  try {
    const fingerprint = "web-e2e-camera-warning";
    const student = await apiToken(request, "student@school.edu.vn");
    const calibration = await request.post("/api/calibrations", {
      headers: { Authorization: `Bearer ${student}` },
      data: { deviceFingerprint: fingerprint, numPoints: 25, modelUbjBase64: "e30=" },
    });
    expect(calibration.ok()).toBeTruthy();
    await page.addInitScript((deviceFingerprint) => {
      localStorage.setItem("gaze_device_fingerprint", deviceFingerprint);
      localStorage.setItem("gaze_session_id", "e2e-camera-warning");
      Object.defineProperty(window, "outerHeight", { get: () => window.innerHeight + 80 });
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 240;
        const context = canvas.getContext("2d")!;
        const paint = () => {
          context.fillRect(0, 0, canvas.width, canvas.height);
          requestAnimationFrame(paint);
        };
        paint();
        return canvas.captureStream(15);
      };
    }, fingerprint);
    let status: "ok" | "no_face" | "overloaded" | "silent" = "ok";
    let socket: WebSocketRoute | undefined;
    let replies = 0;
    let firstNoFaceReplyAt: number | undefined;
    await page.routeWebSocket("**/gaze/session/*/stream", (route) => {
      socket = route;
      route.onMessage((message) => {
        if (typeof message === "string" || status === "silent") return;
        const headerSize = message.readUInt32BE();
        const header = JSON.parse(message.toString("utf8", 4, 4 + headerSize));
        if (status === "no_face") firstNoFaceReplyAt ??= performance.now();
        route.send(JSON.stringify({
          ...header,
          status,
          ...(status === "ok" ? { ok: true, x: 0.5, y: 0.5 } : { ok: false, error: status }),
        }));
        replies += 1;
      });
    });
    const waitForReplies = async () => {
      const before = replies;
      await expect.poll(() => replies).toBeGreaterThan(before);
    };
    const setHidden = (hidden: boolean) => page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);

    await authenticate(page, request, "student");
    await page.goto(`/student/courses/${data.course_id}`);
    await expect(page.getByRole("heading", { name: "Bài giảng E2E" })).toBeVisible();
    const pdf = page.locator('canvas[data-pdf-painted="1"]');
    await expect(pdf).toBeVisible();
    await waitForReplies();
    const banner = page.getByRole("status").filter({ hasText: "Camera chưa nhận diện được khuôn mặt" });
    const next = page.getByRole("button", { name: "Sau" });

    status = "no_face";
    await waitForReplies();
    await expect(banner).toHaveCount(0);
    status = "ok";
    await waitForReplies();
    await expect(banner).toHaveCount(0);

    // Quá tải kéo dài không báo mất mặt.
    status = "overloaded";
    await expect(page.getByText(/Chưa nhận được kết quả điểm nhìn/)).toBeVisible();
    await expect(banner).toHaveCount(0);
    status = "ok";
    await expect(page.getByText(/Chưa nhận được kết quả điểm nhìn/)).toHaveCount(0);

    await next.focus();
    const pdfBeforeWarning = await pdf.boundingBox();
    firstNoFaceReplyAt = undefined;
    status = "no_face";
    await expect(banner).toBeVisible({ timeout: 4_500 });
    expect(performance.now() - (firstNoFaceReplyAt ?? Infinity)).toBeGreaterThanOrEqual(3_000);
    await expect(next).toBeFocused();
    expect(await pdf.boundingBox()).toEqual(pdfBeforeWarning);
    await next.click();
    await expect(page.getByText(/2\s*\/\s*2/)).toBeVisible();
    await expect(banner).toBeVisible();

    status = "ok";
    await expect(banner).toHaveCount(0, { timeout: 2_000 });
    status = "no_face";
    await expect(banner).toBeVisible();
    await setHidden(true);
    await expect(banner).toHaveCount(0, { timeout: 2_000 });
    await setHidden(false);
    await waitForReplies();
    await expect(banner).toHaveCount(0);
    await expect(banner).toBeVisible();

    await page.getByRole("button", { name: "Bài tập E2E", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Bài tập E2E" })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(banner).toBeVisible();
    const bannerBox = await banner.boundingBox();
    expect(bannerBox).not.toBeNull();
    expect(bannerBox!.x).toBeGreaterThanOrEqual(0);
    expect(bannerBox!.x + bannerBox!.width).toBeLessThanOrEqual(390);
    await expect(page.getByRole("group", { name: /Xem trước camera/ })).toHaveCount(0);

    const submit = page.getByRole("button", { name: "Nộp bài" });
    const retry = page.getByRole("button", { name: "Làm lại", exact: true });
    await expect(submit.or(retry)).toBeVisible();
    if (await retry.isVisible()) {
      await retry.click();
      await page.getByRole("dialog").getByRole("button", { name: "Làm lại", exact: true }).click();
    }
    await page.getByText("2", { exact: true }).click();
    await expect(banner).toBeVisible();
    await submit.click();
    await expect(page.getByText(/1\/1 điểm/)).toBeVisible();

    status = "silent";
    await expect(banner).toHaveCount(0, { timeout: 4_000 });
    status = "no_face";
    await expect(banner).toBeVisible();
    status = "silent";
    await socket?.close({ code: 1011 });
    await expect(banner).toHaveCount(0, { timeout: 2_000 });
  } finally {
    expect((await setCalibration(false)).ok()).toBeTruthy();
  }
});
