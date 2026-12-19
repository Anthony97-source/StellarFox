import unittest
from datetime import datetime, timezone

from scripts.community_metrics import collect_month, create_report, parse_month


class FakeGitHubClient:
    def pages(self, path, params=None):
        if path.endswith("/commits"):
            return [
                {
                    "commit": {"author": {"date": "2026-03-04T12:00:00Z", "email": "alice@example.test"}},
                    "author": {"id": 1, "login": "alice"},
                },
                {
                    "commit": {"author": {"date": "2026-02-04T12:00:00Z", "email": "old@example.test"}},
                    "author": {"id": 2, "login": "previous"},
                },
            ]
        if path.endswith("/issues"):
            return [
                {
                    "created_at": "2026-03-05T12:00:00Z",
                    "closed_at": "2026-03-06T12:00:00Z",
                    "user": {"id": 3, "login": "reporter"},
                    "closed_by": {"id": 4, "login": "resolver"},
                },
                {
                    "created_at": "2026-01-05T12:00:00Z",
                    "closed_at": "2026-03-08T12:00:00Z",
                    "user": {"id": 4, "login": "closer"},
                },
                {
                    "created_at": "2026-03-09T12:00:00Z",
                    "closed_at": None,
                    "pull_request": {},
                    "user": {"id": 5, "login": "pr-author"},
                },
            ]
        if path.endswith("/issues/comments"):
            return [
                {"created_at": "2026-03-11T12:00:00Z", "user": {"id": 6, "login": "commenter"}},
                {"created_at": "2026-04-01T00:00:00Z", "user": {"id": 7, "login": "outside"}},
            ]
        if path.endswith("/pulls/comments"):
            return [
                {"created_at": "2026-03-12T12:00:00Z", "user": {"id": 6, "login": "commenter"}},
            ]
        self.fail(f"Unexpected endpoint: {path}")

    def iter_pages(self, path, params=None):
        if not path.endswith("/pulls"):
            self.fail(f"Unexpected paginated endpoint: {path}")
        yield [
            {
                "created_at": "2026-03-10T12:00:00Z",
                "merged_at": "2026-03-20T12:00:00Z",
                "updated_at": "2026-03-20T12:00:00Z",
                "user": {"id": 5, "login": "pr-author"},
            },
            {
                "created_at": "2026-01-10T12:00:00Z",
                "merged_at": "2026-03-21T12:00:00Z",
                "updated_at": "2026-03-21T12:00:00Z",
                "user": {"id": 8, "login": "merger"},
                "merged_by": {"id": 10, "login": "maintainer"},
            },
        ]

    def graphql(self, query, variables):
        if "discussionId" in variables:
            return {
                "node": {
                    "comments": {
                        "nodes": [
                            {"createdAt": "2026-03-23T12:00:00Z", "author": {"id": 6}},
                            {"createdAt": "2026-02-23T12:00:00Z", "author": {"id": 9}},
                        ],
                        "pageInfo": {"hasPreviousPage": False, "startCursor": None},
                    }
                }
            }
        return {
            "repository": {
                "discussions": {
                    "nodes": [
                        {
                            "id": "discussion-1",
                            "createdAt": "2026-03-22T12:00:00Z",
                            "updatedAt": "2026-04-01T12:00:00Z",
                            "author": {"id": "discussion-author"},
                        },
                        {
                            "id": "discussion-2",
                            "createdAt": "2026-02-22T12:00:00Z",
                            "updatedAt": "2026-02-23T12:00:00Z",
                            "author": {"id": "old-author"},
                        },
                    ],
                    "pageInfo": {"hasNextPage": False, "endCursor": None},
                }
            }
        }

    def fail(self, message):
        raise AssertionError(message)


class CommunityMetricsTests(unittest.TestCase):
    def test_parse_month_handles_year_boundary_and_rejects_invalid_months(self):
        start, end, previous = parse_month("2026-01")
        self.assertEqual(start, datetime(2026, 1, 1, tzinfo=timezone.utc))
        self.assertEqual(end, datetime(2026, 2, 1, tzinfo=timezone.utc))
        self.assertEqual(previous, "2025-12")
        with self.assertRaises(ValueError):
            parse_month("2026-13")
        with self.assertRaises(ValueError):
            parse_month("2026-1")

    def test_collect_month_counts_activity_and_unique_contributors(self):
        result = collect_month(FakeGitHubClient(), "owner", "repo", "2026-03")
        self.assertEqual(
            result["metrics"],
            {
                "commits": 1,
                "issues_opened": 1,
                "issues_resolved": 2,
                "pull_requests_opened": 1,
                "pull_requests_merged": 2,
                "comments": 3,
                "discussions_opened": 1,
                "active_contributors": 8,
            },
        )

    def test_report_includes_month_over_month_trends_and_health(self):
        current = {
            "metrics": {
                "commits": 3,
                "issues_opened": 2,
                "issues_resolved": 1,
                "pull_requests_opened": 2,
                "pull_requests_merged": 1,
                "comments": 4,
                "discussions_opened": 1,
                "active_contributors": 3,
            },
            "contributors": {"a", "b", "c"},
        }
        previous = {
            "metrics": {name: 0 for name in current["metrics"]},
            "contributors": {"a"},
        }
        report = create_report("owner", "repo", "2026-03", current, previous)
        self.assertEqual(report["trends"]["commits"]["direction"], "new")
        self.assertIsNone(report["trends"]["commits"]["change_percent"])
        self.assertEqual(report["newly_active_contributors"], 2)
        self.assertEqual(report["health_indicators"]["community_growth"]["status"], "healthy")
        self.assertEqual(report["health_indicators"]["issue_resolution"]["status"], "watch")


if __name__ == "__main__":
    unittest.main()
