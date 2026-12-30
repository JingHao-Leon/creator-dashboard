import csv
import io
import json
import os
import threading
import time
import traceback
import urllib.parse
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import db
from collectors import collect_bili, collect_douyin, collect_xhs, fetch_xhs_comments_via_pages, wb, wb_call_on_tab

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
PORT = int(os.environ.get("DASHBOARD_PORT", "18765"))
HOST = "127.0.0.1"

sync_lock = threading.Lock()
sync_state = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "logs": [],
    "results": [],
}


def slog(msg):
    line = f"[{datetime.now(db.TZ).strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    sync_state["logs"].append(line)
    if len(sync_state["logs"]) > 200:
        sync_state["logs"] = sync_state["logs"][-200:]


def trigger_async_publish():
    if os.environ.get("DASHBOARD_AUTO_PUBLISH", "1") != "1":
        return
    import export_public
    if not export_public.is_remote_enabled():
        return
    def _run():
        try:
            import export_public
            ok, msg = export_public.publish()
            print(f"[{db.now_str()}] 公网快照发布: ok={ok} {msg}", flush=True)
        except Exception as e:
            print(f"[{db.now_str()}] 公网快照发布异常: {e}", flush=True)
    threading.Thread(target=_run, daemon=True).start()


def run_sync(platforms, fetch_comments=None, max_pages=None):
    if sync_lock.locked():
        return False
    with sync_lock:
        sync_state["running"] = True
        sync_state["started_at"] = db.now_str()
        sync_state["finished_at"] = None
        sync_state["logs"] = []
        sync_state["results"] = []
        try:
            s = db.get_settings()
            fc = (s.get("auto_fetch_comments") == "1") if fetch_comments is None else bool(fetch_comments)
            mp = int(max_pages or s.get("xhs_max_pages") or 35)
            cnc = int(s.get("comment_notes_count") or 8)
            for p in platforms:
                try:
                    if p == "bilibili":
                        r = collect_bili(log=slog)
                    elif p == "xiaohongshu":
                        r = collect_xhs(max_pages=mp, auto_fetch_comments=fc, comment_notes_count=cnc, log=slog)
                    elif p == "douyin":
                        r = collect_douyin(log=slog)
                    else:
                        continue
                    sync_state["results"].append(r)
                except Exception as e:
                    slog(f"{p} 同步异常: {e}")
                    traceback.print_exc()
                    sync_state["results"].append({"platform": p, "ok": False, "message": str(e)})
        finally:
            sync_state["running"] = False
            sync_state["finished_at"] = db.now_str()
            slog("本轮同步结束")
            trigger_async_publish()
    return True


def run_fetch_more_xhs_comments(count=30):
    if sync_lock.locked():
        return False
    with sync_lock:
        sync_state["running"] = True
        sync_state["started_at"] = db.now_str()
        sync_state["finished_at"] = None
        sync_state["logs"] = []
        sync_state["results"] = []
        try:
            conn = db.get_conn()
            rows = conn.execute(
                "SELECT work_id, title, comments, url FROM works WHERE platform='xiaohongshu' AND comments > 0 ORDER BY publish_ts DESC LIMIT ?",
                (int(count),),
            ).fetchall()
            candidates = [{"work_id": r["work_id"], "title": r["title"], "comments": r["comments"], "url": r["url"]} for r in rows]
            slog(f"开始补抓 {len(candidates)} 篇小红书笔记的评论...")
            res = fetch_xhs_comments_via_pages(candidates, max_notes=len(candidates), log=slog)
            slog(f"补抓完成: {res}")
            sync_state["results"].append({"platform": "xiaohongshu", "ok": True, "message": f"补抓 {res['notes']} 篇笔记、{res['comments']} 条评论", "detail": res})
        except Exception as e:
            slog("补抓评论失败: " + str(e))
        finally:
            sync_state["running"] = False
            sync_state["finished_at"] = db.now_str()
            trigger_async_publish()
    return True


def open_login_page(platform):
    urls = {
        "douyin": "https://creator.douyin.com/creator-micro/content/manage",
        "xiaohongshu": "https://creator.xiaohongshu.com/",
        "bilibili": "https://member.bilibili.com/platform/home",
    }
    url = urls.get(platform)
    if not url:
        return {"ok": False, "message": "未知平台"}
    domains = {"douyin": "creator.douyin.com", "xiaohongshu": "creator.xiaohongshu.com", "bilibili": "member.bilibili.com"}
    dom = domains[platform]
    from collectors import find_tab
    tid = find_tab(dom)
    if tid:
        wb_call_on_tab(tid, "navigate", {"url": url}, timeout=40)
    else:
        r = wb("navigate", {"url": url, "newTab": True, "group_title": "社媒数据工作台"}, timeout=40)
        tid = r.get("tabId")
    if tid:
        try:
            wb_call_on_tab(tid, "cdp", {"method": "Page.bringToFront", "params": {}}, timeout=10)
        except Exception:
            pass
    return {"ok": True, "message": "已在 Chrome 中打开/切换到登录页面，登录完成后回到工作台点击「同步」即可", "tabId": tid}


