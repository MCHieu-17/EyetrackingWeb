"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert } from "@/components/ui/alert";
import { CourseCalibrationToggle } from "@/components/teacher/calibration-toggle";
import { CourseCameraPreviewToggle } from "@/components/teacher/camera-preview-toggle";
import { CourseChatbotToggle } from "@/components/teacher/chatbot-toggle";
import { CourseGazeDotToggle } from "@/components/teacher/gaze-dot-toggle";
import {
  CourseSlideDwellToggle,
  type SlideDwellPatch,
} from "@/components/teacher/slide-dwell-toggle";
import { useTeacherCourses } from "@/hooks/use-teacher";
import {
  setCourseCameraPreview,
  setCourseChatbot,
  setCourseGazeDot,
  setCourseRequireCalibration,
  setCourseSlideDwell,
} from "@/lib/api/teacher";
import type { SlideDwellScope } from "@/lib/types/domain";
import { updateCourseSetting } from "./course-settings-cache";

/**
 * Khối "Thiết lập khóa học" nằm trong tab Thông tin.
 *
 * Năm thiết lập áp cho toàn khóa: bắt buộc hiệu chỉnh điểm nhìn, hiển thị
 * khung camera, hiển thị chấm điểm nhìn, cho dùng trợ lý học tập và bắt buộc ở
 * lại mỗi slide đủ N giây trước khi chuyển.
 */
