-- 011_course_slide_dwell.sql
-- Cờ cấp KHÓA HỌC: bắt buộc sinh viên ở lại mỗi slide ít nhất N giây trước khi
-- được chuyển slide theo hướng giáo viên chọn.
--
-- Ba cột đi cùng nhau: công tắc bật/tắt, số giây (1..600) và hướng chặn
-- ('forward' | 'backward' | 'both'). Tách công tắc khỏi số giây để tắt rồi bật
-- lại không mất giá trị giáo viên đã cấu hình. Mặc định tắt nên không đổi hành
-- vi của các khóa hiện có.
--
-- Ràng buộc này chỉ là nhịp học phía reader (best-effort, giống display guard):
-- không ghi thêm bảng/cột dẫn xuất, không đụng gaze/metrics. 24 bảng lõi và
-- schema_generation '13' giữ nguyên.

ALTER TABLE courses
    ADD COLUMN IF NOT EXISTS slide_min_dwell_enabled BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS slide_min_dwell_seconds INTEGER NOT NULL DEFAULT 15
        CONSTRAINT courses_slide_min_dwell_seconds_check
        CHECK (slide_min_dwell_seconds BETWEEN 1 AND 600),
    ADD COLUMN IF NOT EXISTS slide_min_dwell_scope VARCHAR(16) NOT NULL DEFAULT 'forward'
        CONSTRAINT courses_slide_min_dwell_scope_check
        CHECK (slide_min_dwell_scope IN ('forward', 'backward', 'both'));
