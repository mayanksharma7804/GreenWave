"""Capture README screenshots and the demo GIF from the dashboard.

Usage:  python -m http.server -d web 8765 &   then   python scripts/capture_screenshots.py
Needs:  pip install playwright && playwright install chromium   (and ffmpeg for the GIF)
"""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright

URL = os.environ.get("GREENWAVE_URL", "http://localhost:8765/")
OUT = Path(__file__).resolve().parents[1] / "docs" / "img"
CHROME = os.environ.get("CHROME")  # optional path to a system Chrome


async def set_time(page, t: float) -> None:
    await page.evaluate(
        f"(() => {{ const s = document.getElementById('scrub'); s.value = {t}; s.dispatchEvent(new Event('input')); }})()"
    )
    await page.wait_for_timeout(60)


async def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as p:
        kw = {"executable_path": CHROME, "args": ["--no-sandbox"]} if CHROME else {}
        browser = await p.chromium.launch(**kw)
        page = await browser.new_page(viewport={"width": 1440, "height": 900}, device_scale_factor=1.5)
        await page.goto(URL, wait_until="networkidle")
        await page.wait_for_timeout(700)
        await page.evaluate("window.greenwave.focusJunctions()")  # zoom to where the signals are
        await page.wait_for_timeout(300)

        await set_time(page, 235)
        await (await page.query_selector(".console")).screenshot(path=str(OUT / "dashboard.png"))
        await page.screenshot(path=str(OUT / "hero.png"))
        td = await page.query_selector(".console .td")
        await td.screenshot(path=str(OUT / "time-distance.png"))
        await (await page.query_selector(".results .bench")).screenshot(path=str(OUT / "benchmark.png"))
        sections = await page.query_selector_all("section.results")
        await sections[1].screenshot(path=str(OUT / "security.png"))

        await page.click(".tab[data-key=attack]")
        await set_time(page, 120)
        await (await page.query_selector(".console__grid")).screenshot(path=str(OUT / "attack.png"))

        # demo GIF: the GreenWave run, map + live junction panel
        if shutil.which("ffmpeg"):
            await page.click(".tab[data-key=greenwave]")
            frames = Path(tempfile.mkdtemp())
            grid = await page.query_selector(".console__grid")
            await set_time(page, 340)  # let the event log reach full height first
            await grid.scroll_into_view_if_needed()
            box = await grid.bounding_box()
            assert box is not None
            box = {**box, "height": box["height"] - 16}  # trim the margin below the grid
            for k, t in enumerate(range(95, 345, 3)):
                await set_time(page, t)
                await page.screenshot(path=str(frames / f"f{k:03d}.png"), clip=box)
            gif = OUT / "demo.gif"
            vf = "fps=8,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer"
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    "-loglevel",
                    "error",
                    "-framerate",
                    "8",
                    "-i",
                    str(frames / "f%03d.png"),
                    "-vf",
                    vf,
                    str(gif),
                ],
                check=True,
            )
            shutil.rmtree(frames)
        await browser.close()
    print("wrote", ", ".join(sorted(f.name for f in OUT.iterdir())), file=sys.stderr)


if __name__ == "__main__":
    asyncio.run(main())
