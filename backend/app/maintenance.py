"""Dọn dẹp dữ liệu hết hạn."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.session import SessionLocal
from app.models.auth import AuthSession
from app.models.email_otp import EmailOtp
from app.models.gaze import CourseVisit, GazeSample, LearningSession
from app.services.visit_lifecycle import VISIT_IDLE, close_sessions, close_visit, lock_visit

# Xoá retention theo batch để transaction ngắn, không giữ lock/WAL trên toàn
# bảng gaze_samples.
GAZE_DELETE_BATCH_SIZE = 10_000


def _utc_now(now: datetime | None) -> datetime:
    if now is None:
        return datetime.now(timezone.utc)
    if now.tzinfo is None:
        return now.replace(tzinfo=timezone.utc)
    return now.astimezone(timezone.utc)


async def delete_expired_auth_sessions(
    db: AsyncSession, *, now: datetime | None = None
) -> int:
    cutoff = _utc_now(now)
    result = await db.execute(
        delete(AuthSession).where(AuthSession.expires_at < cutoff)
    )
    return result.rowcount or 0


async def expire_stale_learning_sessions(
    db: AsyncSession, *, now: datetime | None = None
) -> int:
    cutoff = _utc_now(now)
    condition = (
        LearningSession.status == "in_progress",
        LearningSession.expires_at <= cutoff,
    )
    # Một phiên có ca: lấy khóa ca trước khóa phiên, cùng thứ tự với ingest.
    candidates = (await db.execute(
        select(LearningSession.id, LearningSession.course_visit_id)
        .where(*condition)
        .order_by(LearningSession.course_visit_id, LearningSession.id)
    )).all()
    expired = 0
    for session_id, visit_id in candidates:
        if visit_id:
            await lock_visit(db, visit_id)
        session = await db.scalar(
            select(LearningSession).where(LearningSession.id == session_id, *condition)
            .with_for_update().execution_options(populate_existing=True)
        )
        if session is None:
            continue
        await close_sessions(db, [session], status="expired", now=cutoff)
        expired += 1
    return expired


async def expire_stale_course_visits(
    db: AsyncSession, *, now: datetime | None = None
) -> int:
    now = _utc_now(now)
    candidates = await db.scalars(
        select(CourseVisit)
        .where(CourseVisit.status == "active", CourseVisit.last_seen_at <= now - VISIT_IDLE)
        .order_by(CourseVisit.id)
        .with_for_update(skip_locked=True)
    )
    visits = list(candidates)
    for visit in visits:
        await close_visit(db, visit, now=now, status="expired")
    return len(visits)


async def expire_idle_activity(db: AsyncSession, *, now: datetime) -> tuple[int, int]:
    if not await db.scalar(text("SELECT pg_try_advisory_xact_lock(139021, 541)")):
        return 0, 0
    sessions = await expire_stale_learning_sessions(db, now=now)
    # Giải phóng khóa trước khi quét ca học.
    await db.commit()
    if not await db.scalar(text("SELECT pg_try_advisory_xact_lock(139021, 542)")):
        return sessions, 0
    return sessions, await expire_stale_course_visits(db, now=now)


async def run_activity_expiration() -> tuple[int, int]:
    async with SessionLocal() as db:
        counts = await expire_idle_activity(db, now=_utc_now(None))
        await db.commit()
    return counts


async def delete_old_gaze_samples(
    db: AsyncSession,
    *,
    keep_days: int | None = None,
    batch_size: int = GAZE_DELETE_BATCH_SIZE,
) -> int:
    days = settings.gaze_retention_days if keep_days is None else keep_days
    if days <= 0:
        return 0
    batch_size = max(1, batch_size)
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    total = 0
    while True:
        result = await db.execute(
            delete(GazeSample)
            .where(
                GazeSample.id.in_(
                    select(GazeSample.id)
                    .where(GazeSample.event_time < cutoff)
                    .limit(batch_size)
                )
            )
            .execution_options(synchronize_session=False)
        )
        deleted = result.rowcount or 0
        await db.commit()
        total += deleted
        if deleted < batch_size:
            break
    return total


async def delete_expired_email_otps(
    db: AsyncSession, *, now: datetime | None = None
) -> int:
    """Xoá challenge OTP đã hết hạn quá 1 ngày (giữ ngắn để điều tra)."""
    cutoff = _utc_now(now) - timedelta(days=1)
    result = await db.execute(
        delete(EmailOtp).where(EmailOtp.expires_at < cutoff)
    )
    return result.rowcount or 0


async def run_maintenance() -> dict[str, int]:
    now = datetime.now(timezone.utc)
    async with SessionLocal() as db:
        deleted = await delete_expired_auth_sessions(db, now=now)
        otps_deleted = await delete_expired_email_otps(db, now=now)
        expired, visits_expired = await expire_idle_activity(db, now=now)
        # Chốt các tác vụ nhẹ trước; retention gaze commit từng batch riêng.
        await db.commit()
        gaze_deleted = await delete_old_gaze_samples(db)
        await db.commit()
    return {
        "auth_sessions_deleted": deleted,
        "email_otps_deleted": otps_deleted,
        "learning_sessions_expired": expired,
        "course_visits_expired": visits_expired,
        "gaze_samples_deleted": gaze_deleted,
    }


def main() -> None:
    counts = asyncio.run(run_maintenance())
    print(
        "[maintenance] deleted "
        f"{counts['auth_sessions_deleted']} expired auth session(s)"
    )
    print(
        "[maintenance] deleted "
        f"{counts['email_otps_deleted']} expired email OTP(s)"
    )
    print(
        "[maintenance] expired "
        f"{counts['learning_sessions_expired']} stale learning session(s)"
    )
    print(
        "[maintenance] expired "
        f"{counts['course_visits_expired']} stale course visit(s)"
    )
    print(
        "[maintenance] deleted "
        f"{counts['gaze_samples_deleted']} old gaze sample(s)"
    )


if __name__ == "__main__":
    main()
