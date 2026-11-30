-- 010_course_chatbot.sql
-- Cờ cấp KHÓA HỌC: cho phép dùng trợ lý học tập (chatbot RAG) trong khóa.
--
-- Mặc định true để không đổi hành vi các khóa hiện có. Tắt cờ thì reader của
-- học viên ẩn nút "Trợ lý" và backend chặn mọi route chat của khóa. Cờ
-- `lesson.quiz_config.allowChatbot` vẫn giữ nguyên hiệu lực, độc lập với cờ
-- khóa học (khóa tạm chatbot trong lúc làm bài tập không cho phép).
--
-- Không thêm bảng/cột dẫn xuất nào khác; 24 bảng lõi và schema_generation
-- '13' giữ nguyên.

ALTER TABLE courses
    ADD COLUMN IF NOT EXISTS show_chatbot BOOLEAN NOT NULL DEFAULT true;
