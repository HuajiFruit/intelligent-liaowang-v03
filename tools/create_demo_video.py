"""Create a captioned demo video and fail fast on suspicious blank frames."""

from __future__ import annotations

import argparse
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps, ImageStat


SIZE = (1280, 720)


def get_font(size: int):
    candidates = [Path("C:/Windows/Fonts/msyh.ttc"), Path("C:/Windows/Fonts/simhei.ttf")]
    target = next((item for item in candidates if item.exists()), None)
    return ImageFont.truetype(str(target), size) if target else ImageFont.load_default()


def validate_frame(path: Path) -> Image.Image:
    image = Image.open(path).convert("RGB")
    grayscale = image.convert("L")
    deviation = ImageStat.Stat(grayscale).stddev[0]
    nonwhite = float(np.mean(np.asarray(grayscale) < 245))
    if deviation < 12 or nonwhite < 0.08:
        raise RuntimeError(
            f"疑似空白帧：{path.name} (std={deviation:.2f}, coverage={nonwhite:.3f})"
        )
    return image


def title_frame() -> np.ndarray:
    image = Image.new("RGB", SIZE, "#09263a")
    draw = ImageDraw.Draw(image)
    draw.ellipse((-120, -180, 520, 460), fill="#0d6b70")
    draw.ellipse((920, 390, 1450, 920), fill="#154964")
    draw.text((100, 190), "智能瞭望与智能问数系统", font=get_font(52), fill="white")
    draw.text((102, 270), "V0.3 前后台功能演示", font=get_font(30), fill="#78ded4")
    draw.text((102, 335), "明远湖大豆包 · 刘星宇", font=get_font(22), fill="#b9d2d9")
    return cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)


def end_frame() -> np.ndarray:
    image = Image.new("RGB", SIZE, "#0a2a3d")
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((90, 120, 1190, 600), radius=36, fill="#0d3b50", outline="#1a6c75", width=2)
    draw.text((150, 185), "演示完成", font=get_font(48), fill="white")
    draw.text((152, 270), "前台智能问数 + 后台权限与数据业务管理", font=get_font(28), fill="#79ded5")
    draw.text((152, 390), "明远湖大豆包 · 刘星宇", font=get_font(22), fill="white")
    return cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)


def caption_frame(path: Path, caption: str, index: int, total: int) -> np.ndarray:
    source = validate_frame(path)
    image = ImageOps.fit(source, SIZE, method=Image.Resampling.LANCZOS)
    overlay = Image.new("RGBA", SIZE, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    draw.rounded_rectangle((36, 636, 1000, 698), radius=14, fill=(6, 31, 47, 224))
    draw.text((58, 652), caption, font=get_font(22), fill="white")
    draw.rounded_rectangle((1120, 646, 1244, 692), radius=12, fill=(13, 133, 122, 232))
    draw.text((1141, 657), f"{index:02d} / {total:02d}", font=get_font(17), fill="white")
    image = Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")
    return cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--frames", type=Path, default=Path("demo-frames"))
    parser.add_argument("--output", type=Path, default=Path("demo.mp4"))
    parser.add_argument("--fps", type=int, default=30)
    parser.add_argument("--hold", type=float, default=1.8)
    args = parser.parse_args()

    frame_paths = sorted(args.frames.glob("*.png"))
    if not frame_paths:
        raise RuntimeError(f"未找到演示截图：{args.frames}")
    total = len(frame_paths)
    frames = [title_frame()]
    for index, frame_path in enumerate(frame_paths, 1):
        frames.append(caption_frame(frame_path, frame_path.stem, index, total))
    frames.append(end_frame())

    args.output.parent.mkdir(parents=True, exist_ok=True)
    writer = cv2.VideoWriter(str(args.output), cv2.VideoWriter_fourcc(*"mp4v"), args.fps, SIZE)
    if not writer.isOpened():
        raise RuntimeError("无法初始化 MP4 编码器")
    hold = max(1, int(args.hold * args.fps))
    fade = max(1, int(0.25 * args.fps))
    for index, current in enumerate(frames):
        for _ in range(hold):
            writer.write(current)
        if index + 1 < len(frames):
            following = frames[index + 1]
            for step in range(1, fade + 1):
                alpha = step / (fade + 1)
                writer.write(cv2.addWeighted(current, 1 - alpha, following, alpha, 0))
    writer.release()
    print(args.output.resolve())


if __name__ == "__main__":
    main()
