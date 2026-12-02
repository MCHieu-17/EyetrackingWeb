import { expect, type Page } from "@playwright/test";
import type { Fixtures } from "./fixtures";

export async function stubChatStream(page: Page, data: Fixtures) {
  let requests = 0;
  await page.route(`**/api/courses/${data.course_id}/chat/sessions`, (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route(`**/api/courses/${data.course_id}/chat/stream`, async (route) => {
    requests += 1;
    const events = requests === 1 ? [
      ["token", { text: "Slide thứ hai có ví dụ [1]." }],
      ["citations", { citations: [{
        documentId: data.slide_ids[1],
        title: "Slide 2 E2E",
        location: "Trang 2",
        lessonId: data.lesson_id,
        slideId: data.slide_ids[1],
        pageNumber: 2,
      }] }],
      ["done", { verified: true }],
    ] : [
      ["error", { message: "Không thể hoàn tất câu trả lời thử nghiệm." }],
    ];

    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: events.map(([kind, payload]) => `event: ${kind}\ndata: ${JSON.stringify(payload)}\n\n`).join(""),
    });
  });
}

export async function sendChatQuestion(page: Page, question: string) {
  const dialog = page.getByRole("dialog", { name: "Trợ lý học tập" });
  if (!(await dialog.isVisible())) {
    await page.getByRole("button", { name: "Mở trợ lý học tập" }).click();
  }
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Câu hỏi cho trợ lý").fill(question);
  await dialog.getByRole("button", { name: "Gửi câu hỏi" }).click();
  return dialog;
}
