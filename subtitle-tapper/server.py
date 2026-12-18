#!/usr/bin/env python3
"""字幕打点台：本地优先、零第三方依赖的音频审听页面。

启动：python server.py --project path/to/project.json
页面把“首次明显可见帧”作为权威时间；保存时同时生成渲染器可读的 impact=frame+1 表。
"""
# code2video subtitle-tapper © 2026 4everzz — https://github.com/4everzz/code2video | PolyForm Noncommercial 1.0.0; noncommercial use only; see LICENSE and NOTICE.md.
from __future__ import annotations
import argparse, hashlib, json, os, re, threading, webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

APP = Path(__file__).resolve().parent

def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))

def atomic_json(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, path)

class Tapper:
    def __init__(self, project_path: Path):
        self.project_path = project_path.resolve()
        self.base = self.project_path.parent
        cfg = load_json(self.project_path)
        self.cfg = cfg
        self.audio = (self.base / cfg["audio"]).resolve()
        self.baseline_path = (self.base / cfg["baseline"]).resolve()
        self.manual_path = (self.base / cfg["output"]).resolve()
        self.renderer_path = (self.base / cfg["renderer_output"]).resolve()
        self.baseline_bytes = self.baseline_path.read_bytes()
        self.baseline = json.loads(self.baseline_bytes.decode("utf-8-sig"))
        self.editable = set(cfg["editable"])
        self.fps = int(cfg.get("fps", 30))
        self.duration_frames = int(cfg.get("durationFrames", 2550))
        self.baseline_id = hashlib.sha256(self.baseline_bytes).hexdigest()[:12]
        if not self.audio.is_file():
            raise FileNotFoundError(f"音频不存在：{self.audio}")
        self.saved = load_json(self.manual_path) if self.manual_path.exists() else None

    def public_project(self):
        p = self.cfg
        return {
            "project": {**{k: p[k] for k in ("id", "title", "subtitle") if k in p}, "fps": self.fps,
                        "durationFrames": self.duration_frames, "baselineId": self.baseline_id,
                        "editable": sorted(self.editable, key=self._char_order)},
            "baseline": self.baseline, "saved": self.saved,
        }

    def _char_order(self, key):
        a, b = key.split(":"); return int(a), int(b)

    def validate_and_convert(self, manual, allow_pending=False):
        if not isinstance(manual, dict) or manual.get("schema") != "code2video.manual-cues.v1":
            raise ValueError("不是 code2video.manual-cues.v1 格式")
        if manual.get("projectId") != self.cfg["id"] or manual.get("fps") != self.fps:
            raise ValueError("项目 ID 或帧率不匹配")
        if manual.get("baselineId") != self.baseline_id:
            raise ValueError("基线已更新；请刷新页面后重新打点")
        given = manual.get("lines")
        if not isinstance(given, list) or len(given) != len(self.baseline):
            raise ValueError("歌词句数不匹配")
        latency = manual.get("latencyMs", 0)
        if isinstance(latency, bool) or not isinstance(latency, (int, float)) or not -300 <= latency <= 300:
            raise ValueError("输出延迟补偿应在 -300 到 300 ms")
        rendered = []
        for raw, gl in zip(self.baseline, given):
            i = raw["i"]
            if gl.get("id") != i:
                raise ValueError(f"第 {i} 句顺序不匹配")
            expected = []  # (key,char,row,heavy,baselineFrame)
            ci = 0
            for ri, row in enumerate(raw["rows"]):
                for p in row:
                    for q, ch in enumerate(p["text"]):
                        expected.append((f"{i}:{ci}", ch, ri, bool(p["kw"]), int(p["impact"][q]) - 1)); ci += 1
            emitter = [e[0] for e in expected]
            groups = gl.get("groups")
            if not isinstance(groups, list) or not groups:
                raise ValueError(f"第 {i} 句分组为空")
            rows = [[] for _ in raw["rows"]]
            seen = []
            last_frame = -1
            for g in groups:
                keys = g.get("chars")
                if not isinstance(keys, list) or not keys or not all(isinstance(k, str) for k in keys):
                    raise ValueError(f"第 {i} 句有一格字符格式错误")
                positions = []
                for key in keys:
                    if key not in emitter:
                        raise ValueError(f"未知字符 {key}")
                    positions.append(emitter.index(key))
                if positions != list(range(positions[0], positions[0] + len(positions))):
                    raise ValueError(f"第 {i} 句分组必须由顺序相邻的字构成")
                es = [expected[k] for k in positions]
                if len({e[2] for e in es}) != 1 or len({e[3] for e in es}) != 1:
                    raise ValueError(f"第 {i} 句「{g.get('text','')}」跨行或混合普通/强调样式")
                row, heavy = es[0][2], es[0][3]
                editable_flags = [e[0] in self.editable for e in es]
                if len(set(editable_flags)) != 1:
                    raise ValueError(f"第 {i} 句不能把可编辑字与锁定字合并")
                editable = editable_flags[0]
                if bool(g.get("editable")) != editable or g.get("row") != row or bool(g.get("heavy")) != heavy:
                    raise ValueError(f"第 {i} 句分组元数据不一致")
                if "".join(e[1] for e in es) != g.get("text"):
                    raise ValueError(f"第 {i} 句分组文字不一致")
                strength = g.get("strength", 3 if heavy else 2)
                bold = g.get("bold", True)
                red = g.get("red", heavy)
                if isinstance(strength, bool) or not isinstance(strength, int) or not 1 <= strength <= 4:
                    raise ValueError(f"第 {i} 句「{g.get('text','')}」出场力度必须是1–4")
                if not isinstance(bold, bool) or not isinstance(red, bool):
                    raise ValueError(f"第 {i} 句「{g.get('text','')}」加粗/标红必须是布尔值")
                if not editable and (strength != (3 if heavy else 2) or bold is not True or red is not bool(heavy)):
                    raise ValueError(f"第 {i} 句「{g.get('text','')}」是锁定格，不能改样式")
                frame = g.get("frame")
                if frame is None and allow_pending and editable:
                    # 自动保存的半成品：允许可编辑组尚未打点，但不能拿去生成渲染器时间表。
                    seen += keys
                    continue
                if isinstance(frame, bool) or not isinstance(frame, int):
                    raise ValueError(f"第 {i} 句「{g.get('text','')}」还没有打点")
                if not 0 <= frame < self.duration_frames:
                    raise ValueError(f"第 {i} 句帧号超出范围")
                if not editable and frame != es[0][4]:
                    raise ValueError(f"第 {i} 句「{g.get('text','')}」已锁定，不能改动")
                if frame < last_frame:
                    raise ValueError(f"第 {i} 句时间顺序倒退：「{g.get('text','')}」")
                last_frame = frame; seen += keys
                rows[row].append({"text": "".join(e[1] for e in es), "kw": g["text"] if heavy else "",
                                  "chars": [frame / self.fps] * len(es), "impact": [frame + 1] * len(es),
                                  "strength": strength, "bold": bold, "red": red})
            if seen != emitter:
                raise ValueError(f"第 {i} 句有漏字、重字或换了顺序")
            out = {"i": i, "rows": rows}
            if raw.get("end_hold") is not None:
                if gl.get("endExclusiveFrame") != raw["end_hold"]:
                    raise ValueError(f"第 {i} 句收尾时间被改动；本轮只允许改出场帧")
                out["end_hold"] = raw["end_hold"]
            rendered.append(out)
        return rendered

    def save(self, manual, auto=False):
        pending = any(g.get("frame") is None for l in manual.get("lines", []) for g in l.get("groups", []))
        rendered = self.validate_and_convert(manual, allow_pending=auto and pending)
        stamp = datetime.now().astimezone().isoformat(timespec="seconds")
        m = dict(manual); m["savedAt"] = stamp; m["timeSemantics"] = "frame = first clearly visible frame; renderer impact = frame + 1"
        m["draft"] = bool(pending)
        if self.manual_path.exists() and not m["draft"]:
            old = self.manual_path.read_bytes(); backup = self.manual_path.with_suffix(".previous.json"); backup.write_bytes(old)
        atomic_json(self.manual_path, m)
        if not pending:
            atomic_json(self.renderer_path, rendered)
        self.saved = m
        return {"ok": True, "draft": bool(pending), "manualPath": self.manual_path.as_posix(), "rendererPath": None if pending else self.renderer_path.as_posix(), "savedAt": stamp}

