from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import (
    REAL,
    BigInteger,
    DateTime,
    Text,
    bindparam,
    func,
    select,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_roles
from app.core.rediscache import expire, increment
from app.db.session import get_db
from app.models.auth import User
from app.models.course import Enrollment, Slide
from app.models.gaze import ContentView, LearningSession, ViewLayout
from app.schemas.gaze import (
    GazeBatchAckOut,
    GazeBatchCreateIn,
    GazeBatchLayoutIn,
    LayoutCreateIn,
    LayoutOut,
    PresentationCreateIn,
    PresentationOut,
)
from app.services.gaze_views import close_open_views
from app.services.layout_guard import layouts_equal, transform_suspicious
from app.services.visit_lifecycle import (
    ACTIVITY_WRITE_INTERVAL,
    VISIT_IDLE,
    lock_session,
    visit_is_active,
)

router = APIRouter(tags=["gaze-ingest"])

CLOSE_GRACE = timedelta(minutes=2)
# enteredAt do client gửi có thể lệch đồng hồ; kẹp trong khoảng 5 phút trước
# hiện tại để không tạo lượt xem quá khứ xa.
ENTERED_AT_WINDOW = timedelta(minutes=5)
# Dung sai thứ tự khi so enteredAt với lượt xem gần nhất.
STALE_TOLERANCE = timedelta(milliseconds=250)

# Một statement cố định cho cả batch: tránh SQLAlchemy compile 9×N bind param
# cho mỗi request (N=40 → ~5 ms CPU) và vẫn giữ idempotent theo batch.
_GAZE_INSERT_SQL = text(
    """
    WITH inserted AS (
        INSERT INTO gaze_samples (
            content_view_id, layout_id, client_batch_id, sequence, event_time,
            viewport_x, viewport_y, status, quality_flags
        )
        SELECT
            CAST(:view_id AS uuid),
            CAST(:layout_id AS uuid),
            CAST(:batch_id AS uuid),
            v.sequence,
            v.event_time,
            v.viewport_x,
            v.viewport_y,
            v.status,
            v.quality_flags
        FROM unnest(
            CAST(:sequences AS BIGINT[]),
            CAST(:event_times AS timestamptz[]),
            CAST(:viewport_xs AS REAL[]),
            CAST(:viewport_ys AS REAL[]),
            CAST(:statuses AS TEXT[]),
            CAST(:flags AS JSONB[])
        ) AS v(
            sequence, event_time, viewport_x, viewport_y,
            status, quality_flags
        )
        ON CONFLICT (content_view_id, client_batch_id, sequence) DO NOTHING
        RETURNING 1
    ),
    marked AS (
        UPDATE content_views
        SET analysis_status = 'pending'
        WHERE id = CAST(:view_id AS uuid)
          AND analysis_status <> 'pending'
          AND EXISTS (SELECT 1 FROM inserted)
        RETURNING 1
    )
    SELECT count(*) FROM inserted
    """
).bindparams(
    bindparam("sequences", type_=ARRAY(BigInteger)),
    bindparam("event_times", type_=ARRAY(DateTime(timezone=True))),
    bindparam("viewport_xs", type_=ARRAY(REAL)),
    bindparam("viewport_ys", type_=ARRAY(REAL)),
    bindparam("statuses", type_=ARRAY(Text)),
    bindparam("flags", type_=ARRAY(JSONB)),
)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_time(value: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="eventTime không hợp lệ"
        ) from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _transform_dict(transform) -> dict:
    return transform.model_dump(by_alias=True) if transform is not None else {}


def _rects_payload(rects) -> list[dict]:
    return [rect.model_dump(by_alias=True) for rect in rects]


def _guard_transform(image: dict, elements: list[dict], *, has_slide: bool) -> None:
    """Từ chối vùng ảnh không khớp khung slide đã đo cùng lúc.

    Chốt chặn cho lỗi canvas chưa paint: client từng gửi 300×150 mặc định,
    làm replay vẽ slide bé tí và worker map gaze sai vĩnh viễn.
    """
    if not image:
        return
    if transform_suspicious(image, elements, has_slide=has_slide):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "image_transform_mismatch",
                "message": "Vùng ảnh PDF không khớp khung slide; hãy đo lại layout",
            },
        )


