"""Báo cáo và chốt ca học cũ của một khóa theo khoảng ngày địa phương."""

import argparse
import asyncio
import json
from datetime import date, datetime, time
from zoneinfo import ZoneInfo

from sqlalchemy import select, text

from app.db.session import SessionLocal
from app.models.course import Course, Enrollment
from app.models.gaze import CourseVisit
from app.services.visit_lifecycle import (
    VISIT_IDLE,
    activity_report,
    close_visit,
    utc_now,
    visit_sessions,
)

LOCAL_TZ = ZoneInfo("Asia/Ho_Chi_Minh")


def proposed_ends(visit, sessions, views):
    last_by_session = {session.id: session.started_at for session in sessions}
    for view in views:
        sid = view["session_id"]
        last_by_session[sid] = max(
            last_by_session[sid],
            view["last_activity"],
            view["ended_at"] or view["last_activity"],
        )
    session_ends = {
        session.id: session.ended_at or last_by_session[session.id]
        for session in sessions
        if session.status == "in_progress"
    }
    for session in sessions:
        if session.ended_at is not None:
            last_by_session[session.id] = max(last_by_session[session.id], session.ended_at)
    ended_at = visit.ended_at or max(
        visit.started_at, visit.last_seen_at, *last_by_session.values()
    )
    return ended_at, session_ends


async def run(args):
    now = utc_now()
    course_window = (datetime.combine(day, time.min, LOCAL_TZ) for day in (args.start, args.stop))
    start, stop = course_window
    async with SessionLocal() as db:
        if not args.apply:
            await db.execute(text("SET TRANSACTION READ ONLY"))
        course_ids = list(await db.scalars(select(Course.id).where(Course.title == args.course)))
        if len(course_ids) != 1:
            raise SystemExit("Tên khóa phải khớp đúng một khóa học")
        stmt = (
            select(CourseVisit)
            .join(Enrollment, Enrollment.id == CourseVisit.enrollment_id)
            .where(
                Enrollment.course_id == course_ids[0],
                CourseVisit.started_at >= start,
                CourseVisit.started_at < stop,
                CourseVisit.last_seen_at <= now - VISIT_IDLE,
                CourseVisit.status == "active",
            )
            .order_by(CourseVisit.id)
        )
        if args.apply:
            stmt = stmt.with_for_update(of=CourseVisit)
        visits = list(await db.scalars(stmt))
        applied = 0
        for visit in visits:
            sessions = await visit_sessions(db, visit.id, lock=args.apply)
            views = await activity_report(db, [s.id for s in sessions], now)
            ended_at, session_ends = proposed_ends(visit, sessions, views)
            flags = []
            if ended_at.astimezone(LOCAL_TZ).date() != visit.started_at.astimezone(LOCAL_TZ).date():
                flags.append("cross_day")
            if ended_at > now or any(view["future_samples"] for view in views):
                flags.append("future_activity")
            if any(
                view["ended_at"] and view["ended_at"] - view["last_activity"] > VISIT_IDLE
                for view in views
            ):
                flags.append("existing_dwell_gap")
            apply = args.apply and (not flags or visit.id in args.reviewed_visit)
            print(
                json.dumps(
                    {
                        "visitId": visit.id,
                        "status": visit.status,
                        "startedAt": visit.started_at,
                        "lastSeenAt": visit.last_seen_at,
                        "proposedEnd": ended_at,
                        "sessionEnds": session_ends,
                        "openViewEnds": {
                            v["id"]: v["last_activity"] for v in views if v["ended_at"] is None
                        },
                        "samples": sum(view["samples"] for view in views),
                        "okSamples": sum(view["ok_samples"] for view in views),
                        "flags": flags,
                        "selectedForUpdate": apply,
                    },
                    default=lambda value: value.astimezone(LOCAL_TZ).isoformat(),
                )
            )
            if apply:
                await close_visit(
                    db, visit, now=now, status="expired", sessions=sessions, activity=views
                )
                applied += 1
        if args.apply:
            await db.commit()
        print(json.dumps({"candidates": len(visits), "applied": applied}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--course", required=True, help="Tên khóa chính xác")
    parser.add_argument("--from", dest="start", required=True, type=date.fromisoformat)
    parser.add_argument("--before", dest="stop", required=True, type=date.fromisoformat)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--reviewed-visit", action="append", default=[], metavar="UUID")
    args = parser.parse_args()
    if args.start >= args.stop:
        parser.error("--from phải trước --before")
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
