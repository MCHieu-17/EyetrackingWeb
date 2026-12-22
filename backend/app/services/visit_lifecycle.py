"""Đóng ca và phiên dựa trên hoạt động đã ghi."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select, true, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.gaze import ContentView, CourseVisit, GazeSample, LearningSession, ViewLayout
from app.services.embedding_jobs import enqueue_analysis_lesson
from app.services.gaze_views import close_open_views

VISIT_IDLE = timedelta(minutes=30)
ACTIVITY_WRITE_INTERVAL = timedelta(seconds=30)


def visit_is_active(visit: CourseVisit, now: datetime) -> bool:
    return visit.status == "active" and visit.last_seen_at > now - VISIT_IDLE


async def lock_visit(db: AsyncSession, visit_id: str | None) -> CourseVisit | None:
    if visit_id is None:
        return None
    return await db.get(CourseVisit, visit_id, with_for_update=True, populate_existing=True)


async def lock_session(db: AsyncSession, session: LearningSession) -> CourseVisit | None:
    visit = await lock_visit(db, session.course_visit_id)
    await db.refresh(session, with_for_update=True)
    return visit


async def activity_report(db: AsyncSession, session_ids: list[str], now: datetime) -> list[dict]:
    """Đọc counts và mốc hoạt động theo lượt. Mốc client ở tương lai bị bỏ qua."""
    views = ContentView.__table__
    samples = GazeSample.__table__
    layouts = ViewLayout.__table__
    gaze = (
        select(
            func.count().label("samples"),
            func.count().filter(samples.c.status == "ok").label("ok_samples"),
            func.max(samples.c.event_time).filter(samples.c.event_time <= now).label("last_gaze"),
            func.count().filter(samples.c.event_time > now).label("future_samples"),
        )
        .where(samples.c.content_view_id == views.c.id)
        .correlate(views)
        .lateral()
    )
    last_layout = (
        select(func.max(layouts.c.captured_at))
        .where(layouts.c.content_view_id == views.c.id, layouts.c.captured_at <= now)
        .correlate(views)
        .scalar_subquery()
    )
    rows = await db.execute(
        select(
            views.c.id,
            views.c.session_id,
            views.c.started_at,
            views.c.ended_at,
            gaze.c.samples,
            gaze.c.ok_samples,
            gaze.c.future_samples,
            func.greatest(views.c.started_at, gaze.c.last_gaze, last_layout).label("last_activity"),
        )
        .join(gaze, onclause=true())
        .where(views.c.session_id.in_(session_ids))
        .order_by(views.c.started_at, views.c.id)
    )
    return [dict(row) for row in rows.mappings()]


async def close_sessions(
    db: AsyncSession,
    sessions: list[LearningSession],
    *,
    status: str,
    now: datetime,
    activity: list[dict] | None = None,
) -> datetime | None:
    """Chỉ điền ended_at còn trống và xếp lại các bài cần phân tích."""
    if not sessions:
        return None
    session_ids = [session.id for session in sessions]
    latest: dict[str, datetime] = {}
    changed = set()
    if status == "expired":
        if activity is None:
            activity = await activity_report(db, session_ids, now)
        for view in activity:
            closed_at = view["ended_at"] or view["last_activity"]
            sid = view["session_id"]
            latest[sid] = max(latest.get(sid, closed_at), closed_at, view["last_activity"])
            if view["ended_at"] is None:
                await db.execute(
                    update(ContentView)
                    .where(ContentView.id == view["id"])
                    .values(ended_at=closed_at, analysis_status="pending")
                )
                changed.add(sid)
    else:
        await close_open_views(db, session_ids, now)
        changed.update(session_ids)

    lesson_ids = set()
    for session in sessions:
        if session.status == "in_progress":
            session.status = status
            session.ended_at = session.ended_at or max(
                session.started_at,
                now if status != "expired" else latest.get(session.id, session.started_at),
            )
            changed.add(session.id)
        if session.id in changed:
            lesson_ids.add(session.lesson_id)
        marker = max(session.started_at, session.ended_at or session.started_at)
        latest[session.id] = max(marker, latest.get(session.id, marker))
    await db.flush()
    for lesson_id in sorted(lesson_ids):
        await enqueue_analysis_lesson(db, lesson_id)
    return max(latest.values())


async def visit_sessions(
    db: AsyncSession, visit_id: str, *, lock: bool = True
) -> list[LearningSession]:
    stmt = (
        select(LearningSession)
        .where(LearningSession.course_visit_id == visit_id)
        .order_by(LearningSession.id)
    )
    return list(await db.scalars(stmt.with_for_update() if lock else stmt))


async def close_visit(
    db: AsyncSession,
    visit: CourseVisit,
    *,
    now: datetime,
    status: str,
    sessions: list[LearningSession] | None = None,
    activity: list[dict] | None = None,
) -> None:
    if sessions is None:
        sessions = await visit_sessions(db, visit.id)
    last_session = await close_sessions(
        db,
        sessions,
        status="expired" if status == "expired" else "completed",
        now=now,
        activity=activity,
    )
    visit.status = status
    if status == "ended":
        visit.last_seen_at = now
        visit.ended_at = now
    elif visit.ended_at is None:
        visit.ended_at = max(visit.started_at, visit.last_seen_at, last_session or visit.started_at)
    visit.updated_at = now


def utc_now() -> datetime:
    return datetime.now(timezone.utc)