async def _upsert_batch_layouts(
    db: AsyncSession,
    view_id: UUID,
    layouts: list[GazeBatchLayoutIn],
    *,
    has_slide: bool,
) -> None:
    """Ghi layout do client cấp id cùng transaction với batch gaze.

    Idempotent theo `id` và bỏ qua khi `(content_view_id, layout_no)` đã tồn
    tại (request lặp sau lỗi mạng). Nếu layout_no bị chiếm bởi row khác thì
    bước kiểm tra `layout_id` ngay sau đó sẽ trả lỗi, tránh gắn sample vào
    hình học sai.
    """
    now = _now()
    values: list[dict] = []
    for item in layouts:
        image = _transform_dict(item.image_transform)
        elements = _rects_payload(item.rects)
        _guard_transform(image, elements, has_slide=has_slide)
        values.append(
            {
                "id": item.id,
                "content_view_id": view_id,
                "layout_no": item.layout_no,
                "slide_rect": image,
                "elements": elements,
                "captured_at": now,
            }
        )
    if not values:
        return
    inserted = set(await db.scalars(
        pg_insert(ViewLayout).values(values).on_conflict_do_nothing().returning(ViewLayout.id)
    ))
    values = [item for item in values if str(item["id"]) not in inserted]
    if not values:
        return
    saved = {
        row.id: row
        for row in (await db.scalars(
            select(ViewLayout).where(ViewLayout.id.in_([str(item["id"]) for item in values]))
        ))
    }
    for item in values:
        row = saved.get(str(item["id"]))
        if (
            row is None or row.content_view_id != str(view_id)
            or row.layout_no != item["layout_no"]
            or not layouts_equal(row.slide_rect, row.elements, item["slide_rect"], item["elements"])
        ):
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail={"code": "layout_conflict", "message": "Layout không khớp hình học đã ghi"},
            )



