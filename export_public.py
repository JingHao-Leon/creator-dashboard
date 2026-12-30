import json
import os
import shutil
import subprocess
import threading

import db

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
DIST_DIR = os.path.join(BASE_DIR, "public_dist")

REMOTE_HOST = "root@118.31.251.184"
REMOTE_DIR = "/var/www/social-board"
SSH_KEYS = [
    os.path.expanduser("~/.ssh/kimi_aliyun_zehaowang"),
    os.path.expanduser("~/.ssh/id_ed25519_aliyun"),
]

publish_lock = threading.Lock()


def _ssh_key():
    for k in SSH_KEYS:
        if os.path.isfile(k):
            return k
    return None


def build_public_dist():
    if os.path.isdir(DIST_DIR):
        shutil.rmtree(DIST_DIR)
    os.makedirs(DIST_DIR)

    html = open(os.path.join(STATIC_DIR, "index.html"), encoding="utf-8").read()
    html = html.replace('href="/style.css"', 'href="./style.css"')
    html = html.replace('<script src="/app.js"></script>', '<script>window.READONLY_BOARD = true;</script>\n  <script src="./app.js"></script>')
    with open(os.path.join(DIST_DIR, "index.html"), "w", encoding="utf-8") as f:
        f.write(html)

    shutil.copyfile(os.path.join(STATIC_DIR, "style.css"), os.path.join(DIST_DIR, "style.css"))
    shutil.copyfile(os.path.join(STATIC_DIR, "app.js"), os.path.join(DIST_DIR, "app.js"))

    for days in (7, 14, 30):
        data = db.get_dashboard(days=days)
        with open(os.path.join(DIST_DIR, f"snapshot_{days}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
    return DIST_DIR


def publish():
    if not publish_lock.acquire(blocking=False):
        return False, "发布任务正在运行中，已跳过本次并发请求"
    try:
        key = _ssh_key()
        if not key:
            return False, "未找到本机服务器 SSH 密钥"
        build_public_dist()
        ssh_base = f"ssh -o BatchMode=yes -o ConnectTimeout=15 -i {key}"
        subprocess.run(
            ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-i", key, REMOTE_HOST, f"mkdir -p {REMOTE_DIR}"],
            check=True, capture_output=True, text=True, timeout=30,
        )
        r = subprocess.run(
            ["rsync", "-az", "--delete", "-e", ssh_base, DIST_DIR + "/", f"{REMOTE_HOST}:{REMOTE_DIR}/"],
            capture_output=True, text=True, timeout=60,
        )
        if r.returncode != 0:
            return False, f"rsync 失败: {r.stderr[:200]}"
        subprocess.run(
            ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-i", key, REMOTE_HOST,
             f"find {REMOTE_DIR} -type d -exec chmod 755 {{}} + && find {REMOTE_DIR} -type f -exec chmod 644 {{}} +"],
            check=True, capture_output=True, text=True, timeout=30,
        )
        return True, f"已发布到 {REMOTE_HOST}:{REMOTE_DIR}"
    except Exception as e:
        return False, str(e)
    finally:
        publish_lock.release()


if __name__ == "__main__":
    ok, msg = publish()
    print(f"publish ok={ok}: {msg}")