TAPPER: Tapper

class Handler(BaseHTTPRequestHandler):
    server_version = "SubtitleTapper/1.0"
    def log_message(self, fmt, *args):
        if not self.path.startswith("/audio"): print("[tapper]", fmt % args, flush=True)

    def send_bytes(self, body, code=200, ctype="application/json; charset=utf-8", extra=None):
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items(): self.send_header(k, v)
        self.end_headers(); self.wfile.write(body)

    def json(self, obj, code=200): self.send_bytes(json.dumps(obj, ensure_ascii=False).encode("utf-8"), code)

    def do_GET(self):
        path = urlparse(self.path).path
        try:
            if path == "/api/project": return self.json(TAPPER.public_project())
            if path == "/audio":
                data = TAPPER.audio.read_bytes(); size = len(data); rg = self.headers.get("Range")
                if rg:
                    m = re.fullmatch(r"bytes=(\d*)-(\d*)", rg.strip())
                    if not m: return self.send_bytes(b"bad range", 416)
                    if m.group(1) == "":
                        n = int(m.group(2)); start = max(0, size - n); end = size - 1
                    else:
                        start = int(m.group(1)); end = min(size - 1, int(m.group(2))) if m.group(2) else size - 1
                    if start > end or start >= size: return self.send_bytes(b"bad range", 416, extra={"Content-Range": f"bytes */{size}"})
                    return self.send_bytes(data[start:end + 1], 206, "audio/mpeg", {"Accept-Ranges": "bytes", "Content-Range": f"bytes {start}-{end}/{size}"})
                return self.send_bytes(data, 200, "audio/mpeg", {"Accept-Ranges": "bytes"})
            files = {"/": ("index.html", "text/html; charset=utf-8"), "/index.html": ("index.html", "text/html; charset=utf-8"), "/app.js": ("app.js", "text/javascript; charset=utf-8"), "/style.css": ("style.css", "text/css; charset=utf-8")}
            if path not in files: return self.send_bytes(b"not found", 404, "text/plain")
            name, ctype = files[path]; return self.send_bytes((APP / name).read_bytes(), 200, ctype)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError): pass
        except Exception as e: self.json({"error": str(e)}, 500)

    def do_POST(self):
        route = urlparse(self.path).path
        if route not in ("/api/save", "/api/autosave"): return self.json({"error": "not found"}, 404)
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n <= 0 or n > 4_000_000: raise ValueError("请求大小异常")
            raw = self.rfile.read(n)
            if self.headers.get("Origin") and urlparse(self.headers["Origin"]).hostname not in ("127.0.0.1", "localhost"): raise ValueError("只接受本机页面保存")
            return self.json(TAPPER.save(json.loads(raw.decode("utf-8")), auto=(route == "/api/autosave")))
        except Exception as e: self.json({"error": str(e)}, 400)

def main():
    global TAPPER
    ap = argparse.ArgumentParser(description="字幕打点台本地服务器")
    ap.add_argument("--project", required=True, help="项目 project.json 路径")
    ap.add_argument("--port", type=int, default=18765)
    ap.add_argument("--no-open", action="store_true")
    a = ap.parse_args()
    TAPPER = Tapper(Path(a.project))
    port = a.port; httpd = None
    for candidate in range(port, port + 30):
        try: httpd = ThreadingHTTPServer(("127.0.0.1", candidate), Handler); port = candidate; break
        except OSError: continue
    if httpd is None: raise RuntimeError("找不到可用本地端口")
    url = f"http://127.0.0.1:{port}/"
    print(f"字幕打点台：{url}\n项目：{TAPPER.cfg.get('title', TAPPER.cfg['id'])}\n音频：{TAPPER.audio}\n保存后：{TAPPER.manual_path}\n渲染表：{TAPPER.renderer_path}\n按 Ctrl+C 关闭。", flush=True)
    if not a.no_open: threading.Timer(0.45, lambda: webbrowser.open(url)).start()
    try: httpd.serve_forever()
    except KeyboardInterrupt: print("\n已关闭。")
    finally: httpd.server_close()

if __name__ == "__main__": main()
