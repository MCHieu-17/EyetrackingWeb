import { expect, test } from "@playwright/test";
import { authenticate, fixtures } from "./support/fixtures";
import { sendChatQuestion, stubChatStream } from "./support/chat-stream";

const enabled = process.env.E2E_CHAT === "1";

test.describe("trợ lý học tập", () => {
  test.skip(!enabled, "Đặt E2E_CHAT=1 và chạy stack chatbot/LLM thật");

  test("student mở chat, nhận token và citation", async ({ page, request }) => {
    const data = fixtures();
    await authenticate(page, request, "student");
    await page.goto("/student");
    await expect(page).toHaveURL(/\/student/);
    await page.getByText(data.title, { exact: true }).first().click();

    await page
      .getByRole("button", { name: "Mở trợ lý học tập" })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Trợ lý học tập" }),
    ).toBeVisible();

    const input = page.getByLabel("Câu hỏi cho trợ lý");
    await input.fill("alpha là gì?");
    await page.getByRole("button", { name: "Gửi câu hỏi" }).click();

    await expect(
      page.getByRole("button", { name: /Xem nguồn trích dẫn/ }).first(),
    ).toBeVisible({ timeout: 60_000 });
  });
});

test("reader hiển thị nội dung, nguồn và lỗi từ luồng SSE", async ({ page, request }) => {
  const data = fixtures();
  await authenticate(page, request, "student");
  await stubChatStream(page, data);
  await page.goto(`/student/courses/${data.course_id}`);
  const dialog = await sendChatQuestion(page, "Xem ví dụ ở đâu?");
  await expect(dialog.getByText(/Slide thứ hai có ví dụ/)).toBeVisible();
  await dialog.getByRole("button", { name: /Xem nguồn trích dẫn/ }).first().click();
  await expect(page.getByText(/2\s*\/\s*2/)).toBeVisible();
  await sendChatQuestion(page, "Hỏi tiếp");
  await expect(dialog.getByText("Không thể hoàn tất câu trả lời thử nghiệm.")).toBeVisible();
});
