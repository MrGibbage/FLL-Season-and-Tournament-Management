"""Assemble the web OJS static site in web-ojs/dist/.

python scripts/build_web_ojs.py

Copies web-ojs/web/, plus browser-TOAST's engine, its checksum-pinned vendor
libraries and the ceremony templates, so the web OJS validates and renders the
ceremony exactly as browser TOAST does.
"""
import hashlib
import json
import shutil
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from build_browser_toast import DEPENDENCIES  # noqa: E402
from jinja2 import Environment, meta  # noqa: E402


def build():
    vendor_cache = ROOT / "workspace/toast-browser-vendor"
    vendor_cache.mkdir(parents=True, exist_ok=True)
    for filename, url, checksum in DEPENDENCIES:
        path = vendor_cache / filename
        if not path.exists():
            urllib.request.urlretrieve("https://cdn.jsdelivr.net/npm/" + url, path)
        if checksum and hashlib.sha256(path.read_bytes()).hexdigest() != checksum:
            raise ValueError("Dependency checksum mismatch: " + filename)

    dist = ROOT / "web-ojs/dist"
    if dist.exists():
        shutil.rmtree(dist)
    shutil.copytree(ROOT / "web-ojs/web", dist)
    shutil.copy(ROOT / "browser-toast/brand.svg", dist / "brand.svg")
    vendor = dist / "vendor"
    vendor.mkdir()
    for name in ("fflate.js", "nunjucks.js", "fflate.LICENSE", "nunjucks.LICENSE"):
        shutil.copy(vendor_cache / name, vendor / name)
    shutil.copy(ROOT / "browser-toast/core.js", vendor / "toast-core.js")

    templates = {p.name: p.read_text(encoding="utf-8") for p in ROOT.glob("*_template-*.html.jinja") if p.name.startswith(("script_", "summary_"))}
    env = Environment()
    assets = {"templates": templates, "required": {k: sorted(meta.find_undeclared_variables(env.parse(v)) - {"bg_color_0", "bg_color_1"}) for k, v in templates.items()}}
    (vendor / "toast-assets.js").write_text("const TOAST_ASSETS = " + json.dumps(assets, ensure_ascii=True).replace("<", "\\u003c") + ";\n", encoding="utf-8")

    # Cache-bust app files so a redeploy reaches browsers that already have the page open.
    stamp = hashlib.sha256(b"".join(p.read_bytes() for p in sorted(dist.rglob("*")) if p.is_file())).hexdigest()[:10]
    index = dist / "index.html"
    html = index.read_text(encoding="utf-8")
    stamped = ("style.css", "calc.js", "rubric.js", "sheetpaste.js", "reader.js", "app.js", "vendor/toast-core.js", "vendor/toast-assets.js", "vendor/fflate.js", "vendor/nunjucks.js")
    for name in stamped:
        if f'"{name}"' not in html:
            raise ValueError(f"index.html no longer loads {name}; update build_web_ojs.py")
        html = html.replace(f'"{name}"', f'"{name}?v={stamp}"')
    index.write_text(html, encoding="utf-8")

    # The service worker saves exactly what index.html loads, so the page opens offline.
    manifest = json.loads((dist / "manifest.webmanifest").read_text(encoding="utf-8"))
    pwa_assets = ["manifest.webmanifest"] + [icon["src"] for icon in manifest["icons"]]
    for name in pwa_assets:
        if not (dist / name).is_file():
            raise ValueError(f"Missing PWA asset: {name}")
    shell = ["./", "brand.svg"] + pwa_assets + [f"{name}?v={stamp}" for name in stamped]
    sw = dist / "sw.js"
    sw.write_text(sw.read_text(encoding="utf-8").replace("'__VERSION__'", json.dumps(stamp)).replace("__SHELL__", json.dumps(shell)), encoding="utf-8")
    print(f"Built {dist} (version {stamp})")


if __name__ == "__main__":
    build()
