import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from compare import report
from metrics import aggregate
from summarize import collect_ws_levels, summarize


class ReportTests(unittest.TestCase):
    def test_row_order_does_not_change_scenarios(self):
        older = {
            "backend": {"k6": [{"scenario": "replay", "p95": 11}, {"scenario": "samples", "p95": 4}]},
            "gaze": {"ws": [{"sessions": 4, "rtt_ms": {"p95": 9}}]},
            "chatbot": {"query": [{"concurrency": 1, "ttft_ms": 180}]},
        }
        newer = {
            **older, "backend": {"k6": [older["backend"]["k6"][1], {"scenario": "replay", "p95": 9}]},
        }
        metrics = aggregate([older, newer])
        self.assertEqual(metrics["backend.k6[scenario=replay].p95"], {
            "median": 10, "min": 9, "max": 11, "n": 2,
        })
        self.assertIn("gaze.ws[sessions=4].rtt_ms.p95", metrics)
        self.assertIn("chatbot.query[concurrency=1].ttft_ms", metrics)

    def test_reports_zero_and_missing_metric(self):
        base = {"configuration": {"scale": "tiny"}, "metrics": aggregate([{"error_rate": 0}])}
        newer = {"configuration": base["configuration"], "metrics": aggregate([
            {"error_rate": 0.1, "extra": 1}
        ])}
        text, incomplete = report(base, newer, "base", "newer")
        self.assertIn("Thiếu `extra` ở baseline.", text)
        self.assertIn("| +0.1 | — |", text)
        self.assertTrue(incomplete)

    def test_configuration_difference_hides_delta(self):
        base = {"configuration": {"scale": "tiny"}, "metrics": aggregate([{"p95": 11}])}
        newer = {"configuration": {"scale": "baseline"}, "metrics": aggregate([{"p95": 8}])}
        text, incomplete = report(base, newer, "base", "newer")
        self.assertIn("Cấu hình scale khác nhau", text)
        self.assertIn("| — | — |", text)
        self.assertTrue(incomplete)


    def test_full_report_rejects_missing_required_artifacts(self):
        with TemporaryDirectory() as directory:
            summary = summarize(Path(directory), require_full=True)
        for expected in ("thiếu kịch bản k6", "thiếu Lighthouse", "thiếu RTT gaze", "thiếu hoặc lỗi SSE"):
            with self.subTest(expected=expected):
                self.assertTrue(any(expected in issue for issue in summary["issues"]))

    def test_absent_gaze_status_counts_as_zero_in_a_measured_level(self):
        metrics = aggregate([
            {"ws": collect_ws_levels({"scenarios": [{"sessions": 16, "statuses": counts}]})}
            for counts in ({"ok": 440}, {"ok": 437, "stale": 3}, {"ok": 440})
        ])
        self.assertEqual(metrics["ws[sessions=16].statuses.stale"], {
            "median": 0, "min": 0, "max": 3, "n": 3,
        })


if __name__ == "__main__":
    unittest.main()
