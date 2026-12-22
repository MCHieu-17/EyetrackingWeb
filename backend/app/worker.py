"""Analysis worker: claim background_jobs(kind=analyze_lesson)."""

import asyncio
import logging

from app.core.config import settings
from app.maintenance import run_activity_expiration
from app.services.analysis import execute_pending_runs
from app.worker_loop import run_worker_loop

POLL_SECONDS = settings.worker_poll_seconds


async def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    async def expire_activity() -> int:
        sessions, visits = await run_activity_expiration()
        if sessions or visits:
            logging.info("Expired %d learning sessions and %d course visits", sessions, visits)
        return 0  # run_worker_loop giữ chu kỳ 5 phút cả khi đã đóng ca

    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(run_worker_loop("course activity", 300, expire_activity))
        tasks.create_task(run_worker_loop(
            "analysis", POLL_SECONDS, execute_pending_runs,
            limit=10, unit="analysis jobs",
        ))


if __name__ == "__main__":
    asyncio.run(main())
