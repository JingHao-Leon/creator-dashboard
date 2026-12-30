import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

from db import TZ, date_offset, ms_to_date, now_str, record_snapshot_totals, upsert_comments, upsert_daily, upsert_works, set_platform_state

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
BILI_COOKIE_FILE = os.path.join(DATA_DIR, "bili_cookie.txt")
WB_URL = "http://127.0.0.1:10086/command"
WB_SESSION = "cd-main-" + str(int(time.time()))
WB_SESSION_SEQ = 0
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class NeedLoginError(Exception):
    pass


def _wb_raw(action, args, session, timeout):
    payload = {"action": action, "args": args or {}, "session": session}
    req = urllib.request.Request(
        WB_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    with NO_PROXY_OPENER.open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _fresh_session():
    global WB_SESSION, WB_SESSION_SEQ
    WB_SESSION_SEQ += 1
    WB_SESSION = f"cd-sess-{int(time.time())}-{WB_SESSION_SEQ}"
    return WB_SESSION


def wb(action, args=None, timeout=60):
    global WB_SESSION
    try:
        data = _wb_raw(action, args, WB_SESSION, timeout)
        if data.get("ok"):
            return data.get("data")
        err = json.dumps(data, ensure_ascii=False)
        err_code = "wb_fail"
    except urllib.error.HTTPError as e:
        err = f"HTTP {e.code}"
        err_code = e.code
    except Exception as e:
        raise RuntimeError(f"WebBridge {action} 网络错误: {e}")

    # Recover from broken session (502 / stale tab binding) by switching to a fresh session and attaching tab if needed
    if err_code in (502, 404) or "No tab with given id" in err:
        last_err = err
        for _ in range(2):
            sess = _fresh_session()
            args = dict(args or {})
            tid = args.get("tabId")
            if tid:
                try:
                    _wb_raw("attach_tab", {"tabId": tid}, sess, min(timeout, 15))
                except Exception as ae:
                    last_err = str(ae)
                    if "No tab with given id" in str(ae):
                        raise RuntimeError(f"标签页已关闭 (tabId={tid})")
                    continue
            try:
                d2 = _wb_raw(action, args, sess, timeout)
                if d2.get("ok"):
                    return d2.get("data")
                last_err = json.dumps(d2, ensure_ascii=False)
            except Exception as e2:
                last_err = str(e2)
        raise RuntimeError(f"WebBridge {action} 失败: {last_err[:250]}")

    raise RuntimeError(f"WebBridge {action} 失败: {err[:250]}")


def wb_call_on_tab(tab_id, action, args=None, timeout=60):
    args = dict(args or {})
    args["tabId"] = tab_id
    return wb(action, args, timeout=timeout)


def list_all_tabs():
    try:
        r = wb("list_browser_tabs", {}, timeout=15)
        return r.get("tabs") or []
    except Exception:
        return []


def find_tab(url_substr):
    for t in list_all_tabs():
        if url_substr in (t.get("url") or ""):
            return t.get("tabId")
    return None


def get_or_open_tab(url_substr, open_url, group="社媒数据工作台"):
    tid = find_tab(url_substr)
    if tid:
        return tid, False
    r = wb("navigate", {"url": open_url, "newTab": True, "group_title": group}, timeout=40)
    return r.get("tabId"), True


def parse_json_body(raw):
    if raw is None:
        return None
    if isinstance(raw, (dict, list)):
        return raw
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except Exception:
            return None
    return None


# ---------------- Bilibili ----------------

def get_bili_cookie_from_browser():
    tab = find_tab("bilibili.com")
    created = False
    if not tab:
        try:
            r = wb("navigate", {"url": "https://www.bilibili.com/", "newTab": True, "group_title": "社媒数据工作台"}, timeout=30)
            tab = r.get("tabId")
            created = True
            time.sleep(2)
        except Exception:
            return None
    try:
        d = wb_call_on_tab(tab, "cdp", {"method": "Network.getAllCookies", "params": {}}, timeout=20)
        cookies = [c for c in (d.get("cookies") or []) if "bilibili.com" in c.get("domain", "")]
        if not any(c["name"] == "SESSDATA" for c in cookies):
            return None
        s = "; ".join(f"{c['name']}={c['value']}" for c in cookies)
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(BILI_COOKIE_FILE, "w") as f:
            f.write(s)
        os.chmod(BILI_COOKIE_FILE, 0o600)
        return s
    except Exception:
        return None
    finally:
        if created and tab:
            try:
                wb("close_tab", {"tabId": tab}, timeout=10)
            except Exception:
                pass


def get_bili_cookie():
    c = get_bili_cookie_from_browser()
    if c:
        return c
    if os.path.exists(BILI_COOKIE_FILE):
        with open(BILI_COOKIE_FILE) as f:
            return f.read().strip()
    return None


def bili_get(url, cookie, referer="https://member.bilibili.com/"):
    req = urllib.request.Request(url, headers={"Cookie": cookie or "", "User-Agent": UA, "Referer": referer})
    with NO_PROXY_OPENER.open(req, timeout=25) as r:
        return json.loads(r.read().decode("utf-8"))


def parse_bili_comments_payload(j, default_work=None):
    data = (j or {}).get("data") or {}
    raw_list = data.get("list") or data.get("replies") or []
    out = []
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        c = item.get("comment") if isinstance(item.get("comment"), dict) else item
        member = c.get("member") or {}
        content = c.get("content") if isinstance(c.get("content"), dict) else {}
        msg = content.get("message") or c.get("message") or ""
        if isinstance(msg, dict):
            msg = msg.get("message") or ""
        vid = item.get("video") if isinstance(item.get("video"), dict) else {}
        aid = str(c.get("oid") or vid.get("aid") or (default_work or {}).get("aid") or "")
        bvid = vid.get("bvid") or (default_work or {}).get("bvid") or ""
        title = vid.get("title") or (default_work or {}).get("title") or ""
        uname = member.get("uname") or c.get("uname") or "用户"
        mid = member.get("mid") or ""
        url = f"https://www.bilibili.com/video/{bvid}" if bvid else ""
        out.append({
            "comment_id": str(c.get("id") or c.get("rpid") or ""),
            "work_id": bvid or aid,
            "work_title": title,
            "author": uname,
            "avatar": member.get("avatar") or "",
            "content": msg,
            "like_count": c.get("like") or 0,
            "create_time": int(c.get("ctime") or 0),
            "is_author": 0,
            "replied": 0,
            "url": url,
        })
        for sub in (content.get("replies") or c.get("replies") or []):
            if isinstance(sub, dict):
                sc = sub
                smem = sc.get("member") or {}
                scont = sc.get("content") if isinstance(sc.get("content"), dict) else {}
                out.append({
                    "comment_id": str(sc.get("id") or sc.get("rpid") or ""),
                    "work_id": bvid or aid,
                    "work_title": title,
                    "author": smem.get("uname") or "用户",
                    "avatar": smem.get("avatar") or "",
                    "content": scont.get("message") or "",
                    "like_count": sc.get("like") or 0,
                    "create_time": int(sc.get("ctime") or 0),
                    "is_author": 0,
                    "replied": 0,
                    "url": url,
                })
    return out


def collect_bili(log=print):
    cookie = get_bili_cookie()
    if not cookie:
        set_platform_state("bilibili", logged_in=False, status_msg="未获取到B站登录Cookie，请在Chrome登录B站后重试", synced=False)
        return {"platform": "bilibili", "ok": False, "logged_in": False, "message": "未获取到B站登录Cookie"}
    works = []
    pn = 1
    try:
        while pn <= 20:
            j = bili_get(f"https://member.bilibili.com/x/web/archives?status=pubed&pn={pn}&ps=30", cookie)
            if j.get("code") != 0:
                if j.get("code") == -101:
                    cookie2 = get_bili_cookie_from_browser()
                    if cookie2:
                        cookie = cookie2
                        continue
                    raise NeedLoginError("B站Cookie已失效，请重新登录")
                raise RuntimeError(f"B站作品接口返回 code={j.get('code')} {j.get('message')}")
            data = j.get("data") or {}
            arcs = data.get("arc_audits") or []
            for item in arcs:
                a = item.get("Archive") or {}
                s = item.get("stat") or {}
                aid = a.get("aid")
                bvid = a.get("bvid") or ""
                ts = int(a.get("ptime") or a.get("ctime") or a.get("online_time") or 0)
                works.append({
                    "work_id": bvid or str(aid),
                    "aid": aid,
                    "bvid": bvid,
                    "title": a.get("title") or "",
                    "cover": (a.get("cover") or "").replace("http://", "https://"),
                    "url": f"https://www.bilibili.com/video/{bvid}" if bvid else "",
                    "publish_ts": ts,
                    "publish_time": datetime.fromtimestamp(ts, tz=TZ).strftime("%Y-%m-%d %H:%M") if ts else "",
                    "likes": int(s.get("like") or 0),
                    "comments": int(s.get("reply") or 0),
                    "collects": int(s.get("favorite") or 0),
                    "views": int(s.get("view") or s.get("vv") or 0),
                    "shares": int(s.get("share") or 0),
                })
            pubed = (data.get("class") or {}).get("pubed") or 0
            if not arcs or len(arcs) < 30 or (pubed and len(works) >= pubed):
                break
            pn += 1

        metrics = {}
        account_name = ""
        try:
            home = bili_get("https://member.bilibili.com/x/web/index/v2/home", cookie)
            modules = (home.get("data") or {}).get("modules") or []
            for m in modules:
                if not isinstance(m, dict):
                    continue
                md = m.get("data") if isinstance(m.get("data"), dict) else {}
                vd = md.get("video") if isinstance(md.get("video"), dict) else {}
                for metric in (vd.get("metrics") or []):
                    if not isinstance(metric, dict):
                        continue
                    k = metric.get("key")
                    metrics["m30_" + k] = metric.get("total")
                    metrics["m30_" + k + "_incr"] = metric.get("incr")
        except Exception as e:
            log("B站首页概览读取跳过: " + str(e))

        # UP主收到的评论汇总 + 各作品评论补充
        comment_items = []
        try:
            ful = bili_get("https://api.bilibili.com/x/v2/reply/up/fulllist?order=1&ps=30", cookie, referer="https://message.bilibili.com/")
            comment_items.extend(parse_bili_comments_payload(ful))
        except Exception as e:
            log("B站评论汇总读取跳过: " + str(e))

        seen_ids = {c["comment_id"] for c in comment_items}
        works_with_comments = [w for w in works if w["comments"] > 0][:25]
        for w in works_with_comments:
            try:
                aid = w["aid"]
                rj = bili_get(f"https://api.bilibili.com/x/v2/reply?type=1&oid={aid}&ps=20&sort=2", cookie, referer=w["url"])
                for c in parse_bili_comments_payload(rj, default_work=w):
                    if c["comment_id"] not in seen_ids:
                        seen_ids.add(c["comment_id"])
                        comment_items.append(c)
            except Exception as e:
                log(f"B站作品 {w['work_id']} 评论读取跳过: {e}")

        try:
            nav = bili_get("https://api.bilibili.com/x/web-interface/nav", cookie, referer="https://www.bilibili.com/")
            if (nav.get("data") or {}).get("isLogin"):
                account_name = nav["data"].get("uname") or ""
        except Exception:
            pass

        upsert_works("bilibili", works)
        total_likes = sum(w["likes"] for w in works)
        total_comments = sum(w["comments"] for w in works)
        total_views = sum(w["views"] for w in works)
        record_snapshot_totals("bilibili", total_likes, total_comments, total_views)
        upsert_comments("bilibili", comment_items)
        metrics["total_likes"] = total_likes
        metrics["total_comments"] = total_comments
        metrics["total_views"] = total_views
        metrics["works_count"] = len(works)
        msg = f"同步成功：{len(works)} 个稿件，{len(comment_items)} 条评论记录"
        set_platform_state("bilibili", account_name=account_name or None, logged_in=True, status_msg=msg, metrics=metrics, synced=True)
        log("B站 " + msg)
        return {"platform": "bilibili", "ok": True, "logged_in": True, "message": msg}
    except NeedLoginError as e:
        set_platform_state("bilibili", logged_in=False, status_msg=str(e), synced=False)
        return {"platform": "bilibili", "ok": False, "logged_in": False, "message": str(e)}
    except Exception as e:
        set_platform_state("bilibili", logged_in=None, status_msg="上次同步异常(已保留历史数据): " + str(e), synced=False)
        return {"platform": "bilibili", "ok": False, "logged_in": False, "message": str(e)}


# ---------------- Xiaohongshu ----------------

def _xhs_signed_fetch_js(path, method="GET", body=None):
    return f"""(async () => {{
      const path = {json.dumps(path)};
      const bodyVal = {json.dumps(body)};
      const method = {json.dumps(method)};
      const sig = (typeof window._webmsxyw === 'function') ? window._webmsxyw(path, bodyVal) : null;
      const headers = {{'accept': 'application/json, text/plain, */*'}};
      if (sig) {{ headers['x-s'] = sig['X-s']; headers['x-t'] = String(sig['X-t']); }}
      const opts = {{method, credentials: 'include', headers}};
      if (method !== 'GET' && bodyVal !== null && bodyVal !== undefined) {{
        headers['content-type'] = 'application/json';
        opts.body = JSON.stringify(bodyVal);
      }}
      const resp = await fetch(path, opts);
      const txt = await resp.text();
      try {{ return {{status: resp.status, json: JSON.parse(txt)}}; }}
      catch(e) {{ return {{status: resp.status, text: txt.slice(0, 300)}}; }}
    }})()"""


def xhs_eval_fetch(tab_id, path, method="GET", body=None):
    r = wb_call_on_tab(tab_id, "evaluate", {"code": _xhs_signed_fetch_js(path, method, body)}, timeout=60)
    return r.get("value")


def ensure_xhs_creator_tab(log=print):
    tid = find_tab("creator.xiaohongshu.com")
    if not tid:
        r = wb("navigate", {"url": "https://creator.xiaohongshu.com/new/note-manager", "newTab": True, "group_title": "社媒数据工作台"}, timeout=40)
        tid = r.get("tabId")
        time.sleep(6)
    # Make sure _webmsxyw exists; if on a page without it, go to note-manager
    for attempt in range(3):
        try:
            r = wb_call_on_tab(tid, "evaluate", {"code": "({url: location.href, hasFn: typeof window._webmsxyw === 'function'})"}, timeout=20)
            val = r.get("value") or {}
            if val.get("hasFn"):
                return tid
            wb_call_on_tab(tid, "navigate", {"url": "https://creator.xiaohongshu.com/new/note-manager"}, timeout=40)
            time.sleep(6)
        except Exception as e:
            log("小红书标签页准备重试: " + str(e))
            alive = any(t.get("tabId") == tid for t in list_all_tabs())
            if not alive:
                r = wb("navigate", {"url": "https://creator.xiaohongshu.com/new/note-manager", "newTab": True, "group_title": "社媒数据工作台"}, timeout=40)
                tid = r.get("tabId")
            time.sleep(3)
    return tid


def parse_xhs_note(n):
    nid = str(n.get("id") or "")
    xsec = n.get("xsec_token") or ""
    src = n.get("xsec_source") or "pc_creatormng"
    url = f"https://www.xiaohongshu.com/explore/{nid}?xsec_token={urllib.parse.quote(xsec)}&xsec_source={urllib.parse.quote(src)}" if xsec else ""
    imgs = n.get("images_list") or []
    cover = ""
    if imgs and isinstance(imgs[0], dict):
        cover = (imgs[0].get("url") or "").replace("http://", "https://")
    tstr = n.get("time") or ""
    ts = 0
    if tstr:
        try:
            ts = int(datetime.strptime(tstr[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=TZ).timestamp())
        except Exception:
            try:
                ts = int(datetime.strptime(tstr[:16], "%Y-%m-%d %H:%M").replace(tzinfo=TZ).timestamp())
            except Exception:
                pass
    if not ts and n.get("visible_time"):
        ts = int(n.get("visible_time"))
    return {
        "work_id": nid,
        "title": n.get("display_title") or n.get("title") or "（无标题笔记）",
        "cover": cover,
        "url": url,
        "publish_time": tstr[:16],
        "publish_ts": ts,
        "likes": int(n.get("likes") or 0),
        "comments": int(n.get("comments_count") or 0),
        "collects": int(n.get("collected_count") or 0),
        "views": int(n.get("view_count") or 0),
        "shares": int(n.get("shared_count") or 0),
        "_xsec": xsec,
        "_raw_url": url,
    }


def parse_xhs_comment_block(note, body):
    data = (body or {}).get("data") or {}
    raw_comments = data.get("comments") or []
    my_uid = (body.get("data") or {}).get("user_id") or ""
    out = []
    note_url = note.get("url") or ""

    def is_mine(c):
        tags = c.get("show_tags") or []
        uid = ((c.get("user_info") or {}).get("user_id")) or ""
        return ("is_author" in tags) or (my_uid and uid == my_uid)

    for c in raw_comments:
        if not isinstance(c, dict):
            continue
        uid = (c.get("user_info") or {})
        subs = c.get("sub_comments") or []
        replied = 1 if any(is_mine(sc) for sc in subs if isinstance(sc, dict)) else 0
        author_mine = 1 if is_mine(c) else 0
        if author_mine:
            replied = 1
        out.append({
            "comment_id": str(c.get("id") or ""),
            "work_id": note["work_id"],
            "work_title": note["title"],
            "author": uid.get("nickname") or "用户",
            "avatar": uid.get("image") or "",
            "content": c.get("content") or "",
            "like_count": int(c.get("like_count") or 0),
            "create_time": int(c.get("create_time") or 0),
            "is_author": author_mine,
            "replied": replied,
            "url": note_url,
        })
        for sc in subs:
            if not isinstance(sc, dict):
                continue
            su = (sc.get("user_info") or {})
            target_u = ((sc.get("target_comment") or {}).get("user_info") or {}).get("nickname") or ""
            scontent = sc.get("content") or ""
            prefix = f"回复 @{target_u}：" if target_u else ""
            smine = 1 if is_mine(sc) else 0
            out.append({
                "comment_id": str(sc.get("id") or ""),
                "work_id": note["work_id"],
                "work_title": note["title"],
                "author": su.get("nickname") or "用户",
                "avatar": su.get("image") or "",
                "content": prefix + scontent,
                "like_count": int(sc.get("like_count") or 0),
                "create_time": int(sc.get("create_time") or 0),
                "is_author": smine,
                "replied": 1 if smine else replied,
                "url": note_url,
            })
    return out


def fetch_xhs_comments_via_pages(candidates, max_notes=8, log=print):
    fetched_notes = 0
    total_comments = 0
    errors = []
    worker_tid = None
    try:
        r = wb("navigate", {"url": "https://www.xiaohongshu.com/explore", "newTab": True, "group_title": "社媒数据工作台-评论读取"}, timeout=40)
        worker_tid = r.get("tabId")
        time.sleep(3)
        for note in candidates[:max_notes]:
            if not note.get("url"):
                continue
            try:
                wb_call_on_tab(worker_tid, "network", {"cmd": "start"}, timeout=15)
                wb_call_on_tab(worker_tid, "navigate", {"url": note["url"]}, timeout=40)
                found_rid = None
                deadline = time.time() + 12
                while time.time() < deadline and not found_rid:
                    time.sleep(1.2)
                    net = wb_call_on_tab(worker_tid, "network", {"cmd": "list", "filter": "comment/page"}, timeout=20)
                    for req in net.get("requests") or []:
                        if req.get("method") != "OPTIONS" and req.get("status") == 200 and "comment/page" in req.get("url", ""):
                            found_rid = req.get("requestId")
                    if not found_rid:
                        # Try scrolling comment area a bit to trigger comment load
                        try:
                            wb_call_on_tab(worker_tid, "evaluate", {"code": "window.scrollTo(0, 400);"}, timeout=10)
                        except Exception:
                            pass
                if not found_rid:
                    errors.append(f"{note['title'][:12]}: 超时未捕获评论接口")
                    continue
                det = wb_call_on_tab(worker_tid, "network", {"cmd": "detail", "requestId": found_rid}, timeout=20)
                body = parse_json_body(det.get("body"))
                items = parse_xhs_comment_block(note, body)
                upsert_comments("xiaohongshu", items)
                fetched_notes += 1
                total_comments += len(items)
                try:
                    wb_call_on_tab(worker_tid, "network", {"cmd": "stop"}, timeout=10)
                except Exception:
                    pass
            except Exception as e:
                errors.append(f"{note['title'][:12]}: {str(e)[:80]}")
    finally:
        if worker_tid:
            try:
                wb("close_tab", {"tabId": worker_tid}, timeout=10)
            except Exception:
                pass
    return {"notes": fetched_notes, "comments": total_comments, "errors": errors}


def collect_xhs(max_pages=35, auto_fetch_comments=True, comment_notes_count=8, log=print):
    try:
        tid = ensure_xhs_creator_tab(log=log)
        log("小红书标签页就绪 (tabId=%s)，开始读取用户信息..." % tid)
        # Check user info for login & nickname
        info = xhs_eval_fetch(tid, "/api/galaxy/user/info")
        log("小红书用户信息读取完成，开始拉取笔记列表...")
        info_j = (info or {}).get("json") or {}
        user_data = info_j.get("data") or {}
        account_name = user_data.get("userName") or user_data.get("nickname") or user_data.get("user_name") or user_data.get("name") or ""
        # If nickname nested
        if not account_name and isinstance(user_data.get("user"), dict):
            account_name = user_data["user"].get("nickname") or ""

        all_notes = []
        pages_fetched = 0
        for batch_start in range(0, int(max_pages), 4):
            pages = list(range(batch_start, min(batch_start + 4, int(max_pages))))
            batch_js = f"""(async () => {{
              const out = [];
              for (const p of {json.dumps(pages)}) {{
                try {{
                  const ctrl = new AbortController();
                  const timer = setTimeout(() => ctrl.abort(), 8000);
                  const path = '/api/galaxy/v2/creator/note/user/posted?tab=0&page=' + p;
                  const sig = window._webmsxyw(path, undefined);
                  const resp = await fetch(path, {{credentials: 'include', signal: ctrl.signal, headers: {{'x-s': sig['X-s'], 'x-t': String(sig['X-t'])}}}});
                  const txt = await resp.text();
                  clearTimeout(timer);
                  let j = null;
                  try {{ j = JSON.parse(txt); }} catch(e) {{}}
                  out.push({{page: p, status: resp.status, code: j ? j.code : null, msg: j ? (j.msg || j.message) : 'parse_error', data: j && j.code === 0 ? j.data : null}});
                }} catch (e) {{
                  out.push({{page: p, status: 0, code: -999, msg: String(e), data: null}});
                }}
              }}
              return out;
            }})()"""
            r = wb_call_on_tab(tid, "evaluate", {"code": batch_js}, timeout=90)
            arr = r.get("value") or []
            stop = False
            for item in arr:
                if item.get("status") in (401, 403) or item.get("code") in (-100, 40001, 4100):
                    set_platform_state("xiaohongshu", logged_in=False, status_msg="小红书登录已失效，请在Chrome重新登录创作者中心", synced=False)
                    return {"platform": "xiaohongshu", "ok": False, "logged_in": False, "message": "小红书未登录"}
                d = item.get("data") or {}
                ns = d.get("notes") or []
                for raw in ns:
                    pn = parse_xhs_note(raw)
                    if pn["work_id"]:
                        all_notes.append(pn)
                if not item.get("code") == 0:
                    raise RuntimeError(f"小红书笔记接口异常 page={item.get('page')} code={item.get('code')} msg={item.get('msg')} status={item.get('status')}")
                pages_fetched += 1
                if len(ns) < 10:
                    stop = True
            if stop:
                break

        # Deduplicate by work_id (keep first which is pinned/newest)
        seen = set()
        uniq_notes = []
        for w in all_notes:
            if w["work_id"] not in seen:
                seen.add(w["work_id"])
                uniq_notes.append(w)

        # Account daily trend & summary
        dc = xhs_eval_fetch(tid, "/api/galaxy/v2/creator/datacenter/account/base")
        dc_j = (dc or {}).get("json") or {}
        metrics = {}
        if dc_j.get("code") == 0 and dc_j.get("data"):
            ddata = dc_j["data"]
            daily_map = {}
            for period_key, prefix in [("seven", "7d"), ("thirty", "30d")]:
                p = ddata.get(period_key) or {}
                for sk in ["like", "comment", "view", "collect", "share"]:
                    v = p.get(sk + "_count")
                    rate = p.get(sk + "_count_rate")
                    if v is not None:
                        metrics[f"{sk}_{prefix}"] = v
                    if rate is not None:
                        metrics[f"{sk}_{prefix}_rate"] = rate
                metrics[f"fans_{prefix}"] = p.get("rise_fans_count")
                metrics[f"publish_{prefix}"] = p.get("publish_note_num")
                for lkey, dkey in [("like_list", "like"), ("comment_list", "comment")]:
                    for entry in (p.get(lkey) or []):
                        dt = entry.get("date")
                        cnt = entry.get("count")
                        if dt is not None and cnt is not None:
                            ds = ms_to_date(int(dt))
                            rec = daily_map.setdefault(ds, {})
                            rec[dkey] = int(cnt)
            yest = date_offset(-1)
            metrics["yesterday_like"] = (daily_map.get(yest) or {}).get("like")
            metrics["yesterday_comment"] = (daily_map.get(yest) or {}).get("comment")
            today = date_offset(0)
            # Ensure we do not overwrite official historical days with None
            for ds, rec in daily_map.items():
                upsert_daily("xiaohongshu", ds, likes_inc=rec.get("like"), comments_inc=rec.get("comment"), source="official")

        upsert_works("xiaohongshu", [{k: v for k, v in w.items() if not k.startswith("_")} for w in uniq_notes])
        totals_l = sum(w["likes"] for w in uniq_notes)
        totals_c = sum(w["comments"] for w in uniq_notes)
        metrics["total_likes"] = totals_l
        metrics["total_comments"] = totals_c
        metrics["works_count"] = len(uniq_notes)

        comment_summary = None
        if auto_fetch_comments:
            # Prefer recent notes with comments, fill with top-commented notes
            with_c = [w for w in uniq_notes if w["comments"] > 0]
            recent_c = sorted(with_c, key=lambda x: (x["publish_ts"], x["comments"]), reverse=True)
            top_c = sorted(with_c, key=lambda x: x["comments"], reverse=True)
            chosen = []
            chosen_ids = set()
            for w in recent_c[:max(comment_notes_count // 2, 3)] + top_c:
                if w["work_id"] not in chosen_ids:
                    chosen_ids.add(w["work_id"])
                    chosen.append(w)
                if len(chosen) >= int(comment_notes_count):
                    break
            log(f"小红书开始抓取 {len(chosen)} 篇笔记的评论正文...")
            comment_summary = fetch_xhs_comments_via_pages(chosen, max_notes=int(comment_notes_count), log=log)
            log(f"小红书评论抓取完成: {comment_summary}")

        msg = f"同步成功：{len(uniq_notes)} 篇笔记（{pages_fetched}页），近7日赞 {metrics.get('like_7d', '-')} / 评 {metrics.get('comment_7d', '-')}"
        set_platform_state("xiaohongshu", account_name=account_name or None, logged_in=True, status_msg=msg, metrics=metrics, synced=True)
        log("小红书 " + msg)
        return {"platform": "xiaohongshu", "ok": True, "logged_in": True, "message": msg, "comment_summary": comment_summary}
    except Exception as e:
        set_platform_state("xiaohongshu", logged_in=None, status_msg="上次同步异常(已保留历史数据): " + str(e)[:200], synced=False)
        return {"platform": "xiaohongshu", "ok": False, "logged_in": False, "message": str(e)}


# ---------------- Douyin ----------------

def _deep_walk(obj, depth=0):
    if depth > 12:
        return
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            for x in _deep_walk(v, depth + 1):
                yield x
    elif isinstance(obj, list):
        for v in obj:
            for x in _deep_walk(v, depth + 1):
                yield x


def _pick_int(d, keys):
    for k in keys:
        if isinstance(d, dict) and k in d and d[k] is not None and not isinstance(d[k], (dict, list)):
            try:
                return int(float(d[k]))
            except Exception:
                pass
    return None


def extract_douyin_works_from_json(bodies):
    found = {}
    for body in bodies:
        for d in _deep_walk(body):
            st = d.get("statistics") if isinstance(d.get("statistics"), dict) else d.get("stats") if isinstance(d.get("stats"), dict) else d
            likes = _pick_int(st, ["digg_count", "diggCount", "like_count", "likeCount", "digg_cnt"])
            comments = _pick_int(st, ["comment_count", "commentCount", "comment_cnt"])
            wid = d.get("aweme_id") or d.get("awemeId") or d.get("item_id") or d.get("itemId") or d.get("id")
            if likes is not None and comments is not None and wid is not None and (d.get("desc") or d.get("title") or d.get("aweme_id") or d.get("item_id")):
                wid = str(wid)
                if not wid or wid == "0":
                    continue
                title = d.get("desc") or d.get("title") or d.get("caption") or ""
                create_t = d.get("create_time") or d.get("createTime") or d.get("createTimeStamp") or 0
                try:
                    create_t = int(create_t)
                except Exception:
                    create_t = 0
                if create_t > 10**12:
                    create_t = create_t // 1000
                cover = ""
                vobj = d.get("video") if isinstance(d.get("video"), dict) else {}
                cv = d.get("cover") or d.get("video_cover") or vobj.get("cover")
                if isinstance(cv, dict):
                    urls = cv.get("url_list") or cv.get("urlList") or []
                    cover = urls[0] if urls else ""
                elif isinstance(cv, str):
                    cover = cv
                play = _pick_int(st, ["play_count", "playCount", "play_cnt"]) or 0
                share = _pick_int(st, ["share_count", "shareCount", "share_cnt"]) or 0
                collect = _pick_int(st, ["collect_count", "collectCount"]) or 0
                item = {
                    "work_id": wid,
                    "title": title or "（无标题作品）",
                    "cover": cover.replace("http://", "https://") if cover else "",
                    "url": f"https://www.douyin.com/video/{wid}" if len(wid) > 15 and wid.isdigit() else f"https://creator.douyin.com/creator-micro/content/manage",
                    "publish_ts": create_t,
                    "publish_time": datetime.fromtimestamp(create_t, tz=TZ).strftime("%Y-%m-%d %H:%M") if create_t else "",
                    "likes": likes,
                    "comments": comments,
                    "collects": collect,
                    "views": play,
                    "shares": share,
                }
                prev = found.get(wid)
                if not prev or len(title) > len(prev["title"]):
                    found[wid] = item
    return list(found.values())


def extract_douyin_comments_from_json(bodies):
    out = []
    seen = set()
    for body in bodies:
        for d in _deep_walk(body):
            txt = d.get("text") if isinstance(d.get("text"), str) else (d.get("content") if isinstance(d.get("content"), str) else None)
            cid = d.get("cid") or d.get("comment_id") or d.get("commentId")
            if txt and (cid or d.get("create_time")) and ("user" in d or "user_name" in d or "nickname" in d or "aweme_id" in d or "item_id" in d):
                uinfo = d.get("user") if isinstance(d.get("user"), dict) else (d.get("user_info") if isinstance(d.get("user_info"), dict) else {})
                cid_str = str(cid or hash(txt + str(d.get("create_time"))))
                if cid_str in seen:
                    continue
                seen.add(cid_str)
                ct = d.get("create_time") or d.get("createTime") or 0
                try:
                    ct = int(ct)
                except Exception:
                    ct = 0
                if ct and ct < 10**11:
                    ct_ms = ct * 1000
                else:
                    ct_ms = ct
                out.append({
                    "comment_id": cid_str,
                    "work_id": str(d.get("aweme_id") or d.get("item_id") or ""),
                    "work_title": d.get("aweme_title") or d.get("item_title") or "",
                    "author": uinfo.get("nickname") or uinfo.get("nick_name") or d.get("user_name") or "用户",
                    "avatar": "",
                    "content": txt,
                    "like_count": int(d.get("digg_count") or d.get("like_count") or 0),
                    "create_time": ct_ms,
                    "is_author": 0,
                    "replied": 0,
                    "url": "",
                })
    return out


def _ensure_douyin_tab(log=print):
    tid = find_tab("creator.douyin.com")
    if tid:
        try:
            r = wb_call_on_tab(tid, "evaluate", {"code": "location.href"}, timeout=15)
            if r.get("value"):
                return tid
        except Exception:
            pass
    r = wb("navigate", {"url": "https://creator.douyin.com/creator-micro/content/manage", "newTab": True, "group_title": "社媒数据工作台"}, timeout=40)
    tid = r.get("tabId")
    time.sleep(6)
    return tid


def collect_douyin(log=print):
    try:
        tid = _ensure_douyin_tab(log=log)
        # Ensure on creator-micro page for stable origin/context
        cur_url = wb_call_on_tab(tid, "evaluate", {"code": "location.href"}, timeout=15).get("value") or ""
        if "creator.douyin.com" not in cur_url:
            wb_call_on_tab(tid, "navigate", {"url": "https://creator.douyin.com/creator-micro/content/manage"}, timeout=40)
            time.sleep(5)

        works_js = """(async () => {
          let cursor = 0, all = [], guard = 0, err = null;
          while (guard++ < 25) {
            const u = '/janus/douyin/creator/pc/work_list?status=0&count=20&max_cursor=' + cursor + '&scene=star_atlas&device_platform=android&creator_pc_work_manage_version=1&aid=1128';
            const resp = await fetch(u, {credentials: 'include'});
            let j = null;
            try { j = await resp.json(); } catch(e) { err = 'non_json_http_' + resp.status; break; }
            if (!j || j.status_code !== 0 || !Array.isArray(j.aweme_list)) {
              err = 'status_code_' + (j ? j.status_code : 'null');
              break;
            }
            all = all.concat(j.aweme_list);
            if (!j.has_more || !j.max_cursor) break;
            cursor = j.max_cursor;
          }
          const works = all.map(a => ({
            aweme_id: a.aweme_id,
            desc: a.desc || a.caption || '',
            create_time: a.create_time || 0,
            cover: (a.Cover && a.Cover.url_list && a.Cover.url_list[0]) || '',
            stat: a.statistics || {},
            nickname: (a.author && a.author.nickname) || '',
            uid: String((a.author && (a.author.uid || a.author.sec_uid)) || '')
          }));
          return {works, err};
        })()"""
        res = wb_call_on_tab(tid, "evaluate", {"code": works_js}, timeout=90).get("value") or {}
        err = res.get("err")
        raw_works = res.get("works") or []
        if err and not raw_works:
            msg = f"抖音创作者中心未登录或接口受限（{err}）：请在Chrome扫码登录抖音创作者中心后重试"
            set_platform_state("douyin", logged_in=False, status_msg=msg, metrics={"login_url": "https://creator.douyin.com/creator-micro/content/manage"}, synced=False)
            return {"platform": "douyin", "ok": False, "logged_in": False, "message": msg}

        works = []
        account_name = ""
        my_uid = ""
        for a in raw_works:
            wid = str(a.get("aweme_id") or "")
            st = a.get("stat") or {}
            ct = int(a.get("create_time") or 0)
            if not account_name and a.get("nickname"):
                account_name = a.get("nickname")
            if not my_uid and a.get("uid"):
                my_uid = a.get("uid")
            works.append({
                "work_id": wid,
                "title": a.get("desc") or "（无标题作品）",
                "cover": (a.get("cover") or "").replace("http://", "https://"),
                "url": f"https://www.douyin.com/video/{wid}" if wid else "",
                "publish_ts": ct,
                "publish_time": datetime.fromtimestamp(ct, tz=TZ).strftime("%Y-%m-%d %H:%M") if ct else "",
                "likes": int(st.get("digg_count") or 0),
                "comments": int(st.get("comment_count") or 0),
                "collects": int(st.get("collect_count") or 0),
                "views": int(st.get("play_count") or 0),
                "shares": int(st.get("share_count") or 0),
            })

        upsert_works("douyin", works)
        total_likes = sum(w["likes"] for w in works)
        total_comments = sum(w["comments"] for w in works)
        total_views = sum(w["views"] for w in works)
        record_snapshot_totals("douyin", total_likes, total_comments, total_views)
        metrics = {
            "total_likes": total_likes,
            "total_comments": total_comments,
            "total_views": total_views,
            "works_count": len(works),
        }
        set_platform_state("douyin", account_name=account_name or None, logged_in=True, status_msg=f"作品已同步（{len(works)}个），正在拉取评论...", metrics=metrics, synced=True)
        log(f"抖音作品同步成功：{len(works)} 个作品，总赞 {total_likes}，总评 {total_comments}")

        # Fetch comments for works with comments > 0
        with_c = sorted([w for w in works if w["comments"] > 0], key=lambda x: x["comments"], reverse=True)
        total_c_saved = 0
        for batch_start in range(0, min(len(with_c), 30), 5):
            batch = with_c[batch_start:batch_start + 5]
            c_js = f"""(async () => {{
              const batch = {json.dumps([{"id": w["work_id"], "title": w["title"], "url": w["url"]} for w in batch])};
              const out = [];
              for (const w of batch) {{
                let cursor = 0, pages = 0;
                while (pages++ < 4) {{
                  const path = '/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/?aweme_id=' + w.id + '&cursor=' + cursor + '&count=50&keyword=&sort_options=0&aid=2906&device_platform=webapp&os_name=Mac';
                  const resp = await fetch(path, {{credentials: 'include'}});
                  let j = null;
                  try {{ j = await resp.json(); }} catch(e) {{ break; }}
                  if (!j || j.status_code !== 0) break;
                  const cs = j.comments || [];
                  for (const c of cs) {{
                    out.push({{
                      cid: c.cid, text: c.text, like: c.digg_count || 0, ct: c.create_time || 0,
                      nick: (c.user && c.user.nickname) || '用户',
                      avatar: (c.user && c.user.avatar_thumb && c.user.avatar_thumb.url_list && c.user.avatar_thumb.url_list[0]) || '',
                      uid: String((c.user && c.user.uid) || ''),
                      wid: w.id, wtitle: w.title, url: w.url
                    }});
                    for (const sc of (c.reply_comment || [])) {{
                      out.push({{
                        cid: sc.cid, text: sc.text, like: sc.digg_count || 0, ct: sc.create_time || 0,
                        nick: (sc.user && sc.user.nickname) || '用户',
                        avatar: (sc.user && sc.user.avatar_thumb && sc.user.avatar_thumb.url_list && sc.user.avatar_thumb.url_list[0]) || '',
                        uid: String((sc.user && sc.user.uid) || ''),
                        wid: w.id, wtitle: w.title, url: w.url
                      }});
                    }}
                  }}
                  if (j.has_more !== 1 || !cs.length) break;
                  cursor = j.cursor;
                }}
              }}
              return out;
            }})()"""
            try:
                r = wb_call_on_tab(tid, "evaluate", {"code": c_js}, timeout=120).get("value") or []
                items = []
                for c in r:
                    mine = 1 if (my_uid and str(c.get("uid")) == str(my_uid)) else 0
                    items.append({
                        "comment_id": str(c.get("cid") or ""),
                        "work_id": str(c.get("wid") or ""),
                        "work_title": c.get("wtitle") or "",
                        "author": c.get("nick") or "用户",
                        "avatar": (c.get("avatar") or "").replace("http://", "https://"),
                        "content": c.get("text") or "",
                        "like_count": int(c.get("like") or 0),
                        "create_time": int(c.get("ct") or 0),
                        "is_author": mine,
                        "replied": 1 if mine else 0,
                        "url": c.get("url") or "",
                    })
                total_c_saved += upsert_comments("douyin", items)
                log(f"抖音评论进度：已保存 {total_c_saved} 条评论正文")
            except Exception as e:
                log("抖音评论批次读取异常: " + str(e)[:120])

        msg = f"同步成功：{len(works)} 个作品（总赞 {total_likes} / 总评 {total_comments}），已录入 {total_c_saved} 条评论正文"
        metrics["fetched_comments"] = total_c_saved
        set_platform_state("douyin", account_name=account_name or None, logged_in=True, status_msg=msg, metrics=metrics, synced=True)
        log("抖音 " + msg)
        return {"platform": "douyin", "ok": True, "logged_in": True, "message": msg}
    except Exception as e:
        set_platform_state("douyin", logged_in=None, status_msg="上次同步异常(已保留历史数据): " + str(e)[:200], synced=False)
        return {"platform": "douyin", "ok": False, "logged_in": False, "message": str(e)}
