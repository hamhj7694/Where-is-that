"""Read only daily totals and counts, shared by the local viewer and protected OAuth panel."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from math import ceil

KST = timezone(timedelta(hours=9))


def build_report(connect, now: datetime) -> dict:
    now = now.astimezone(KST)
    today = now.date()
    start = today - timedelta(days=29)
    with closing(connect()) as conn:
        # One snapshot for both totals and the 30-day detail. Never reconstruct
        # past sessions by summing daily unique counts.
        records = conn.execute(
            """WITH totals AS (
                 SELECT MIN(d.day), COALESCE(SUM(d.new_visitors), 0),
                        COALESCE(SUM(d.visitors), 0), MIN(v.day), SUM(v.visits)
                 FROM traffic_days d LEFT JOIN traffic_visit_days v ON v.day = d.day
               )
               SELECT totals.*, d.day, d.visitors, d.new_visitors, v.visits FROM totals
               LEFT JOIN traffic_days d ON d.day >= ?
               LEFT JOIN traffic_visit_days v ON v.day = d.day""",
            (start.isoformat(),),
        ).fetchall()
        first, unique, visitor_days, visits_from, visits = records[0][:5]
        traffic = {r[5]: r[6:] for r in records if r[5] is not None}
        search = _search_days(conn, start.isoformat(), today.isoformat())
        members = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        signups = {r[0]: r[1] for r in conn.execute(
            """SELECT date(created_at, '+9 hours') AS day, COUNT(*) FROM users
               WHERE created_at >= ? GROUP BY day""",
            ((datetime.combine(start, datetime.min.time(), KST)
              .astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")),),
        ).fetchall()}
    days = []
    for i in range(30):
        day = (start + timedelta(days=i)).isoformat()
        empty = 0 if first and day >= first else None
        visitors, firsts, count = traffic.get(day, (empty, empty, None))
        if count is None and visits_from and day >= visits_from:
            count = 0
        days.append({"day": day, "visitors": visitors, "newVisitors": firsts,
                     "visits": count, "signups": signups.get(day, 0)})
    return {
        "asOf": now.isoformat(timespec="seconds"), "firstDay": first, "unique": unique,
        "visitorDays": visitor_days, "visitsFrom": visits_from, "visits": visits,
        "members": members, "days": days, **({"search": search} if search else {}),
    }


def _percentiles(bins):
    n = sum(count for _, count in bins)
    values = {"n": n}
    seen = 0
    for ms, count in sorted(bins):
        seen += count
        for p in (50, 95):
            if seen >= ceil(n * p / 100):
                values.setdefault(f"p{p}", ms)
    return values


def _search_days(conn, start, end):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='search_daily'").fetchone():
        return []
    groups = {}
    for day, mode, metric, bucket, n in conn.execute(
        """SELECT day, mode, metric, bucket, n FROM search_daily
           WHERE day BETWEEN ? AND ? ORDER BY day DESC, mode""", (start, end)
    ).fetchall():
        group = groups.setdefault((day, mode), {"day": day, "mode": mode, "bins": {}})
        if bucket == -1:
            group[metric] = n
        else:
            group["bins"].setdefault(metric, []).append((bucket, n))
    for group in groups.values():
        for metric, bins in group.pop("bins").items():
            group[metric] = _percentiles(bins)
        completed = sum(group.get(k, 0) for k in ("ok", "empty", "error", "partial"))
        group["completed"] = completed
        group["samples"] = completed + group.get("stopped", 0) + group.get("unknown", 0)
        group["failurePct"] = round(100 * group.get("error", 0) / completed, 1) if completed else None
    return list(groups.values())
