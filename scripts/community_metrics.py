#!/usr/bin/env python3
"""Generate a monthly GitHub community engagement report."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from collections.abc import Iterator
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

API_ROOT = "https://api.github.com"
USER_AGENT = "community-engagement-report"


def parse_month(value: str) -> tuple[datetime, datetime, str]:
    if not re.fullmatch(r"\d{4}-\d{2}", value):
        raise ValueError("month must use YYYY-MM format")
    try:
        month_start = date.fromisoformat(f"{value}-01")
    except ValueError as error:
        raise ValueError("month must be a valid calendar month (YYYY-MM)") from error
    if month_start.month == 12:
        next_month = date(month_start.year + 1, 1, 1)
    else:
        next_month = date(month_start.year, month_start.month + 1, 1)
    start = datetime.combine(month_start, time.min, tzinfo=timezone.utc)
    end = datetime.combine(next_month, time.min, tzinfo=timezone.utc)
    if month_start.month == 1:
        previous = date(month_start.year - 1, 12, 1)
    else:
        previous = date(month_start.year, month_start.month - 1, 1)
    return start, end, previous.strftime("%Y-%m")


def parse_timestamp(value: str | None) -> datetime | None:
    if not value:
        return None
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def in_period(value: str | None, start: datetime, end: datetime) -> bool:
    timestamp = parse_timestamp(value)
    return timestamp is not None and start <= timestamp < end


def contributor_key(user: dict[str, Any] | None, fallback: str | None = None) -> str | None:
    if user:
        user_id = user.get("id")
        if user_id is not None:
            return f"user:{user_id}"
        login = user.get("login")
        if login:
            return f"login:{login.casefold()}"
    if fallback:
        digest = hashlib.sha256(fallback.casefold().encode("utf-8")).hexdigest()
        return f"anonymous:{digest}"
    return None


class GitHubClient:
    def __init__(self, token: str):
        if not token:
            raise ValueError("GITHUB_TOKEN is required")
        self.token = token

    def _request(self, url: str, payload: dict[str, Any] | None = None) -> tuple[Any, dict[str, str]]:
        body = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "User-Agent": USER_AGENT,
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = Request(url, data=body, headers=headers)
        try:
            with urlopen(request, timeout=30) as response:
                return json.loads(response.read()), dict(response.headers.items())
        except HTTPError as error:
            details = error.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"GitHub API request failed ({error.code}): {details}") from error
        except URLError as error:
            raise RuntimeError(f"Could not reach GitHub API: {error.reason}") from error

    def iter_pages(
        self, path: str, params: dict[str, str] | None = None
    ) -> Iterator[list[dict[str, Any]]]:
        url = f"{API_ROOT}{path}"
        if params:
            url = f"{url}?{urlencode(params)}"
        while url:
            page, headers = self._request(url)
            if not isinstance(page, list):
                raise RuntimeError(f"Expected a list from GitHub API endpoint {path}")
            yield page
            link_header = next((value for key, value in headers.items() if key.lower() == "link"), "")
            next_url = None
            for link in link_header.split(","):
                if 'rel="next"' in link:
                    next_url = link[link.find("<") + 1 : link.find(">")]
                    break
            if next_url and not next_url.startswith(f"{API_ROOT}/"):
                raise RuntimeError("GitHub API returned an unexpected pagination URL")
            url = next_url

    def pages(self, path: str, params: dict[str, str] | None = None) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        for page in self.iter_pages(path, params):
            items.extend(page)
        return items

    def graphql(self, query: str, variables: dict[str, Any]) -> dict[str, Any]:
        data, _ = self._request("https://api.github.com/graphql", {"query": query, "variables": variables})
        if data.get("errors"):
            messages = "; ".join(error.get("message", "Unknown GraphQL error") for error in data["errors"])
            raise RuntimeError(f"GitHub GraphQL request failed: {messages}")
        return data.get("data", {})


def fetch_discussions(
    client: GitHubClient, owner: str, repo: str, start: datetime, end: datetime
) -> tuple[int, int, set[str]]:
    query = """
      query($owner: String!, $name: String!, $after: String) {
        repository(owner: $owner, name: $name) {
          discussions(first: 100, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
            pageInfo { hasNextPage endCursor }
            nodes { id createdAt updatedAt author { id } }
          }
        }
      }
    """
    opened_count = 0
    comment_count = 0
    authors: set[str] = set()
    cursor: str | None = None
    while True:
        data = client.graphql(query, {"owner": owner, "name": repo, "after": cursor})
        repository = data.get("repository")
        if repository is None:
            raise RuntimeError(f"Repository {owner}/{repo} was not found or is not accessible")
        discussions = repository.get("discussions")
        if discussions is None:
            return opened_count, comment_count, authors
        nodes = discussions.get("nodes", [])
        for discussion in nodes:
            if in_period(discussion.get("createdAt"), start, end):
                opened_count += 1
                author = contributor_key(discussion.get("author"))
                if author:
                    authors.add(author)
            updated_at = parse_timestamp(discussion.get("updatedAt"))
            if updated_at is None or updated_at < start:
                continue
            comment_cursor: str | None = None
            while True:
                comment_data = client.graphql(
                    """
                      query($discussionId: ID!, $before: String) {
                        node(id: $discussionId) {
                          ... on Discussion {
                            comments(last: 100, before: $before) {
                              nodes { createdAt author { id } }
                              pageInfo { hasPreviousPage startCursor }
                            }
                          }
                        }
                      }
                    """,
                    {"discussionId": discussion["id"], "before": comment_cursor},
                )
                node = comment_data.get("node")
                if node is None:
                    raise RuntimeError(f"Could not read comments for discussion {discussion['id']}")
                comments = node["comments"]
                comment_nodes = comments.get("nodes", [])
                for comment in comment_nodes:
                    if in_period(comment.get("createdAt"), start, end):
                        comment_count += 1
                        author = contributor_key(comment.get("author"))
                        if author:
                            authors.add(author)
                oldest_comment = min(
                    (
                        parse_timestamp(comment.get("createdAt"))
                        for comment in comment_nodes
                        if comment.get("createdAt")
                    ),
                    default=None,
                )
                page_info = comments.get("pageInfo", {})
                if (
                    oldest_comment is None
                    or oldest_comment < start
                    or not page_info.get("hasPreviousPage")
                ):
                    break
                comment_cursor = page_info.get("startCursor")
        oldest = min(
            (parse_timestamp(node.get("updatedAt")) for node in nodes if node.get("updatedAt")),
            default=None,
        )
        page_info = discussions.get("pageInfo", {})
        if oldest is None or oldest < start or not page_info.get("hasNextPage"):
            break
        cursor = page_info.get("endCursor")
    return opened_count, comment_count, authors


def collect_month(client: GitHubClient, owner: str, repo: str, month: str) -> dict[str, Any]:
    start, end, _ = parse_month(month)
    start_text = start.isoformat().replace("+00:00", "Z")
    end_text = end.isoformat().replace("+00:00", "Z")
    base = f"/repos/{owner}/{repo}"
    active: set[str] = set()

    commits = client.pages(
        f"{base}/commits",
        {"since": start_text, "until": end_text, "per_page": "100"},
    )
    commit_count = 0
    for commit in commits:
        details = commit.get("commit", {})
        authored = details.get("author", {}).get("date")
        if not in_period(authored, start, end):
            continue
        commit_count += 1
        key = contributor_key(commit.get("author"), details.get("author", {}).get("email"))
        if key:
            active.add(key)

    issues = client.pages(
        f"{base}/issues",
        {"state": "all", "since": start_text, "per_page": "100"},
    )
    issues_opened = 0
    issues_resolved = 0
    for issue in issues:
        if "pull_request" in issue:
            continue
        if in_period(issue.get("created_at"), start, end):
            issues_opened += 1
            key = contributor_key(issue.get("user"))
            if key:
                active.add(key)
        if in_period(issue.get("closed_at"), start, end):
            issues_resolved += 1
            key = contributor_key(issue.get("closed_by"))
            if key:
                active.add(key)

    pull_requests: list[dict[str, Any]] = []
    for page in client.iter_pages(
        f"{base}/pulls",
        {"state": "all", "sort": "updated", "direction": "desc", "per_page": "100"},
    ):
        pull_requests.extend(page)
        oldest = min(
            (parse_timestamp(pull.get("updated_at")) for pull in page if pull.get("updated_at")),
            default=None,
        )
        if oldest is None or oldest < start:
            break
    prs_opened = 0
    prs_merged = 0
    for pull in pull_requests:
        created = in_period(pull.get("created_at"), start, end)
        merged = in_period(pull.get("merged_at"), start, end)
        if created:
            prs_opened += 1
        if merged:
            prs_merged += 1
        if created or merged:
            key = contributor_key(pull.get("user"))
            if key:
                active.add(key)
        if merged:
            key = contributor_key(pull.get("merged_by"))
            if key:
                active.add(key)

    issue_comments = client.pages(
        f"{base}/issues/comments",
        {"since": start_text, "per_page": "100"},
    )
    review_comments = client.pages(
        f"{base}/pulls/comments",
        {"since": start_text, "per_page": "100"},
    )
    comment_count = 0
    for comment in issue_comments + review_comments:
        if in_period(comment.get("created_at"), start, end):
            comment_count += 1
            key = contributor_key(comment.get("user"))
            if key:
                active.add(key)

    discussions_opened, discussion_comments, discussion_authors = fetch_discussions(
        client, owner, repo, start, end
    )
    comment_count += discussion_comments
    active.update(discussion_authors)
    return {
        "metrics": {
            "commits": commit_count,
            "issues_opened": issues_opened,
            "issues_resolved": issues_resolved,
            "pull_requests_opened": prs_opened,
            "pull_requests_merged": prs_merged,
            "comments": comment_count,
            "discussions_opened": discussions_opened,
            "active_contributors": len(active),
        },
        "contributors": active,
    }


def trend(current: int, previous: int) -> dict[str, Any]:
    difference = current - previous
    percent = None if previous == 0 else round((difference / previous) * 100, 1)
    direction = "up" if difference > 0 else "down" if difference < 0 else "unchanged"
    if previous == 0 and current > 0:
        direction = "new"
    return {"current": current, "previous": previous, "change": difference, "change_percent": percent, "direction": direction}


def indicator(status: str, value: str, definition: str) -> dict[str, str]:
    return {"status": status, "value": value, "definition": definition}


def create_report(
    owner: str, repo: str, month: str, current: dict[str, Any], previous: dict[str, Any]
) -> dict[str, Any]:
    current_metrics = current["metrics"]
    previous_metrics = previous["metrics"]
    trends = {
        name: trend(current_metrics[name], previous_metrics[name])
        for name in current_metrics
    }
    active_contributors = current_metrics["active_contributors"]
    contributor_change = trends["active_contributors"]["change"]

    resolved = current_metrics["issues_resolved"]
    opened_issues = current_metrics["issues_opened"]
    issue_ratio = resolved / opened_issues if opened_issues else None
    merged = current_metrics["pull_requests_merged"]
    opened_prs = current_metrics["pull_requests_opened"]
    pr_ratio = merged / opened_prs if opened_prs else None
    comments_per_contributor = current_metrics["comments"] / active_contributors if active_contributors else None

    indicators = {
        "community_growth": indicator(
            "healthy" if contributor_change > 0 else "watch" if contributor_change == 0 else "needs_attention",
            f"{contributor_change:+d} active contributors vs. previous month",
            "Healthy when the number of unique active contributors increases month over month.",
        ),
        "issue_resolution": indicator(
            "not_enough_data" if issue_ratio is None else "healthy" if issue_ratio >= 0.75 else "watch" if issue_ratio >= 0.5 else "needs_attention",
            "N/A" if issue_ratio is None else f"{issue_ratio:.0%} resolved/opened",
            "Healthy at 75% or higher; watch at 50-74%; needs attention below 50%.",
        ),
        "pull_request_flow": indicator(
            "not_enough_data" if pr_ratio is None else "healthy" if pr_ratio >= 0.75 else "watch" if pr_ratio >= 0.5 else "needs_attention",
            "N/A" if pr_ratio is None else f"{pr_ratio:.0%} merged/opened",
            "Healthy at 75% or higher; watch at 50-74%; needs attention below 50%.",
        ),
        "conversation": indicator(
            "not_enough_data" if comments_per_contributor is None else "healthy" if comments_per_contributor >= 1 else "watch" if comments_per_contributor > 0 else "needs_attention",
            "N/A" if comments_per_contributor is None else f"{comments_per_contributor:.1f} comments per active contributor",
            "Healthy at 1 or more comments per active contributor; watch above 0; needs attention at 0.",
        ),
    }
    return {
        "repository": f"{owner}/{repo}",
        "month": month,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "metrics": current_metrics,
        "trends": trends,
        "health_indicators": indicators,
        "newly_active_contributors": len(current["contributors"] - previous["contributors"]),
    }


def render_markdown(report: dict[str, Any]) -> str:
    metrics = report["metrics"]
    trends = report["trends"]
    lines = [
        f"# Community engagement report: {report['month']}",
        "",
        f"Repository: `{report['repository']}`  ",
        f"Generated: {report['generated_at']}",
        "",
        "## Monthly activity and trends",
        "",
        "| Metric | This month | Previous month | Change |",
        "| --- | ---: | ---: | ---: |",
    ]
    for name, value in metrics.items():
        label = name.replace("_", " ").capitalize()
        change = trends[name]
        percentage = "N/A" if change["change_percent"] is None else f" ({change['change_percent']:+.1f}%)"
        lines.append(
            f"| {label} | {value} | {change['previous']} | {change['change']:+d}{percentage} |"
        )
    lines.extend(
        [
            f"| Newly active contributors | {report['newly_active_contributors']} | — | — |",
            "",
            "## Community health",
            "",
            "| Indicator | Status | Value |",
            "| --- | --- | --- |",
        ]
    )
    for name, data in report["health_indicators"].items():
        lines.append(f"| {name.replace('_', ' ').capitalize()} | {data['status']} | {data['value']} |")
    lines.extend(
        [
            "",
            "### Indicator definitions",
            "",
        ]
    )
    for name, data in report["health_indicators"].items():
        lines.append(f"- **{name.replace('_', ' ').capitalize()}:** {data['definition']}")
    lines.extend(
        [
            "",
            "Counts include commits, issues/PRs created or resolved/merged in the month, "
            "issue, PR review, and discussion comments, and discussions opened. Contributors are counted "
            "once across these activities. Percent changes are omitted when the previous "
            "month's count is zero. Newly active contributors participated this month but "
            "not in the immediately preceding month; this does not assert lifetime first-time participation.",
            "",
        ]
    )
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--month", help="Report month in YYYY-MM format (defaults to previous UTC month)")
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"), help="GitHub repository as owner/name")
    parser.add_argument("--output-dir", default="reports/community", help="Directory for JSON and Markdown snapshots")
    args = parser.parse_args()

    month = args.month
    if month is None:
        previous_month = datetime.now(timezone.utc).date().replace(day=1) - timedelta(days=1)
        month = previous_month.strftime("%Y-%m")
    if not args.repo or "/" not in args.repo:
        parser.error("--repo must be provided as owner/name or via GITHUB_REPOSITORY")
    owner, repo = args.repo.split("/", 1)
    if not owner or not repo or "/" in repo:
        parser.error("--repo must be provided as owner/name")
    try:
        _, _, previous_month = parse_month(month)
        client = GitHubClient(os.environ.get("GITHUB_TOKEN", ""))
        current = collect_month(client, owner, repo, month)
        previous = collect_month(client, owner, repo, previous_month)
        report = create_report(owner, repo, month, current, previous)
        output_dir = Path(args.output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)
        json_path = output_dir / f"{month}.json"
        markdown_path = output_dir / f"{month}.md"
        json_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        markdown = render_markdown(report)
        markdown_path.write_text(markdown, encoding="utf-8")
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            Path(os.environ["GITHUB_STEP_SUMMARY"]).write_text(markdown + "\n", encoding="utf-8")
        print(f"Wrote {json_path} and {markdown_path}")
    except (ValueError, RuntimeError) as error:
        print(f"community metrics: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
