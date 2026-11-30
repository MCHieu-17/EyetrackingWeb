"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useChatAccess } from "@/hooks/use-chat";

export function useReaderChat({
  courseId,
  activeLessonId,
  assistantMode,
  assistantAssignmentId,
  courseChatbotEnabled,
}: {
  courseId: string;
  activeLessonId: string;
  assistantMode: "reader" | "quiz" | "review";
  assistantAssignmentId: string | null;
  /** Cờ cấp khóa `showChatbot`: false thì ẩn hẳn trợ lý khỏi khóa. */
  courseChatbotEnabled: boolean;
}) {
  // Chat dock bên phải. Chỉ dùng ở desktop (>= xl); mobile không thiết kế.
  const [chatOpen, setChatOpen] = useState(false);
  const chatAccess = useChatAccess(courseId, chatOpen || assistantMode === "quiz");
  const chatAllowed = chatAccess.data?.allowed === true && !chatAccess.isError;
  // Giáo viên tắt trợ lý cho cả khóa: ẩn nút/panel, khác với "khóa tạm" khi
  // đang làm bài tập không cho phép chatbot.
  const chatHidden =
    !courseChatbotEnabled || chatAccess.data?.code === "course_disabled";
  const refreshChatAccess = chatAccess.refetch;

  useEffect(() => {
    void refreshChatAccess();
  }, [activeLessonId, assistantAssignmentId, assistantMode, refreshChatAccess]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!chatAllowed || chatHidden) setChatOpen(false);
  }, [chatAllowed, chatHidden]);

  const assistantButtonRef = useRef<HTMLButtonElement>(null);
  const wasChatOpen = useRef(false);

  // Đóng chat thì trả focus về nút "Trợ lý" ở header.
  useEffect(() => {
    if (wasChatOpen.current && !chatOpen) {
      assistantButtonRef.current?.focus();
    }
    wasChatOpen.current = chatOpen;
  }, [chatOpen]);

  const toggleChat = async () => {
    if (chatHidden) return;
    if (chatOpen) {
      setChatOpen(false);
      return;
    }
    // Mở ngay khi cache đã cho phép: layout chat phải đổi trong cùng nhịp
    // commit để snapshot AOI không bị trễ. Refetch chỉ để cập nhật nền.
    if (chatAccess.data?.allowed === true && !chatAccess.isError) {
      setChatOpen(true);
      void chatAccess.refetch();
      return;
    }
    const result = await chatAccess.refetch();
    if (result.data?.allowed && !result.isError) setChatOpen(true);
  };

  const closeChat = useCallback(() => setChatOpen(false), []);

  return {
    chatOpen,
    chatAllowed,
    chatHidden,
    chatAccess,
    assistantButtonRef,
    toggleChat,
    closeChat,
  };
}
