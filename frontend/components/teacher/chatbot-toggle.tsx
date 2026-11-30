"use client";

import { CourseToggle } from "@/components/teacher/course-toggle";

/**
 * Công tắc "Cho phép dùng trợ lý học tập" — thiết lập cấp KHÓA HỌC.
 * Tắt là ẩn trợ lý ở mọi bài giảng của khóa; cờ `allowChatbot` theo bài tập
 * vẫn giữ hiệu lực riêng để khóa tạm trong lúc làm bài.
 */
export function CourseChatbotToggle({
  checked,
  disabled,
  busy,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <CourseToggle
      icon="ri-robot-2-line"
      title="Cho phép dùng trợ lý học tập"
      description="Sinh viên thấy nút Trợ lý trong mọi bài giảng của khóa. Tắt để ẩn trợ lý khỏi cả khóa học."
      checked={checked}
      disabled={disabled}
      busy={busy}
      onChange={onChange}
      ariaLabel="Cho phép dùng trợ lý học tập cho cả khóa học"
    />
  );
}
