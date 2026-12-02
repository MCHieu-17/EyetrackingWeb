import fs from "node:fs";
import path from "node:path";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

const PASSWORD = process.env.E2E_PASSWORD || "Password123!";

export interface Fixtures {
  course_id: string;
  draft_id: string;
  module_id: string;
  lesson_id: string;
  quiz_id: string;
  quiz_multi_id: string;
  enrollment_id: string;
  visit_id: string;
  slide_ids: string[];
  view_ids: string[];
  title: string;
}

export function fixtures(): Fixtures {
  const file = path.join(__dirname, "..", ".fixtures.json");
  if (!fs.existsSync(file)) {
    throw new Error(
      "Thiếu frontend/e2e/.fixtures.json — chạy ./scripts/seed_e2e.py trước",
    );
  }
  return JSON.parse(fs.readFileSync(file, "utf8")) as Fixtures;
}

export async function login(page: Page, email: string): Promise<void> {
  await page.goto("/account/login");
  await page.fill("#login-email", email);
  await page.fill("#login-password", PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
}

// Cache access token của API login trong tiến trình worker: rate limit
// `/api/auth/login` là 10 lần/phút/IP nên nhiều spec dọn dữ liệu liên tiếp sẽ
// chạm 429 nếu mỗi lần gọi lại đăng nhập. `workers: 1` nên cache dùng chung.
const tokenCache = new Map<string, { token: string; at: number }>();
const TOKEN_TTL_MS = 5 * 60_000;

async function bearer(
  request: APIRequestContext,
  email: string,
): Promise<string> {
  const cached = tokenCache.get(email);
  if (cached && Date.now() - cached.at < TOKEN_TTL_MS) return cached.token;
  const response = await request.post("/api/auth/login", {
    data: { email, password: PASSWORD },
  });
  expect(response.ok(), `login API ${email}`).toBeTruthy();
  const body = await response.json();
  const token = body.accessToken as string;
  tokenCache.set(email, { token, at: Date.now() });
  return token;
}

/** Access token cho API backend, dùng để dọn dữ liệu trước/sau test. */
export function apiToken(
  request: APIRequestContext,
  email: string,
): Promise<string> {
  return bearer(request, email);
}

export async function deleteCourse(
  request: APIRequestContext,
  courseId: string,
  email = "teacher@school.edu.vn",
): Promise<void> {
  const token = await bearer(request, email);
  const response = await request.delete(`/api/teacher/courses/${courseId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `cleanup course ${courseId}: ${response.status()}`).toBeTruthy();
}

export type Role = "student" | "teacher" | "admin";

const ROLE_EMAIL: Record<Role, string> = {
  student: "student@school.edu.vn",
  teacher: "teacher@school.edu.vn",
  admin: "admin@school.edu.vn",
};

/**
 * Đăng nhập qua API một lần cho mỗi role và cache storageState vào file
 * gitignored. Tránh chạm rate limit login 10/phút khi spec đi qua nhiều trang.
 */
export async function storageStateFor(
  request: APIRequestContext,
  role: Role,
): Promise<string> {
  const file = path.join(__dirname, "..", `.auth-${role}.json`);
  if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 5 * 60_000) {
    return file;
  }
  const response = await request.post("/api/auth/login", {
    data: { email: ROLE_EMAIL[role], password: PASSWORD },
  });
  expect(response.ok(), `login ${role}`).toBeTruthy();
  await request.storageState({ path: file });
  return file;
}


/** Các ca nghiệp vụ dùng lại cookie theo vai trò. Ca auth kiểm tra form login riêng. */
export async function authenticate(page: Page, request: APIRequestContext, role: Role) {
  const file = await storageStateFor(request, role);
  const state: Awaited<ReturnType<APIRequestContext["storageState"]>> = JSON.parse(
    fs.readFileSync(file, "utf8"),
  );
  await page.context().addCookies(state.cookies);
}
