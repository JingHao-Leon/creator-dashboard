import json
import os
import shutil
import subprocess
import threading

import db

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
DIST_DIR = os.path.join(BASE_DIR, "public_dist")
CONFIG_FILE = os.path.join(BASE_DIR, "publish_config.json")

publish_lock = threading.Lock()


def load_publish_config():
    cfg = {}
    if os.path.isfile(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, encoding="utf-8") as f:
                cfg = json.load(f) or {}
        except Exception:
            cfg = {}
    if os.environ.get("PUBLISH_REMOTE_HOST"):
        cfg["enabled"] = True
        cfg["remote_host"] = os.environ.get("PUBLISH_REMOTE_HOST")
    if os.environ.get("PUBLISH_REMOTE_DIR"):
        cfg["remote_dir"] = os.environ.get("PUBLISH_REMOTE_DIR")
    if os.environ.get("PUBLISH_SSH_KEY"):
        cfg["ssh_key"] = os.environ.get("PUBLISH_SSH_KEY")
    return cfg


def is_remote_enabled():
    cfg = load_publish_config()
    host = str(cfg.get("remote_host") or "")
    return bool(cfg.get("enabled") and host and "你的服务器IP" not in host)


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
    cfg = load_publish_config()
    if not is_remote_enabled():
        build_public_dist()
        return True, "已生成本地静态快照 public_dist/（未开启远程推送，已跳过上传）"

    if not publish_lock.acquire(blocking=False):
        return False, "发布任务正在运行中，已跳过本次并发请求"
    try:
        remote_host = cfg.get("remote_host")
        remote_dir = cfg.get("remote_dir") or "/var/www/social-board"
        ssh_key = os.path.expanduser(cfg.get("ssh_key") or "~/.ssh/id_ed25519")
        build_public_dist()

        opts = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15"]
        if ssh_key and os.path.isfile(ssh_key):
            opts += ["-i", ssh_key]
        ssh_base = "ssh " + " ".join(opts)

        subprocess.run(
            ["ssh"] + opts + [remote_host, f"mkdir -p {remote_dir}"],
            check=True, capture_output=True, text=True, timeout=30,
        )
        r = subprocess.run(
            ["rsync", "-az", "--delete", "-e", ssh_base, DIST_DIR + "/", f"{remote_host}:{remote_dir}/"],
            capture_output=True, text=True, timeout=60,
        )
        if r.returncode != 0:
            return False, f"rsync 失败: {r.stderr[:200]}"
        subprocess.run(
            ["ssh"] + opts + [remote_host,
             f"find {remote_dir} -type d -exec chmod 755 {{}} + && find {remote_dir} -type f -exec chmod 644 {{}} +"],
            check=True, capture_output=True, text=True, timeout=30,
        )
        return True, f"已发布到 {remote_host}:{remote_dir}"
    except Exception as e:
        return False, str(e)
    finally:
        publish_lock.release()


if __name__ == "__main__":
    ok, msg = publish()
    print(f"publish ok={ok}: {msg}")
