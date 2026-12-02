import { expect, test } from "@playwright/test";
import { fixtures, storageStateFor } from "./support/fixtures";
import { sendChatQuestion, stubChatStream } from "./support/chat-stream";

/**
 * Giới hạn thời gian tối thiểu mỗi slide: bật cờ cấp khóa với hướng "chỉ chặn
 * chuyển tới" thì reader chặn nút "Sau" (và "Bài tiếp theo" ở slide cuối) cho
 * tới khi đủ số giây, còn "Trước" vẫn tự do.
 *
 * Dùng khóa seed (đã publish + enroll + có PDF 2 trang) và luôn trả cờ về tắt
 * trong `finally` để không ảnh hưởng các spec khác (`workers: 1`).
 */
test("giới hạn thời gian mỗi slide chặn chuyển tới rồi mở khoá", async ({
  browser,
  request,
  baseURL,
}) => {
  const data = fixtures();
  const teacherState = await storageStateFor(request, "teacher");
  const studentState = await storageStateFor(request, "student");
  const teacher = await browser.newContext({ storageState: teacherState, baseURL });
  const student = await browser.newContext({ storageState: studentState, baseURL });
  const api = teacher.request;
  const csrf = (await teacher.cookies()).find((c) => c.name === "csrf_token")?.value;
  if (!csrf) throw new Error("Thiếu cookie csrf_token của giáo viên");
  const headers = { "X-CSRF-Token": csrf };

  const setDwell = (patch: Record<string, unknown>) =>
    api.patch(`/api/teacher/courses/${data.course_id}/slide-dwell`, {
      headers,
      data: patch,
    });

  const enabled = await setDwell({
    slideMinDwellEnabled: true,
    slideMinDwellSeconds: 15,
    slideMinDwellScope: "forward",
  });
  expect(enabled.ok()).toBeTruthy();

  try {
    const page = await student.newPage();
    await page.clock.install();
    await page.addInitScript(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
    });
    await stubChatStream(page, data);
    await page.goto(`/student/courses/${data.course_id}`);
    await expect(
      page.getByRole("heading", { name: "Bài giảng E2E" }),
    ).toBeVisible();

    // Slide 1: nút "Sau" bị giữ và có đếm ngược.
    const next = page.getByRole("button", { name: /Sau/ });
    await expect(next).toBeDisabled();
    await expect(
      page.getByText(/Cần xem slide này thêm \d+ giây/),
    ).toBeVisible();

    await page.keyboard.press("ArrowRight");
    await expect(page.getByText(/1\s*\/\s*2/)).toBeVisible();
    const chat = await sendChatQuestion(page, "Xem slide thứ hai");
    await chat.getByRole("button", { name: /Xem nguồn trích dẫn/ }).first().click();
    await expect(page.getByText(/1\s*\/\s*2/)).toBeVisible();
    await page.keyboard.press("Escape");

    const setHidden = (hidden: boolean) => page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await setHidden(true);
    await page.clock.fastForward(20_000);
    await setHidden(false);
    await expect(next).toBeDisabled();

    await page.clock.fastForward(16_000);
    await expect(next).toBeEnabled();
    await next.click();
    await expect(page.getByText(/2\s*\/\s*2/)).toBeVisible();

    // Slide 2 (cuối bài): "Bài tiếp theo" cũng bị giữ, "Trước" vẫn tự do vì
    // hướng chặn là "forward".
    await expect(
      page.getByRole("button", { name: /Bài tiếp theo/ }),
    ).toBeDisabled();
    await expect(page.getByRole("button", { name: /Trước/ })).toBeEnabled();
    await page.getByRole("button", { name: "Bài tập E2E", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Bài tập E2E" })).toBeVisible();
  } finally {
    expect((await setDwell({ slideMinDwellEnabled: false })).ok()).toBeTruthy();
    await teacher.close();
    await student.close();
  }
});
