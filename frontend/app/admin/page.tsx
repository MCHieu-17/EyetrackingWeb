import { Suspense } from "react";
import { AdminManagement } from "@/components/admin/admin-management";
import { AppShell } from "@/components/layout/app-shell";

export default function AdminPage() {
  return (
    <AppShell
      role="admin"
      title="Quản lý giáo viên"
      description="Nâng cấp sinh viên thành giáo viên và phân công giáo viên phụ trách khóa học."
    >
      <Suspense fallback={null}>
        <AdminManagement />
      </Suspense>
    </AppShell>
  );
}
