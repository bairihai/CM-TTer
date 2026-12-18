#!/usr/bin/env python3
"""
CM-TTer 纯静态网页试玩版 Cloudflare Pages 并发增量部署器

用法：
  python web-demo/deploy-cf.py --project cmtter --domain cmtter.jituc.com --cred <cloudflare.json>
"""

import argparse
import base64
import concurrent.futures
import hashlib
import json
import mimetypes
import os
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST_DIR = ROOT / "dist"
API_BASE = "https://api.cloudflare.com/client/v4"
SKIP_ROOT_FILES = {"_headers", "_redirects", "_routes.json", "_worker.js"}

EXPLICIT_MIME = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "application/javascript",
    ".json": "application/json",
    ".txt": "text/plain",
    ".xml": "application/xml",
    ".plist": "application/xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".ttf": "font/ttf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".atlas": "text/plain",
    ".bin": "application/octet-stream",
}


def guess_mime(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in EXPLICIT_MIME:
        return EXPLICIT_MIME[ext]
    ctype, _ = mimetypes.guess_type(str(path))
    return ctype or "application/octet-stream"


def cf_curl(method: str, endpoint: str, token: str, payload=None, raw_body=None, content_type=None, retries: int = 4, timeout: int = 120):
    url = API_BASE + endpoint
    tmp_file = None
    try:
        body_bytes = None
        if raw_body is not None:
            body_bytes = raw_body
        elif payload is not None:
            body_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            content_type = content_type or "application/json"

        if body_bytes is not None:
            fd, tmp_name = tempfile.mkstemp(prefix="cf_req_", suffix=".bin")
            os.close(fd)
            tmp_file = Path(tmp_name)
            tmp_file.write_bytes(body_bytes)

        for attempt in range(1, retries + 1):
            cmd = [
                "curl.exe", "-4", "--ssl-no-revoke", "-sS",
                "--max-time", str(timeout),
                "-X", method,
                "-H", f"Authorization: Bearer {token}",
                "-w", "\n%{http_code}",
            ]
            if content_type:
                cmd += ["-H", f"Content-Type: {content_type}"]
            if tmp_file is not None:
                cmd += ["--data-binary", f"@{tmp_file}"]
            cmd.append(url)

            res = subprocess.run(cmd, capture_output=True)
            if res.returncode != 0:
                err_msg = res.stderr.decode("utf-8", errors="replace").strip()
                if attempt == retries:
                    raise RuntimeError(f"curl failed ({res.returncode}) {method} {endpoint}: {err_msg}")
                time.sleep(2 * attempt)
                continue

            out = res.stdout.decode("utf-8", errors="replace")
            body_part, _, code_str = out.rpartition("\n")
            http_code = int(code_str.strip()) if code_str.strip().isdigit() else 0
            try:
                data = json.loads(body_part)
            except Exception:
                if attempt == retries:
                    raise RuntimeError(f"Non-JSON HTTP {http_code} on {method} {endpoint}: {body_part[:300]}")
                time.sleep(2 * attempt)
                continue

            if http_code >= 200 and http_code < 300 and data.get("success", False):
                return data.get("result")

            if attempt == retries:
                raise RuntimeError(f"CF API HTTP {http_code} on {method} {endpoint}: {data.get('errors')}")
            time.sleep(2 * attempt)
    finally:
        if tmp_file and tmp_file.exists():
            try:
                tmp_file.unlink()
            except Exception:
                pass


def build_multipart(fields):
    boundary = "----CFPagesBoundary" + uuid.uuid4().hex
    parts = []
    for name, value, filename, ctype in fields:
        parts.append(f"--{boundary}\r\n".encode("ascii"))
        if filename:
            disp = f'Content-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'
        else:
            disp = f'Content-Disposition: form-data; name="{name}"\r\n'
        parts.append(disp.encode("utf-8"))
        if ctype:
            parts.append(f"Content-Type: {ctype}\r\n".encode("ascii"))
        parts.append(b"\r\n")
        parts.append(value)
        parts.append(b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode("ascii"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def ensure_project(account_id: str, project: str, api_token: str) -> str:
    projects = cf_curl("GET", f"/accounts/{account_id}/pages/projects", api_token) or []
    for p in projects:
        if p.get("name") == project:
            print(f"[PROJECT] 复用已有 Pages 项目: {project} ({p.get('subdomain')})")
            return p.get("subdomain") or f"{project}.pages.dev"
    created = cf_curl(
        "POST",
        f"/accounts/{account_id}/pages/projects",
        api_token,
        {"name": project, "production_branch": "main"},
    )
    sub = created.get("subdomain") or f"{project}.pages.dev"
    print(f"[PROJECT] 已新建 Pages 项目: {project} ({sub})")
    return sub


def ensure_domain_and_dns(account_id: str, zone_id: str, project: str, domain: str, target_sub: str, api_token: str):
    domains = cf_curl("GET", f"/accounts/{account_id}/pages/projects/{project}/domains", api_token) or []
    existing = {d.get("name"): d for d in domains}
    if domain not in existing:
        cf_curl("POST", f"/accounts/{account_id}/pages/projects/{project}/domains", api_token, {"name": domain})
        print(f"[DOMAIN] 已绑定自定义域: {domain}")
    else:
        print(f"[DOMAIN] 自定义域已存在: {domain} (status={existing[domain].get('status')})")

    recs = cf_curl("GET", f"/zones/{zone_id}/dns_records?name={domain}", api_token) or []
    cname_ok = any(r.get("type") == "CNAME" and r.get("content") == target_sub for r in recs)
    if cname_ok:
        print(f"[DNS] CNAME 已存在: {domain} -> {target_sub}")
    elif recs:
        cf_curl(
            "PATCH",
            f"/zones/{zone_id}/dns_records/{recs[0]['id']}",
            api_token,
            {"type": "CNAME", "name": domain, "content": target_sub, "proxied": True, "ttl": 1},
        )
        print(f"[DNS] 已更新 CNAME: {domain} -> {target_sub}")
    else:
        cf_curl(
            "POST",
            f"/zones/{zone_id}/dns_records",
            api_token,
            {"type": "CNAME", "name": domain, "content": target_sub, "proxied": True, "ttl": 1},
        )
        print(f"[DNS] 已新增 CNAME: {domain} -> {target_sub} (proxied=True)")


def make_batches(missing_hashes, by_hash, max_bytes=8 * 1024 * 1024, max_items=60):
    batches = []
    cur = []
    cur_bytes = 0
    for h in missing_hashes:
        item = by_hash[h]
        est = len(item["value"]) + 200
        if cur and (cur_bytes + est > max_bytes or len(cur) >= max_items):
            batches.append(cur)
            cur = []
            cur_bytes = 0
        cur.append({
            "key": item["key"],
            "value": item["value"],
            "metadata": item["metadata"],
            "base64": True,
        })
        cur_bytes += est
    if cur:
        batches.append(cur)
    return batches


def deploy(project: str, domain: str, cred_path: Path, workers: int = 5):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    if not DIST_DIR.is_dir():
        raise SystemExit(f"未找到构建目录 {DIST_DIR}，请先运行 node web-demo/build-web.js")

    cred = json.loads(cred_path.read_text(encoding="utf-8"))
    api_token = (cred.get("api_token") or cred.get("token") or os.environ.get("CF_API_TOKEN", "")).strip()
    account_id = (cred.get("account_id") or os.environ.get("CF_ACCOUNT_ID", "")).strip()
    zone_id = (cred.get("zone_id") or os.environ.get("CF_ZONE_ID", "")).strip()
    if not api_token or not account_id:
        raise SystemExit("缺少 Cloudflare api_token 或 account_id")

    target_sub = ensure_project(account_id, project, api_token)

    print("[SCAN] 正在扫描 dist/ 并计算内容哈希...")
    manifest = {}
    by_hash = {}
    for fp in sorted(DIST_DIR.rglob("*")):
        if not fp.is_file():
            continue
        rel = fp.relative_to(DIST_DIR).as_posix()
        if rel in SKIP_ROOT_FILES:
            continue
        raw = fp.read_bytes()
        mime = guess_mime(fp)
        b64 = base64.b64encode(raw).decode("ascii")
        h = hashlib.md5((b64 + "|" + mime).encode("ascii")).hexdigest()
        manifest["/" + rel] = h
        if h not in by_hash:
            by_hash[h] = {
                "key": h,
                "value": b64,
                "metadata": {"contentType": mime},
                "size": len(raw),
            }

    all_hashes = list(by_hash.keys())
    jwt = cf_curl("GET", f"/accounts/{account_id}/pages/projects/{project}/upload-token", api_token)["jwt"]

    # 分批 check-missing（每批最多 2000 哈希）
    missing = []
    for i in range(0, len(all_hashes), 1500):
        chunk = all_hashes[i:i + 1500]
        m = cf_curl("POST", "/pages/assets/check-missing", jwt, {"hashes": chunk}) or []
        missing.extend(m)

    missing_mb = sum(by_hash[h]["size"] for h in missing) / 1048576
    print(f"[ASSETS] 总计 {len(manifest)} 路径 / {len(all_hashes)} 唯一文件，需上传 {len(missing)} 个 ({missing_mb:.2f} MB)")

    if missing:
        batches = make_batches(missing, by_hash)
        print(f"[UPLOAD] 分 {len(batches)} 批，{workers} 线程并发上传...")
        done_cnt = 0

        def upload_one(idx_batch):
            idx, batch = idx_batch
            # 必要时自动刷新一次短效 JWT
            local_jwt = cf_curl("GET", f"/accounts/{account_id}/pages/projects/{project}/upload-token", api_token)["jwt"] if idx % 10 == 9 else jwt
            cf_curl("POST", "/pages/assets/upload", local_jwt, batch, timeout=180)
            return idx, len(batch)

        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [ex.submit(upload_one, (i, b)) for i, b in enumerate(batches)]
            for fut in concurrent.futures.as_completed(futs):
                idx, n = fut.result()
                done_cnt += n
                print(f"  [OK] 批次 {idx + 1}/{len(batches)} (+{n} 文件，累计 {done_cnt}/{len(missing)})", flush=True)

    # 刷新最新 JWT 并 upsert-hashes
    jwt = cf_curl("GET", f"/accounts/{account_id}/pages/projects/{project}/upload-token", api_token)["jwt"]
    for i in range(0, len(all_hashes), 1500):
        cf_curl("POST", "/pages/assets/upsert-hashes", jwt, {"hashes": all_hashes[i:i + 1500]})

    manifest_json = json.dumps(manifest, separators=(",", ":"))
    fields = [
        ("manifest", manifest_json.encode("utf-8"), None, None),
        ("branch", b"main", None, None),
    ]
    headers_file = DIST_DIR / "_headers"
    if headers_file.is_file():
        fields.append(("_headers", headers_file.read_bytes(), "_headers", "application/octet-stream"))

    mp_body, mp_ctype = build_multipart(fields)
    dep = cf_curl(
        "POST",
        f"/accounts/{account_id}/pages/projects/{project}/deployments",
        api_token,
        raw_body=mp_body,
        content_type=mp_ctype,
        timeout=180,
    )
    dep_id = dep["id"]
    print(f"[DEPLOY] 部署 ID: {dep_id} -> {dep.get('url')}")
    for _ in range(40):
        time.sleep(2)
        st = cf_curl("GET", f"/accounts/{account_id}/pages/projects/{project}/deployments/{dep_id}", api_token)
        stage = st.get("latest_stage") or {}
        if stage.get("name") == "deploy" and stage.get("status") == "success":
            print(f"[LIVE] Pages 部署成功! aliases={st.get('aliases')}")
            break
        if stage.get("status") == "failure":
            raise SystemExit(f"部署失败: {stage}")

    if domain and zone_id:
        ensure_domain_and_dns(account_id, zone_id, project, domain, target_sub, api_token)


def main():
    ap = argparse.ArgumentParser(description="Deploy CM-TTer static web demo to Cloudflare Pages")
    ap.add_argument("--project", default="cmtter")
    ap.add_argument("--domain", default="cmtter.jituc.com")
    ap.add_argument("--cred", required=True)
    ap.add_argument("--workers", type=int, default=5)
    args = ap.parse_args()
    deploy(args.project, args.domain, Path(args.cred), args.workers)


if __name__ == "__main__":
    main()