def scheduler_loop():
    time.sleep(20)
    while True:
        try:
            s = db.get_settings()
            if s.get("auto_sync_enabled") == "1":
                hm = datetime.now(db.TZ).strftime("%H:%M")
                target = s.get("auto_sync_time") or "09:00"
                today = db.today_str()
                if hm >= target and s.get("last_auto_sync_date") != today and not sync_lock.locked():
                    db.set_settings({"last_auto_sync_date": today})
                    print(f"[{db.now_str()}] 触发每日自动同步", flush=True)
                    run_sync(["bilibili", "xiaohongshu", "douyin"])
        except Exception as e:
            print("调度器异常:", e, flush=True)
        time.sleep(30)



NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def get_doctor_report():
    import platform as py_platform
    import urllib.error
    report = {
        "python_version": py_platform.python_version(),
        "webbridge": {"ok": False, "extension_connected": False, "message": ""},
        "platforms": {},
    }
    # 1. Check WebBridge status via direct connection (bypass proxy)
    try:
        with NO_PROXY_OPENER.open("http://127.0.0.1:10086/status", timeout=5) as r:
            st = json.loads(r.read().decode("utf-8"))
        ext = bool(st.get("extension_connected"))
        report["webbridge"]["ok"] = bool(st.get("running")) and ext
        report["webbridge"]["extension_connected"] = ext
        report["webbridge"]["message"] = "WebBridge 运行中且浏览器扩展已连接" if report["webbridge"]["ok"] else "WebBridge 进程在运行，但 Chrome 扩展未连接（请打开 Chrome 并检查 Kimi WebBridge 扩展是否启用）"
    except Exception as e:
        report["webbridge"]["message"] = f"未连接到 Kimi WebBridge (127.0.0.1:10086)：{str(e)[:80]}。请确认已安装并启动 Kimi WebBridge 服务及 Chrome 扩展。"

    # 2. Check login cookies in Chrome via CDP
    cookie_flags = {"douyin": False, "xiaohongshu": False, "bilibili": False}
    if report["webbridge"]["ok"]:
        from collectors import find_tab, wb, wb_call_on_tab
        tid = None
        created = False
        try:
            # Try CDP on any existing page tab via attach-free session handling
            tabs_r = wb("list_browser_tabs", {}, timeout=10)
            for t in (tabs_r.get("tabs") or []):
                if str(t.get("url", "")).startswith("http"):
                    tid = t.get("tabId")
                    break
            if tid:
                d = wb_call_on_tab(tid, "cdp", {"method": "Network.getAllCookies", "params": {}}, timeout=15)
                cks = d.get("cookies") or []
                names = set()
                for c in cks:
                    dom = c.get("domain") or ""
                    nm = c.get("name") or ""
                    if "bilibili.com" in dom and nm == "SESSDATA":
                        cookie_flags["bilibili"] = True
                    if "xiaohongshu.com" in dom and nm in ("web_session", "customer-sso-sid", "galaxy_creator_session_id"):
                        cookie_flags["xiaohongshu"] = True
                    if "douyin.com" in dom and nm in ("sessionid", "sessionid_ss"):
                        cookie_flags["douyin"] = True
        except Exception as e:
            report["webbridge"]["message"] += f"（读取 Cookie 状态异常：{str(e)[:60]}）"

    conn = db.get_conn()
    names_map = {"douyin": "抖音创作者中心", "xiaohongshu": "小红书创作者中心", "bilibili": "B站创作中心"}
    login_urls = {
        "douyin": "https://creator.douyin.com/creator-micro/content/manage",
        "xiaohongshu": "https://creator.xiaohongshu.com/",
        "bilibili": "https://member.bilibili.com/platform/home",
    }
    for p in ("douyin", "xiaohongshu", "bilibili"):
        row = conn.execute("SELECT logged_in, last_sync, account_name FROM platform_state WHERE platform=?", (p,)).fetchone()
        report["platforms"][p] = {
            "name": names_map[p],
            "cookie_logged_in": cookie_flags[p],
            "synced_logged_in": bool(row["logged_in"]) if row else False,
            "account_name": row["account_name"] if row else "",
            "last_sync": row["last_sync"] if row else None,
            "login_url": login_urls[p],
        }
    return report

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def _send_json(self, obj, status=200):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)
        try:
            if path == "/api/dashboard":
                days = int((qs.get("days") or ["30"])[0])
                platform = (qs.get("platform") or ["all"])[0]
                data = db.get_dashboard(days=days, platform=platform)
                self._send_json(data)
            elif path == "/api/doctor":
                self._send_json(get_doctor_report())
            elif path == "/api/sync/status":
                self._send_json(sync_state)
            elif path == "/api/export.csv":
                conn = db.get_conn()
                rows = conn.execute("SELECT * FROM daily_metrics ORDER BY date DESC, platform").fetchall()
                buf = io.StringIO()
                w = csv.writer(buf)
                w.writerow(["日期", "平台", "新增点赞", "新增评论", "新增播放", "累计点赞快照", "累计评论快照", "来源", "更新时间"])
                names = {"bilibili": "B站", "xiaohongshu": "小红书", "douyin": "抖音"}
                for r in rows:
                    w.writerow([r["date"], names.get(r["platform"], r["platform"]), r["likes_inc"], r["comments_inc"], r["views_inc"], r["likes_total"], r["comments_total"], r["source"], r["updated_at"]])
                content = buf.getvalue().encode("utf-8-sig")
                self.send_response(200)
                self.send_header("Content-Type", "text/csv; charset=utf-8")
                self.send_header("Content-Disposition", 'attachment; filename="social-daily-metrics.csv"')
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
            elif path in ("/", "/index.html"):
                self._serve_file(os.path.join(STATIC_DIR, "index.html"), "text/html; charset=utf-8")
            elif path in ("/app.js", "/style.css"):
                ct = "application/javascript; charset=utf-8" if path.endswith(".js") else "text/css; charset=utf-8"
                self._serve_file(os.path.join(STATIC_DIR, path.lstrip("/")), ct)
            else:
                self._send_json({"ok": False, "message": "Not found"}, status=404)
        except Exception as e:
            self._send_json({"ok": False, "message": str(e)}, status=500)

    def _serve_file(self, full, ctype):
        if not os.path.isfile(full):
            self.send_response(404)
            self.end_headers()
            return
        with open(full, "rb") as f:
            content = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self._read_body()
        try:
            if path == "/api/sync":
                target = body.get("platform", "all")
                platforms = ["bilibili", "xiaohongshu", "douyin"] if target == "all" else [target]
                fc = body.get("fetch_comments")
                if sync_lock.locked():
                    self._send_json({"ok": False, "already_running": True, "message": "已有同步任务正在运行"}, status=409)
                    return
                t = threading.Thread(target=run_sync, args=(platforms, fc, body.get("max_pages")), daemon=True)
                t.start()
                self._send_json({"ok": True, "started": True})
            elif path == "/api/comments/fetch_more":
                if sync_lock.locked():
                    self._send_json({"ok": False, "already_running": True, "message": "已有同步任务正在运行"}, status=409)
                    return
                count = int(body.get("count") or 25)
                t = threading.Thread(target=run_fetch_more_xhs_comments, args=(count,), daemon=True)
                t.start()
                self._send_json({"ok": True, "started": True})
            elif path == "/api/login":
                r = open_login_page(body.get("platform", "douyin"))
                self._send_json(r)
            elif path == "/api/publish":
                trigger_async_publish()
                self._send_json({"ok": True, "started": True})
            elif path == "/api/settings":
                allowed = ["auto_sync_enabled", "auto_sync_time", "xhs_max_pages", "auto_fetch_comments", "comment_notes_count"]
                updates = {k: body[k] for k in allowed if k in body}
                db.set_settings(updates)
                self._send_json({"ok": True, "settings": db.get_settings()})
            elif path == "/api/manual":
                p = body.get("platform")
                d = body.get("date") or db.today_str()
                if p not in ("bilibili", "xiaohongshu", "douyin"):
                    self._send_json({"ok": False, "message": "平台不正确"}, status=400)
                    return
                li = body.get("likes_inc")
                ci = body.get("comments_inc")
                db.upsert_daily(p, d, likes_inc=None if li in ("", None) else int(li),
                                comments_inc=None if ci in ("", None) else int(ci), source="manual")
                self._send_json({"ok": True, "message": f"已保存 {p} {d} 的手动数据"})
            else:
                self._send_json({"ok": False, "message": "Not found"}, status=404)
        except Exception as e:
            self._send_json({"ok": False, "message": str(e)}, status=500)


def _probe_existing(port):
    try:
        with NO_PROXY_OPENER.open(f"http://{HOST}:{port}/api/dashboard?days=7", timeout=2) as r:
            j = json.loads(r.read().decode("utf-8"))
            return isinstance(j, dict) and "work_totals" in j
    except Exception:
        return False


def _pick_port(preferred):
    import socket
    for p in range(preferred, preferred + 30):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind((HOST, p))
                return p
            except OSError:
                continue
    raise RuntimeError("未找到可用本地端口")


def main():
    db.init_db()
    if _probe_existing(PORT):
        print(f"工作台服务已在运行: http://{HOST}:{PORT} ，直接为您打开页面", flush=True)
        import webbrowser
        webbrowser.open(f"http://{HOST}:{PORT}")
        return
    actual_port = _pick_port(PORT)
    t = threading.Thread(target=scheduler_loop, daemon=True)
    t.start()
    server = ThreadingHTTPServer((HOST, actual_port), Handler)
    print(f"社媒数据工作台已启动: http://{HOST}:{actual_port}", flush=True)
    if os.environ.get("DASHBOARD_OPEN") == "1":
        import webbrowser
        threading.Timer(1.0, lambda: webbrowser.open(f"http://{HOST}:{actual_port}")).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