export function CourseSettingsSection({
  courseId,
  canManage,
}: {
  courseId: string;
  canManage: boolean;
}) {
  const queryClient = useQueryClient();
  const { data: courses = [] } = useTeacherCourses();
  const course = useMemo(() => courses.find((c) => c.id === courseId), [courses, courseId]);

  const [hydratedId, setHydratedId] = useState<string | null>(null);
  const [showGazeDot, setShowGazeDot] = useState(false);
  const [showCameraPreview, setShowCameraPreview] = useState(false);
  const [requireCalibration, setRequireCalibration] = useState(true);
  const [showChatbot, setShowChatbot] = useState(true);
  const [slideMinDwellEnabled, setSlideMinDwellEnabled] = useState(false);
  const [slideMinDwellSeconds, setSlideMinDwellSeconds] = useState(15);
  const [slideMinDwellScope, setSlideMinDwellScope] =
    useState<SlideDwellScope>("forward");
  const [busy, setBusy] = useState(false);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [calibrationBusy, setCalibrationBusy] = useState(false);
  const [chatbotBusy, setChatbotBusy] = useState(false);
  const [dwellBusy, setDwellBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  if (course && hydratedId !== course.id) {
    setHydratedId(course.id);
    setShowGazeDot(Boolean(course.showGazeDot));
    setShowCameraPreview(Boolean(course.showCameraPreview));
    setRequireCalibration(course.requireCalibration !== false);
    setShowChatbot(course.showChatbot !== false);
    setSlideMinDwellEnabled(Boolean(course.slideMinDwellEnabled));
    setSlideMinDwellSeconds(course.slideMinDwellSeconds ?? 15);
    setSlideMinDwellScope(course.slideMinDwellScope ?? "forward");
  }

  const toggle = async (value: boolean) => {
    setShowGazeDot(value);
    setBusy(true);
    setMessage(null);
    const error = await updateCourseSetting({
      queryClient,
      courseId,
      field: "showGazeDot",
      value,
      request: () => setCourseGazeDot(courseId, value),
    });
    if (error) setShowGazeDot(!value);
    setMessage(
      error
        ? { tone: "err", text: `Không đổi được thiết lập: ${error}` }
        : {
            tone: "ok",
            text: value
              ? "Đã bật chấm điểm nhìn cho sinh viên."
              : "Đã tắt chấm điểm nhìn.",
          },
    );
    setBusy(false);
  };

  const toggleCamera = async (value: boolean) => {
    setShowCameraPreview(value);
    setCameraBusy(true);
    setMessage(null);
    const error = await updateCourseSetting({
      queryClient,
      courseId,
      field: "showCameraPreview",
      value,
      request: () => setCourseCameraPreview(courseId, value),
    });
    if (error) setShowCameraPreview(!value);
    setMessage(
      error
        ? { tone: "err", text: `Không đổi được thiết lập: ${error}` }
        : {
            tone: "ok",
            text: value
              ? "Đã bật khung camera cho sinh viên."
              : "Đã tắt khung camera.",
          },
    );
    setCameraBusy(false);
  };

  const toggleCalibration = async (value: boolean) => {
    setRequireCalibration(value);
    setCalibrationBusy(true);
    setMessage(null);
    const error = await updateCourseSetting({
      queryClient,
      courseId,
      field: "requireCalibration",
      value,
      request: () => setCourseRequireCalibration(courseId, value),
    });
    if (error) setRequireCalibration(!value);
    setMessage(
      error
        ? { tone: "err", text: `Không đổi được thiết lập: ${error}` }
        : {
            tone: "ok",
            text: value
              ? "Đã bật bắt buộc hiệu chỉnh."
              : "Đã tắt bắt buộc hiệu chỉnh.",
          },
    );
    setCalibrationBusy(false);
  };

  const toggleChatbot = async (value: boolean) => {
    setShowChatbot(value);
    setChatbotBusy(true);
    setMessage(null);
    const error = await updateCourseSetting({
      queryClient,
      courseId,
      field: "showChatbot",
      value,
      request: () => setCourseChatbot(courseId, value),
    });
    if (error) setShowChatbot(!value);
    setMessage(
      error
        ? { tone: "err", text: `Không đổi được thiết lập: ${error}` }
        : {
            tone: "ok",
            text: value
              ? "Đã bật trợ lý học tập cho khóa học."
              : "Đã tắt trợ lý học tập, sinh viên không thấy nút Trợ lý.",
          },
    );
    setChatbotBusy(false);
  };

  // Ô giây và hướng lưu riêng từng lần chỉnh; patch nào gửi patch đó để
  // backend không ghi đè giá trị người khác vừa đổi.
  const changeSlideDwell = async (patch: SlideDwellPatch) => {
    const previous = {
      enabled: slideMinDwellEnabled,
      seconds: slideMinDwellSeconds,
      scope: slideMinDwellScope,
    };
    const next = {
      enabled: patch.enabled ?? previous.enabled,
      seconds: patch.seconds ?? previous.seconds,
      scope: patch.scope ?? previous.scope,
    };
    setSlideMinDwellEnabled(next.enabled);
    setSlideMinDwellSeconds(next.seconds);
    setSlideMinDwellScope(next.scope);
    setDwellBusy(true);
    setMessage(null);

    const error = await updateCourseSetting({
      queryClient,
      courseId,
      field:
        patch.enabled !== undefined
          ? "slideMinDwellEnabled"
          : patch.seconds !== undefined
            ? "slideMinDwellSeconds"
            : "slideMinDwellScope",
      value: patch.enabled ?? patch.seconds ?? next.scope,
      request: () =>
        setCourseSlideDwell(courseId, {
          ...(patch.enabled !== undefined
            ? { slideMinDwellEnabled: patch.enabled }
            : {}),
          ...(patch.seconds !== undefined
            ? { slideMinDwellSeconds: patch.seconds }
            : {}),
          ...(patch.scope !== undefined
            ? { slideMinDwellScope: patch.scope }
            : {}),
        }),
    });
    if (error) {
      setSlideMinDwellEnabled(previous.enabled);
      setSlideMinDwellSeconds(previous.seconds);
      setSlideMinDwellScope(previous.scope);
      setMessage({ tone: "err", text: `Không đổi được thiết lập: ${error}` });
    } else if (patch.enabled !== undefined) {
      setMessage({
        tone: "ok",
        text: patch.enabled
          ? `Đã bật: mỗi slide giữ tối thiểu ${next.seconds} giây.`
          : "Đã tắt giới hạn thời gian mỗi slide.",
      });
    } else {
      setMessage({
        tone: "ok",
        text: "Đã lưu thiết lập thời gian mỗi slide.",
      });
    }
    setDwellBusy(false);
  };

  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
      <h3 className="text-base font-semibold text-foreground">Thiết lập khóa học</h3>

      <CourseCalibrationToggle
        checked={requireCalibration}
        disabled={!canManage}
        busy={calibrationBusy}
        onChange={(value) => void toggleCalibration(value)}
      />

      <CourseCameraPreviewToggle
        checked={showCameraPreview}
        disabled={!canManage}
        busy={cameraBusy}
        onChange={(value) => void toggleCamera(value)}
      />

      <CourseGazeDotToggle
        checked={showGazeDot}
        disabled={!canManage}
        busy={busy}
        onChange={(value) => void toggle(value)}
      />

      <CourseChatbotToggle
        checked={showChatbot}
        disabled={!canManage}
        busy={chatbotBusy}
        onChange={(value) => void toggleChatbot(value)}
      />

      <CourseSlideDwellToggle
        enabled={slideMinDwellEnabled}
        seconds={slideMinDwellSeconds}
        scope={slideMinDwellScope}
        disabled={!canManage}
        busy={dwellBusy}
        onChange={(patch) => void changeSlideDwell(patch)}
      />

      {!canManage && (
        <p className="text-xs text-muted-foreground">
          Chỉ chủ khóa học hoặc quản trị viên mới đổi được thiết lập.
        </p>
      )}

      {message && (
        <Alert variant={message.tone === "ok" ? "success" : "destructive"} title={message.text} />
      )}
    </section>
  );
}
