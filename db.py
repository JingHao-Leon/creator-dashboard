import json
import os
import sqlite3
import threading
from datetime import datetime, timedelta, timezone

TZ = timezone(timedelta(hours=8))
DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "workbench.db")
_local = threading.local()


def now_str():
    return datetime.now(TZ).strftime("%Y-%m-%d %H:%M:%S")


def today_str():
    return datetime.now(TZ).strftime("%Y-%m-%d")


def date_offset(days):
    return (datetime.now(TZ) + timedelta(days=days)).strftime("%Y-%m-%d")


def ms_to_date(ms):
    return datetime.fromtimestamp(ms / 1000.0, tz=TZ).strftime("%Y-%m-%d")


def sec_to_str(sec):
    try:
        return datetime.fromtimestamp(int(sec), tz=TZ).strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return ""


def get_conn():
    conn = getattr(_local, "conn", None)
    if conn is None:
        os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
        conn = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        _local.conn = conn
    return conn


def init_db():
    conn = get_conn()
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS works (
            platform TEXT NOT NULL,
            work_id TEXT NOT NULL,
            title TEXT,
            cover TEXT,
            url TEXT,
            publish_time TEXT,
            publish_ts INTEGER DEFAULT 0,
            likes INTEGER DEFAULT 0,
            comments INTEGER DEFAULT 0,
            collects INTEGER DEFAULT 0,
            views INTEGER DEFAULT 0,
            shares INTEGER DEFAULT 0,
            updated_at TEXT,
            PRIMARY KEY (platform, work_id)
        );
        CREATE TABLE IF NOT EXISTS daily_metrics (
            platform TEXT NOT NULL,
            date TEXT NOT NULL,
            likes_inc INTEGER,
            comments_inc INTEGER,
            views_inc INTEGER,
            likes_total INTEGER,
            comments_total INTEGER,
            source TEXT,
            updated_at TEXT,
            PRIMARY KEY (platform, date)
        );
        CREATE TABLE IF NOT EXISTS comments (
            platform TEXT NOT NULL,
            comment_id TEXT NOT NULL,
            work_id TEXT,
            work_title TEXT,
            author TEXT,
            avatar TEXT,
            content TEXT,
            like_count INTEGER DEFAULT 0,
            create_time INTEGER DEFAULT 0,
            create_date TEXT,
            is_author INTEGER DEFAULT 0,
            replied INTEGER DEFAULT 0,
            url TEXT,
            fetched_at TEXT,
            PRIMARY KEY (platform, comment_id)
        );
        CREATE INDEX IF NOT EXISTS idx_comments_time ON comments(create_time DESC);
        CREATE TABLE IF NOT EXISTS platform_state (
            platform TEXT PRIMARY KEY,
            account_name TEXT,
            logged_in INTEGER DEFAULT 0,
            last_sync TEXT,
            status_msg TEXT,
            metrics_json TEXT,
            updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT
        );
        """
    )
    defaults = {
        "auto_sync_enabled": "1",
        "auto_sync_time": "09:00",
        "xhs_max_pages": "35",
        "auto_fetch_comments": "1",
        "comment_notes_count": "8",
        "last_auto_sync_date": "",
    }
    for k, v in defaults.items():
        conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)", (k, v))
    conn.commit()


def get_settings():
    conn = get_conn()
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    return {r["key"]: r["value"] for r in rows}


def set_settings(updates):
    conn = get_conn()
    for k, v in updates.items():
        conn.execute(
            "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (k, str(v)),
        )
    conn.commit()


def upsert_works(platform, works):
    conn = get_conn()
    ts = now_str()
    for w in works:
        wid = str(w.get("work_id") or "")
        if not wid:
            continue
        old = conn.execute(
            "SELECT likes, comments FROM works WHERE platform=? AND work_id=?",
            (platform, wid),
        ).fetchone()
        conn.execute(
            """INSERT INTO works(platform, work_id, title, cover, url, publish_time, publish_ts,
               likes, comments, collects, views, shares, updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(platform, work_id) DO UPDATE SET
               title=excluded.title, cover=excluded.cover, url=excluded.url,
               publish_time=excluded.publish_time, publish_ts=excluded.publish_ts,
               likes=excluded.likes, comments=excluded.comments, collects=excluded.collects,
               views=excluded.views, shares=excluded.shares, updated_at=excluded.updated_at""",
            (
                platform,
                wid,
                w.get("title", ""),
                w.get("cover", ""),
                w.get("url", ""),
                w.get("publish_time", ""),
                w.get("publish_ts", 0),
                int(w.get("likes") or 0),
                int(w.get("comments") or 0),
                int(w.get("collects") or 0),
                int(w.get("views") or 0),
                int(w.get("shares") or 0),
                ts,
            ),
        )
    conn.commit()


def upsert_daily(platform, date, likes_inc=None, comments_inc=None, views_inc=None,
                 likes_total=None, comments_total=None, source="official"):
    conn = get_conn()
    conn.execute(
        """INSERT INTO daily_metrics(platform, date, likes_inc, comments_inc, views_inc,
           likes_total, comments_total, source, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?)
           ON CONFLICT(platform, date) DO UPDATE SET
           likes_inc=COALESCE(excluded.likes_inc, daily_metrics.likes_inc),
           comments_inc=COALESCE(excluded.comments_inc, daily_metrics.comments_inc),
           views_inc=COALESCE(excluded.views_inc, daily_metrics.views_inc),
           likes_total=COALESCE(excluded.likes_total, daily_metrics.likes_total),
           comments_total=COALESCE(excluded.comments_total, daily_metrics.comments_total),
           source=excluded.source, updated_at=excluded.updated_at""",
        (platform, date, likes_inc, comments_inc, views_inc, likes_total, comments_total, source, now_str()),
    )
    conn.commit()


def record_snapshot_totals(platform, total_likes, total_comments, total_views=0):
    today = today_str()
    yest = date_offset(-1)
    conn = get_conn()
    yrow = conn.execute(
        "SELECT likes_total, comments_total FROM daily_metrics WHERE platform=? AND date=?",
        (platform, yest),
    ).fetchone()
    trow = conn.execute(
        "SELECT likes_inc, comments_inc FROM daily_metrics WHERE platform=? AND date=?",
        (platform, today),
    ).fetchone()
    if yrow and yrow["likes_total"] is not None:
        l_inc = max(0, int(total_likes) - int(yrow["likes_total"]))
        c_inc = max(0, int(total_comments) - int(yrow["comments_total"]))
    elif trow and trow["likes_inc"] is not None:
        l_inc, c_inc = trow["likes_inc"], trow["comments_inc"]
    else:
        l_inc, c_inc = None, None
    upsert_daily(platform, today, likes_inc=l_inc, comments_inc=c_inc,
                 likes_total=int(total_likes), comments_total=int(total_comments), source="snapshot")


def upsert_comments(platform, items):
    conn = get_conn()
    ts = now_str()
    count = 0
    for c in items:
        cid = str(c.get("comment_id") or "")
        if not cid:
            continue
        ct = int(c.get("create_time") or 0)
        cdate = datetime.fromtimestamp(ct / 1000.0, tz=TZ).strftime("%Y-%m-%d %H:%M") if ct > 10**11 else (
            datetime.fromtimestamp(ct, tz=TZ).strftime("%Y-%m-%d %H:%M") if ct else ""
        )
        conn.execute(
            """INSERT INTO comments(platform, comment_id, work_id, work_title, author, avatar,
               content, like_count, create_time, create_date, is_author, replied, url, fetched_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(platform, comment_id) DO UPDATE SET
               content=excluded.content, like_count=excluded.like_count, replied=excluded.replied,
               work_title=excluded.work_title, fetched_at=excluded.fetched_at""",
            (
                platform, cid, str(c.get("work_id") or ""), c.get("work_title", ""),
                c.get("author", ""), c.get("avatar", ""), c.get("content", ""),
                int(c.get("like_count") or 0), ct, cdate, int(c.get("is_author") or 0),
                int(c.get("replied") or 0), c.get("url", ""), ts,
            ),
        )
        count += 1
    conn.commit()
    return count


def set_platform_state(platform, account_name=None, logged_in=False, status_msg="", metrics=None, synced=True):
    conn = get_conn()
    ts = now_str()
    old = conn.execute("SELECT * FROM platform_state WHERE platform=?", (platform,)).fetchone()
    old_metrics = {}
    if old and old["metrics_json"]:
        try:
            old_metrics = json.loads(old["metrics_json"])
        except Exception:
            pass
    if metrics:
        old_metrics.update(metrics)
    conn.execute(
        """INSERT INTO platform_state(platform, account_name, logged_in, last_sync, status_msg, metrics_json, updated_at)
           VALUES(?,?,?,?,?,?,?)
           ON CONFLICT(platform) DO UPDATE SET
           account_name=COALESCE(excluded.account_name, platform_state.account_name),
           logged_in=COALESCE(excluded.logged_in, platform_state.logged_in),
           last_sync=excluded.last_sync,
           status_msg=excluded.status_msg,
           metrics_json=excluded.metrics_json,
           updated_at=excluded.updated_at""",
        (
            platform,
            account_name if account_name is not None else (old["account_name"] if old else ""),
            None if logged_in is None else (1 if logged_in else 0),
            ts if synced else (old["last_sync"] if old else None),
            status_msg,
            json.dumps(old_metrics, ensure_ascii=False),
            ts,
        ),
    )
    conn.commit()


def get_dashboard(days=30, platform="all", comment_limit=500, work_limit=1000):
    conn = get_conn()
    since = date_offset(-(int(days) - 1))
    platforms = ["douyin", "bilibili", "xiaohongshu"] if platform == "all" else [platform]

    states = {}
    for r in conn.execute("SELECT * FROM platform_state").fetchall():
        m = {}
        try:
            m = json.loads(r["metrics_json"] or "{}")
        except Exception:
            pass
        states[r["platform"]] = {
            "platform": r["platform"],
            "account_name": r["account_name"] or "",
            "logged_in": bool(r["logged_in"]),
            "last_sync": r["last_sync"],
            "status_msg": r["status_msg"] or "",
            "metrics": m,
        }

    works = []
    q = "SELECT * FROM works"
    params = []
    if platform != "all":
        q += " WHERE platform=?"
        params.append(platform)
    q += " ORDER BY publish_ts DESC, likes DESC LIMIT ?"
    params.append(int(work_limit))
    for r in conn.execute(q, params).fetchall():
        d = dict(r)
        cc = conn.execute(
            "SELECT COUNT(*) AS n FROM comments WHERE platform=? AND work_id=?",
            (d["platform"], d["work_id"]),
        ).fetchone()["n"]
        d["fetched_comments"] = cc
        works.append(d)

    totals = {}
    for p in ["douyin", "bilibili", "xiaohongshu"]:
        row = conn.execute(
            "SELECT COALESCE(SUM(likes),0) AS l, COALESCE(SUM(comments),0) AS c, COALESCE(SUM(collects),0) AS col, COALESCE(SUM(views),0) AS v, COUNT(*) AS n FROM works WHERE platform=?",
            (p,),
        ).fetchone()
        totals[p] = {"likes": row["l"], "comments": row["c"], "collects": row["col"], "views": row["v"], "works_count": row["n"]}

    daily = {p: {} for p in ["douyin", "bilibili", "xiaohongshu"]}
    q = "SELECT * FROM daily_metrics WHERE date >= ?"
    params = [since]
    if platform != "all":
        q += " AND platform=?"
        params.append(platform)
    for r in conn.execute(q, params).fetchall():
        daily.setdefault(r["platform"], {})[r["date"]] = {
            "date": r["date"],
            "likes_inc": r["likes_inc"],
            "comments_inc": r["comments_inc"],
            "views_inc": r["views_inc"],
            "source": r["source"],
        }

    series = []
    start_dt = datetime.now(TZ) - timedelta(days=int(days) - 1)
    for i in range(int(days)):
        ds = (start_dt + timedelta(days=i)).strftime("%Y-%m-%d")
        item = {"date": ds}
        for p in ["douyin", "bilibili", "xiaohongshu"]:
            rec = daily.get(p, {}).get(ds)
            item[p + "_like"] = rec["likes_inc"] if rec and rec["likes_inc"] is not None else None
            item[p + "_comment"] = rec["comments_inc"] if rec and rec["comments_inc"] is not None else None
        series.append(item)

    cq = "SELECT * FROM comments"
    cparams = []
    if platform != "all":
        cq += " WHERE platform=?"
        cparams.append(platform)
    cq += " ORDER BY create_time DESC, fetched_at DESC LIMIT ?"
    cparams.append(int(comment_limit))
    comments = [dict(r) for r in conn.execute(cq, cparams).fetchall()]

    comment_stats = {}
    for p in ["douyin", "bilibili", "xiaohongshu"]:
        row = conn.execute(
            "SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN replied=0 AND is_author=0 THEN 1 ELSE 0 END),0) AS unreplied FROM comments WHERE platform=?",
            (p,),
        ).fetchone()
        comment_stats[p] = {"total": row["total"], "unreplied": (row["unreplied"] if p == "xiaohongshu" else 0)}

    return {
        "now": now_str(),
        "today": today_str(),
        "yesterday": date_offset(-1),
        "days": int(days),
        "platform_filter": platform,
        "platforms": states,
        "work_totals": totals,
        "series": series,
        "works": works,
        "comments": comments,
        "comment_stats": comment_stats,
        "settings": get_settings(),
    }