async def _session_for_user(
    db: AsyncSession, session_id: str, user: User
) -> LearningSession:
    row = (
        await db.execute(
            select(LearningSession, Enrollment.student_id)
            .join(Enrollment, Enrollment.id == LearningSession.enrollment_id)
            .where(LearningSession.id == session_id)
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Không tìm thấy phiên học")
    session, student_id = row
    if student_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Không có quyền")
    return session


def _ensure_open(session: LearningSession, visit, *, allow_grace: bool = False) -> None:
    now = _now()
    if session.status == "in_progress" and (
        (session.expires_at is None or session.expires_at > now)
        and (visit is None or visit_is_active(visit, now))
    ):
        return
    if (
        allow_grace and session.status in {"completed", "aborted"}
        and session.ended_at is not None and now - session.ended_at <= CLOSE_GRACE
        and (visit is None or visit.status == "ended" or visit_is_active(visit, now))
    ):
        return
    raise HTTPException(
        status.HTTP_409_CONFLICT,
        detail={"code": "session_closed", "message": "Phiên học đã đóng"},
    )


async def _rate_limit(user: User, session_id: str) -> None:
    key = f"rl:gaze-batch:{user.id}:{session_id}"
    count = await increment(key)
    if count == 1:
        await expire(key, 60)
    if count is not None and count > 120:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail={"code": "rate_limited", "message": "Gửi gaze quá nhanh"},
            headers={"Retry-After": "60"},
        )


def _presentation_out(view: ContentView) -> PresentationOut:
    return PresentationOut(
        id=view.id,
        session_id=view.session_id,
        slide_id=view.slide_id,
        surface=view.surface,
        sequence_no=view.sequence_no,
        started_at=view.started_at.isoformat(),
    )


def _same_context(view: ContentView, session_id: str, body: PresentationCreateIn) -> bool:
    return (
        view.session_id == session_id
        and view.slide_id == body.slide_id
        and view.surface == body.surface
    )


def _presentation_conflict() -> HTTPException:
    return HTTPException(
        status.HTTP_409_CONFLICT,
        detail={
            "code": "presentation_conflict",
            "message": "clientPresentationId đã dùng cho lượt xem khác",
        },
    )


def _stale_presentation() -> HTTPException:
    return HTTPException(
        status.HTTP_409_CONFLICT,
        detail={
            "code": "stale_presentation",
            "message": "enteredAt cũ hơn lượt xem gần nhất của phiên",
        },
    )


def _clamp_entered_at(value: datetime | None, now: datetime) -> datetime:
    """Kẹp enteredAt của client về [now - 5 phút, now]; thiếu thì dùng now."""
    if value is None:
        return now
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    value = value.astimezone(timezone.utc)
    earliest = now - ENTERED_AT_WINDOW
    if value < earliest:
        return earliest
    if value > now:
        return now
    return value


async def _next_sequence(db: AsyncSession, session_id: str) -> int:
    current = (
        await db.execute(
            select(func.max(ContentView.sequence_no)).where(
                ContentView.session_id == session_id
            )
        )
    ).scalar_one()
    return 0 if current is None else current + 1


async def _latest_view(db: AsyncSession, session_id: str) -> ContentView | None:
    return (
        await db.execute(
            select(ContentView)
            .where(ContentView.session_id == session_id)
            .order_by(ContentView.sequence_no.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def _existing_client_view(
    db: AsyncSession,
    client_id: UUID,
    session_id: str,
    body: PresentationCreateIn,
) -> ContentView | None:
    existing = await db.get(ContentView, str(client_id))
    if existing is None:
        return None
    if _same_context(existing, session_id, body):
        return existing
    raise _presentation_conflict()


async def _content_view_by_sequence(
    db: AsyncSession, session_id: str, sequence_no: int
) -> ContentView | None:
    return (
        await db.execute(
            select(ContentView).where(
                ContentView.session_id == session_id,
                ContentView.sequence_no == sequence_no,
            )
        )
    ).scalar_one_or_none()


async def _view_from_client_id(
    db: AsyncSession,
    session_id: str,
    body: PresentationCreateIn,
    entered_at: datetime,
) -> ContentView:
    latest = await _latest_view(db, session_id)
    if latest is not None and entered_at < latest.started_at - STALE_TOLERANCE:
        # Request đến trễ sau một lượt xem mới hơn: bỏ để tránh row lệch thứ tự.
        raise _stale_presentation()

    await close_open_views(db, [session_id], entered_at)
    view = ContentView(
        id=str(body.client_presentation_id),
        session_id=session_id,
        slide_id=body.slide_id,
        surface=body.surface,
        sequence_no=await _next_sequence(db, session_id),
        started_at=entered_at,
    )
    db.add(view)
    return view


async def _resolve_legacy_view(
    db: AsyncSession,
    session_id: str,
    body: PresentationCreateIn,
    now: datetime,
) -> tuple[ContentView, bool]:
    """Nhánh client cũ (không có clientPresentationId).

    Trả ``(view, created)``; ``created=False`` nghĩa là row đã tồn tại và có
    cùng slide/surface nên caller trả lại luôn (idempotent theo sequenceNo).
    """
    sequence_no = body.sequence_no
    if sequence_no is not None:
        existing = await _content_view_by_sequence(db, session_id, sequence_no)
        if existing is not None:
            if _same_context(existing, session_id, body):
                return existing, False
            # Sau reload, sequenceNo của client có thể trùng với presentation cũ
            # của slide khác. Không được trả row cũ vì gaze sẽ gắn nhầm slide.
            sequence_no = await _next_sequence(db, session_id)
    if sequence_no is None:
        sequence_no = await _next_sequence(db, session_id)

    await close_open_views(db, [session_id], now)
    view = ContentView(
        session_id=session_id,
        slide_id=body.slide_id,
        surface=body.surface,
        sequence_no=sequence_no,
        started_at=now,
    )
    db.add(view)
    return view, True


@router.post(
    "/api/learning-sessions/{session_id}/presentations",
    response_model=PresentationOut,
    status_code=201,
)
async def create_content_view(
    session_id: str,
    body: PresentationCreateIn,
    user: User = Depends(require_roles("student")),
    db: AsyncSession = Depends(get_db),
):
    session = await _session_for_user(db, session_id, user)
    visit = await lock_session(db, session)
    _ensure_open(session, visit)
    session_pk = session.id

    if body.slide_id is not None:
        slide = await db.get(Slide, body.slide_id)
        if slide is None or slide.lesson_id != session.lesson_id:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail="Slide không thuộc phiên học",
            )

    now = _now()
    entered_at = _clamp_entered_at(body.entered_at, now)

    if body.client_presentation_id is not None:
        existing = await _existing_client_view(
            db, body.client_presentation_id, session_pk, body
        )
        if existing is not None:
            return _presentation_out(existing)
        view = await _view_from_client_id(db, session_pk, body, entered_at)
    else:
        view, created = await _resolve_legacy_view(db, session_pk, body, now)
        if not created:
            return _presentation_out(view)
    assigned_sequence = view.sequence_no

    try:
        await db.commit()
    except IntegrityError:
        # Đua PK (clientPresentationId) hoặc unique (session, sequence): đọc lại
        # row đã thắng và trả nếu cùng ngữ cảnh.
        await db.rollback()
        if body.client_presentation_id is not None:
            existing = await db.get(ContentView, str(body.client_presentation_id))
            if existing is not None and _same_context(existing, session_pk, body):
                return _presentation_out(existing)
            raise _presentation_conflict() from None
        existing = await _content_view_by_sequence(db, session_pk, assigned_sequence)
        if existing is not None and _same_context(existing, session_pk, body):
            return _presentation_out(existing)
        raise _presentation_conflict() from None

    await db.refresh(view)
    return _presentation_out(view)


@router.post(
    "/api/presentations/{presentation_id}/layouts",
    response_model=LayoutOut,
    status_code=201,
)
async def create_layout(
    presentation_id: str,
    body: LayoutCreateIn,
    user: User = Depends(require_roles("student")),
    db: AsyncSession = Depends(get_db),
):
    view = await db.get(ContentView, presentation_id)
    if view is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="Không tìm thấy presentation"
        )
    session = await _session_for_user(db, view.session_id, user)
    visit = await lock_session(db, session)
    _ensure_open(session, visit, allow_grace=True)

    # Tab frontend cũ vẫn gửi layout ở hệ toạ độ calibration. Từ chối thay vì
    # lưu sai hệ toạ độ; người học chỉ cần tải lại trang để nhận bundle mới.
    if body.coordinate_space == "original-v1":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="Frontend cũ đang gửi layout original-v1; hãy tải lại trang",
        )

    image = _transform_dict(body.image_transform)
    elements = _rects_payload(body.rects)
    _guard_transform(image, elements, has_slide=view.slide_id is not None)

    existing = (
        await db.execute(
            select(ViewLayout).where(
                ViewLayout.content_view_id == view.id,
                ViewLayout.layout_no == body.layout_generation,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        # Retry idempotent khi hình học y hệt; khác hình học là xung đột thật
        # (client đã tăng generation nhưng gửi nhầm số) — báo lỗi thay vì bỏ
        # qua im lặng và để sample gắn nhầm geometry cũ.
        if (
            (body.layout_id is not None and str(body.layout_id) != existing.id)
            or not layouts_equal(existing.slide_rect, existing.elements, image, elements)
        ):
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail={
                    "code": "layout_conflict",
                    "message": "layoutNo đã tồn tại với hình học khác",
                },
            )
        return LayoutOut(
            id=existing.id,
            presentation_id=existing.content_view_id,
            layout_generation=existing.layout_no,
            captured_at=existing.captured_at.isoformat(),
        )

    layout = ViewLayout(
        **({"id": str(body.layout_id)} if body.layout_id is not None else {}),
        content_view_id=view.id,
        layout_no=body.layout_generation,
        slide_rect=image,
        elements=elements,
        captured_at=_now(),
    )
    db.add(layout)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail={
                "code": "layout_conflict",
                "message": "layoutNo vừa được ghi bởi request khác",
            },
        ) from None
    await db.refresh(layout)
    return LayoutOut(
        id=layout.id,
        presentation_id=layout.content_view_id,
        layout_generation=layout.layout_no,
        captured_at=layout.captured_at.isoformat(),
    )


@router.post(
    "/api/learning-sessions/{session_id}/gaze-batches",
    response_model=GazeBatchAckOut,
)
async def ingest_gaze_batch(
    session_id: str,
    body: GazeBatchCreateIn,
    user: User = Depends(require_roles("student")),
    db: AsyncSession = Depends(get_db),
):
    session = await _session_for_user(db, session_id, user)
    await _rate_limit(user, session.id)
    visit = await lock_session(db, session)
    _ensure_open(session, visit, allow_grace=True)
    view = await db.get(ContentView, body.presentation_id)
    if view is None or view.session_id != session.id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail={"code": "batch_conflict", "message": "Presentation không thuộc phiên"},
        )
    view_id = view.id

    # Layout mới được ghi cùng batch: mẫu đầu tiên đã trỏ đúng layout nên
    # client không cần round-trip POST /layouts trước khi ghi gaze.
    if body.layouts:
        await _upsert_batch_layouts(
            db,
            view_id,
            body.layouts,
            has_slide=view.slide_id is not None,
        )
    if body.layout_id is not None:
        owned_layout = (
            await db.execute(
                select(ViewLayout.id).where(
                    ViewLayout.id == body.layout_id,
                    ViewLayout.content_view_id == view_id,
                )
            )
        ).scalar_one_or_none()
        if owned_layout is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail={
                    "code": "batch_conflict",
                    "message": "Layout không thuộc presentation",
                },
            )

    last_sequence = -1
    sequences: list[int] = []
    event_times: list[datetime] = []
    viewport_xs: list[float | None] = []
    viewport_ys: list[float | None] = []
    statuses: list[str] = []
    flags: list[dict] = []
    for sample in body.samples:
        if sample.sequence < body.sequence_start or sample.sequence > body.sequence_end:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Sample sequence ngoài batch range",
            )
        if sample.sequence <= last_sequence:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Sample sequence phải tăng dần",
            )
        last_sequence = sample.sequence
        if sample.status == "ok" and (
            sample.viewport_x is None or sample.viewport_y is None
        ):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="status=ok phải có viewportX/Y",
            )
        if sample.status != "ok" and (
            sample.viewport_x is not None or sample.viewport_y is not None
        ):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="status khác ok phải có viewportX/Y = null",
            )
        sequences.append(sample.sequence)
        event_times.append(_parse_time(sample.event_time))
        viewport_xs.append(sample.viewport_x)
        viewport_ys.append(sample.viewport_y)
        statuses.append(sample.status)
        flags.append(sample.quality_flags)

    if not sequences:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Batch không có sample"
        )
    stored = int(
        (
            await db.execute(
                _GAZE_INSERT_SQL,
                {
                    "view_id": view_id,
                    "layout_id": body.layout_id,
                    "batch_id": str(body.batch_id),
                    "sequences": sequences,
                    "event_times": event_times,
                    "viewport_xs": viewport_xs,
                    "viewport_ys": viewport_ys,
                    "statuses": statuses,
                    "flags": flags,
                },
            )
        ).scalar_one()
    )
    now = _now()
    if (
        stored and visit is not None and visit_is_active(visit, now)
        and now - visit.last_seen_at >= ACTIVITY_WRITE_INTERVAL
        and max(event_times) >= now - VISIT_IDLE
    ):
        visit.last_seen_at = now
    await db.commit()
    return GazeBatchAckOut(
        batch_id=str(body.batch_id),
        received=len(sequences),
        stored=stored,
        duplicate=len(sequences) - stored,
        rejected=0,
    )
