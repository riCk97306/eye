"""ASCII art converter for images and videos (Color & B&W).

- Image input -> saves & shows the ASCII image (.png) AND saves a moving-character ASCII video (.mp4)
- Video input -> saves & shows the ASCII video (.mp4, preserving audio)
- Supports both Color and B&W modes (--style color|bw or interactive prompt)
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}
VIDEO_EXTS = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".m4v", ".gif"}

# Balanced character pool; sorted by actual ink coverage at startup
RAW_CHARS = " .,:;~-+*!iIlrvcxoa0OZX#%&B$@"

# Clearly visible, readable character size (not tiny)
CW = 8
CH = 11


def load_font(size: int = 10) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Load a crisp monospace font with cross-platform fallbacks."""
    for name in (
        "consolab.ttf",
        "consola.ttf",
        "DejaVuSansMono-Bold.ttf",
        "DejaVuSansMono.ttf",
        "Menlo.ttc",
        "courbd.ttf",
        "cour.ttf",
    ):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def build_atlas(cw: int = CW, ch: int = CH) -> tuple[np.ndarray, np.ndarray]:
    """Render glyph masks and sort them monotonically by ink coverage."""
    font = load_font(size=max(ch - 1, 8))
    rendered: list[tuple[float, np.ndarray]] = []
    for ch_char in RAW_CHARS:
        im = Image.new("L", (cw, ch), 0)
        ImageDraw.Draw(im).text((cw // 2, ch // 2), ch_char, font=font, fill=255, anchor="mm")
        arr = np.asarray(im, dtype=np.float32) / 255.0
        rendered.append((float(arr.mean()), arr))

    sorted_glyphs = [rendered[0]] + sorted(rendered[1:], key=lambda item: item[0])
    atlas = np.stack([item[1] for item in sorted_glyphs], axis=0)
    cov = np.array([item[0] for item in sorted_glyphs], dtype=np.float32)
    return atlas, cov


def compute_grid(img_w: int, img_h: int, cols: int) -> tuple[int, int, int, int]:
    """Compute (cols, rows, out_w, out_h) preserving aspect ratio with even video dimensions."""
    rows = max(int(round(cols * CW * (img_h / max(img_w, 1)) / CH)), 1)
    out_w = max(((cols * CW) // 2) * 2, 2)
    out_h = max(((rows * CH) // 2) * 2, 2)
    return cols, rows, out_w, out_h


def prepare_cell_data(
    frame_bgr: np.ndarray,
    cols: int,
    rows: int,
    num_chars: int,
    bw: bool,
) -> tuple[np.ndarray, np.ndarray]:
    """Downsample frame to grid and return (glyph_indices, cell_colors_float32)."""
    small = cv2.resize(frame_bgr, (cols, rows), interpolation=cv2.INTER_AREA)
    blurred = cv2.GaussianBlur(small, (0, 0), 1.0)
    crisp = cv2.addWeighted(small, 1.15, blurred, -0.15, 0)

    lum = cv2.cvtColor(crisp, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    idx = np.clip(np.round(lum * (num_chars - 1)), 0, num_chars - 1).astype(np.int32)

    if bw:
        gray_3ch = np.repeat((lum * 255.0)[..., None], 3, axis=2)
        return idx, gray_3ch
    return idx, crisp.astype(np.float32)


def render_static_frame(
    frame_bgr: np.ndarray,
    atlas: np.ndarray,
    cov: np.ndarray,
    cols: int,
    rows: int,
    out_w: int,
    out_h: int,
    bw: bool,
) -> np.ndarray:
    """Render a crisp, well-lit ASCII frame (Color or B&W)."""
    idx, cell_col = prepare_cell_data(frame_bgr, cols, rows, len(atlas), bw)
    mask = atlas[idx].transpose(0, 2, 1, 3).reshape(rows * CH, cols * CW, 1)
    col = np.repeat(np.repeat(cell_col, CH, axis=0), CW, axis=1)

    if bw:
        # Pure black background with luminous white/silver characters
        fg = np.clip(col * 1.45, 0.0, 255.0)
        ascii_bgr = np.clip(fg * mask, 0.0, 255.0).astype(np.uint8)
    else:
        bg_ratio = 0.36
        cell_cov = np.maximum(cov[idx], 0.10)
        fg_gain = np.clip((1.0 - bg_ratio * (1.0 - cell_cov)) / cell_cov, 1.0, 2.3)
        fg_gain_full = np.repeat(np.repeat(fg_gain[..., None], CH, axis=0), CW, axis=1)

        bg = col * bg_ratio
        fg = np.clip(col * fg_gain_full, 0.0, 255.0)
        ascii_bgr = np.clip(bg * (1.0 - mask) + fg * mask, 0.0, 255.0).astype(np.uint8)

    return ascii_bgr[:out_h, :out_w]


def build_motion_state(rows: int, cols: int, w_full: int, h_full: int, intro_dur: float = 2.0) -> dict[str, np.ndarray]:
    """Create scatter-to-gather particle positions and living character shimmer phases."""
    rng = np.random.default_rng(42)
    gy, gx = np.mgrid[0:rows, 0:cols]
    gx = gx * CW
    gy = gy * CH
    sx = rng.integers(0, max(w_full - CW, 1), size=(rows, cols))
    sy = rng.integers(0, max(h_full - CH, 1), size=(rows, cols))

    cy, cx = (rows - 1) / 2.0, (cols - 1) / 2.0
    dist = np.sqrt(((np.arange(rows)[:, None] - cy) / max(cy, 1.0)) ** 2 + ((np.arange(cols)[None, :] - cx) / max(cx, 1.0)) ** 2)
    dist_norm = dist / max(float(dist.max()), 1e-6)
    delay = (1.0 - dist_norm) * (intro_dur * 0.35) + rng.random((rows, cols)) * (intro_dur * 0.25)

    return {
        "gx": gx,
        "gy": gy,
        "sx": sx,
        "sy": sy,
        "delay": delay.astype(np.float32),
        "move_dur": np.float32(intro_dur * 0.45),
        "phase": rng.random((rows, cols)).astype(np.float32) * (2.0 * np.pi),
    }


def render_moving_ascii_frame(
    frame_bgr: np.ndarray,
    atlas: np.ndarray,
    cov: np.ndarray,
    state: dict[str, np.ndarray],
    t: float,
    cols: int,
    rows: int,
    out_w: int,
    out_h: int,
    bw: bool,
) -> np.ndarray:
    """Render one animated frame where ASCII characters gather from scatter and shimmer/drift."""
    w_full, h_full = cols * CW, rows * CH
    idx, cell_col = prepare_cell_data(frame_bgr, cols, rows, len(atlas), bw)

    # Living character shimmer + subtle character cycling in midtones
    shimmer = 1.0 + 0.14 * np.sin(t * 4.5 + state["phase"])
    idx_anim = np.clip(idx + np.rint(0.6 * np.sin(t * 3.0 + state["phase"])).astype(np.int32), 0, len(atlas) - 1)
    idx_anim = np.where(idx == 0, 0, idx_anim)

    progress = np.clip((t - state["delay"]) / state["move_dur"], 0.0, 1.0)
    ease = (1.0 - progress) ** 3

    if np.all(progress >= 1.0):
        mask = atlas[idx_anim].transpose(0, 2, 1, 3).reshape(h_full, w_full, 1)
        col = np.repeat(np.repeat(cell_col * shimmer[..., None], CH, axis=0), CW, axis=1)
        if bw:
            fg = np.clip(col * 1.45, 0.0, 255.0)
            frame = fg * mask
        else:
            bg_ratio = 0.36
            cell_cov = np.maximum(cov[idx_anim], 0.10)
            fg_gain = np.clip((1.0 - bg_ratio * (1.0 - cell_cov)) / cell_cov, 1.0, 2.3)
            fg_gain_full = np.repeat(np.repeat(fg_gain[..., None], CH, axis=0), CW, axis=1)
            frame = (col * bg_ratio) * (1.0 - mask) + np.clip(col * fg_gain_full, 0.0, 255.0) * mask
    else:
        frame = np.zeros((h_full, w_full, 3), dtype=np.float32)
        px = np.rint(state["gx"] + (state["sx"] - state["gx"]) * ease).astype(np.int32)
        py = np.rint(state["gy"] + (state["sy"] - state["gy"]) * ease).astype(np.int32)
        fg_scale = 1.45 if bw else 1.55

        active_r, active_c = np.nonzero(progress > 0.0)
        for r, c in zip(active_r, active_c):
            x, y = int(px[r, c]), int(py[r, c])
            if 0 <= x <= w_full - CW and 0 <= y <= h_full - CH:
                ch_col = cell_col[r, c] * shimmer[r, c] * fg_scale
                frame[y : y + CH, x : x + CW] += atlas[idx_anim[r, c]][..., None] * ch_col

        if not bw:
            bg_fade = np.clip((progress - 0.72) / 0.28, 0.0, 1.0) * 0.36
            if np.any(bg_fade > 0.0):
                bg_small = cell_col * bg_fade[..., None]
                frame += np.repeat(np.repeat(bg_small, CH, axis=0), CW, axis=1) * 0.65

    out = np.clip(frame, 0.0, 255.0).astype(np.uint8)
    glow = cv2.GaussianBlur(out, (0, 0), 2.5)
    out = cv2.addWeighted(out, 1.0, glow, 0.22, 0)
    return out[:out_h, :out_w]


def fit_window(title: str, w: int, h: int, max_w: int = 1200, max_h: int = 800) -> None:
    """Create a resizable preview window sized to fit comfortably on screen."""
    cv2.namedWindow(title, cv2.WINDOW_NORMAL)
    scale = min(1.0, max_w / max(w, 1), max_h / max(h, 1))
    cv2.resizeWindow(title, max(int(w * scale), 200), max(int(h * scale), 200))


def show_image(title: str, img_bgr: np.ndarray) -> None:
    """Display the rendered ASCII image until closed or a key is pressed."""
    h, w = img_bgr.shape[:2]
    fit_window(title, w, h)
    cv2.imshow(title, img_bgr)
    while True:
        if cv2.waitKey(50) != -1 or cv2.getWindowProperty(title, cv2.WND_PROP_VISIBLE) < 1:
            break
    cv2.destroyAllWindows()


def _has_audio_stream(video_path: Path) -> bool:
    """Return True if the video contains at least one audio stream."""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return False
    res = subprocess.run(
        [ffprobe, "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", str(video_path)],
        capture_output=True,
        text=True,
    )
    return res.returncode == 0 and bool(res.stdout.strip())


class VideoWriter:
    """Writes rendered BGR frames to H.264 MP4 via ffmpeg (with OpenCV fallback)."""

    def __init__(self, output_path: Path, width: int, height: int, fps: float, audio_src: Path | None = None) -> None:
        self.ffmpeg = shutil.which("ffmpeg")
        self._proc: subprocess.Popen[bytes] | None = None
        self._cv: cv2.VideoWriter | None = None
        output_path.parent.mkdir(parents=True, exist_ok=True)

        if self.ffmpeg:
            cmd = [
                self.ffmpeg,
                "-y",
                "-loglevel",
                "error",
                "-f",
                "rawvideo",
                "-vcodec",
                "rawvideo",
                "-pix_fmt",
                "bgr24",
                "-s",
                f"{width}x{height}",
                "-r",
                f"{fps:.6f}",
                "-i",
                "-",
            ]
            if audio_src is not None and _has_audio_stream(audio_src):
                cmd += ["-i", str(audio_src), "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-shortest"]
            cmd += [
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "17",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                str(output_path),
            ]
            self._proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
        else:
            fourcc = cv2.VideoWriter_fourcc(*"mp4v")
            self._cv = cv2.VideoWriter(str(output_path), fourcc, fps, (width, height))
            if not self._cv.isOpened():
                raise RuntimeError(f"Could not open video writer for {output_path}")

    def write(self, frame_bgr: np.ndarray) -> None:
        if self._proc is not None:
            assert self._proc.stdin is not None
            self._proc.stdin.write(frame_bgr.tobytes())
        elif self._cv is not None:
            self._cv.write(frame_bgr)

    def close(self) -> None:
        if self._proc is not None:
            if self._proc.stdin is not None:
                self._proc.stdin.close()
            ret = self._proc.wait()
            if ret != 0:
                raise RuntimeError(f"ffmpeg failed with exit code {ret}")
        elif self._cv is not None:
            self._cv.release()


def convert_image(
    input_path: Path,
    img_out: Path,
    vid_out: Path,
    cols: int,
    bw: bool,
    show: bool,
    seconds: float = 15.0,
) -> None:
    """Save & show the ASCII image, and also download a moving-code ASCII MP4 video."""
    pil_img = ImageOps.exif_transpose(Image.open(input_path)).convert("RGB")
    img_bgr = cv2.cvtColor(np.asarray(pil_img), cv2.COLOR_RGB2BGR)

    cols, rows, out_w, out_h = compute_grid(img_bgr.shape[1], img_bgr.shape[0], cols)
    atlas, cov = build_atlas()

    # 1. Save static ASCII image
    ascii_img = render_static_frame(img_bgr, atlas, cov, cols, rows, out_w, out_h, bw)
    img_out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(img_out), ascii_img)
    print(f"Saved ASCII image -> {img_out}")

    # 2. Save moving-character ASCII video (scatter-to-gather + subtle living shimmer)
    fps = 30.0
    duration = max(seconds, 0.5)
    total_frames = int(round(fps * duration))
    intro_dur = min(2.5, duration * 0.4)
    state = build_motion_state(rows, cols, cols * CW, rows * CH, intro_dur=intro_dur)
    writer = VideoWriter(vid_out, out_w, out_h, fps)
    try:
        for f in range(total_frames):
            frame = render_moving_ascii_frame(img_bgr, atlas, cov, state, f / fps, cols, rows, out_w, out_h, bw)
            writer.write(frame)
            if (f + 1) % 30 == 0 or f + 1 == total_frames:
                pct = int(round((f + 1) * 100 / total_frames))
                print(f"\rCreating moving ASCII video ({duration:.0f}s): {pct}%", end="", flush=True)
    finally:
        writer.close()
    print(f"\nSaved moving ASCII video -> {vid_out}")

    if show:
        show_image(f"ASCII Image - {input_path.name}", ascii_img)


def convert_video(
    input_path: Path,
    vid_out: Path,
    cols: int,
    bw: bool,
    show: bool,
    max_seconds: float | None = None,
) -> None:
    """Save & show a converted ASCII video (Color or B&W, preserving audio)."""
    cap = cv2.VideoCapture(str(input_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video: {input_path}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    if fps <= 0 or np.isnan(fps):
        fps = 30.0

    src_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    src_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    max_frames = int(round(max_seconds * fps)) if (max_seconds is not None and max_seconds > 0) else None

    cols, rows, out_w, out_h = compute_grid(src_w, src_h, cols)
    atlas, cov = build_atlas()
    writer = VideoWriter(vid_out, out_w, out_h, float(fps), audio_src=input_path)

    win_title = f"ASCII Video - {input_path.name} (ESC to stop)"
    if show:
        fit_window(win_title, out_w, out_h)

    frame_idx = 0
    try:
        while True:
            if max_frames is not None and frame_idx >= max_frames:
                break
            ret, frame_bgr = cap.read()
            if not ret:
                break

            ascii_frame = render_static_frame(frame_bgr, atlas, cov, cols, rows, out_w, out_h, bw)
            writer.write(ascii_frame)
            frame_idx += 1

            if show:
                cv2.imshow(win_title, ascii_frame)
                if (cv2.waitKey(1) & 0xFF) == 27 or cv2.getWindowProperty(win_title, cv2.WND_PROP_VISIBLE) < 1:
                    break

            if frame_idx % max(int(round(fps)), 1) == 0:
                if total_frames > 0:
                    pct = min(int(round(frame_idx * 100 / total_frames)), 100)
                    print(f"\rRendering video: {pct}% ({frame_idx}/{total_frames})", end="", flush=True)
                else:
                    print(f"\rRendering video: frame {frame_idx}", end="", flush=True)
    finally:
        cap.release()
        writer.close()
        if show:
            cv2.destroyAllWindows()

    print(f"\nSaved ASCII video ({frame_idx} frames) -> {vid_out}")


def pick_file_and_style() -> tuple[Path | None, str]:
    """Open file picker and ask Color vs B&W when run without CLI arguments."""
    import tkinter as tk
    from tkinter import filedialog, messagebox

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    selected = filedialog.askopenfilename(
        title="Select an Image or Video",
        filetypes=[
            ("Media files", "*.png *.jpg *.jpeg *.webp *.bmp *.tif *.tiff *.mp4 *.mov *.avi *.mkv *.webm *.gif"),
            ("Images", "*.png *.jpg *.jpeg *.webp *.bmp *.tif *.tiff"),
            ("Videos", "*.mp4 *.mov *.avi *.mkv *.webm *.gif"),
            ("All files", "*.*"),
        ],
    )
    if not selected:
        root.destroy()
        return None, "color"

    use_bw = messagebox.askyesno("Style Option", "Render in Black & White (B&W)?\n\nYes = B&W\nNo = Color")
    root.destroy()
    return Path(selected), ("bw" if use_bw else "color")


def main() -> None:
    parser = argparse.ArgumentParser(description="ASCII art converter for images and videos (Color & B&W).")
    parser.add_argument("input", nargs="?", help="Path to an image or video (opens file picker if omitted)")
    parser.add_argument("-o", "--output", default=None, help="Output base path or directory")
    parser.add_argument("--style", choices=("color", "bw"), default=None, help="Render style: color or bw (default: color)")
    parser.add_argument("--bw", action="store_true", help="Shortcut for --style bw")
    parser.add_argument("--cols", type=int, default=120, help="ASCII column count (default: 120)")
    parser.add_argument("--seconds", type=float, default=None, help="Output video duration in seconds (default: 15s for images, full length for videos)")
    parser.add_argument("--no-show", action="store_true", help="Save outputs without opening a display window")
    args = parser.parse_args()

    if args.input:
        input_path = Path(args.input).expanduser().resolve()
        style = "bw" if args.bw else (args.style or "color")
    else:
        input_path, picked_style = pick_file_and_style()
        if input_path is None:
            return
        style = "bw" if args.bw else (args.style or picked_style)

    if not input_path.exists():
        raise SystemExit(f"File not found: {input_path}")

    bw = style == "bw"
    tag = "ascii_bw" if bw else "ascii_color"
    ext = input_path.suffix.lower()
    show = not args.no_show

    if args.output:
        out_base = Path(args.output).expanduser().resolve()
        if out_base.suffix:
            img_out = out_base.with_suffix(".png")
            vid_out = out_base.with_suffix(".mp4")
        else:
            img_out = out_base / f"{input_path.stem}_{tag}.png"
            vid_out = out_base / f"{input_path.stem}_{tag}.mp4"
    else:
        img_out = input_path.with_name(f"{input_path.stem}_{tag}.png")
        vid_out = input_path.with_name(f"{input_path.stem}_{tag}.mp4")

    if ext in IMAGE_EXTS:
        img_seconds = 15.0 if args.seconds is None else args.seconds
        convert_image(input_path, img_out, vid_out, args.cols, bw, show, seconds=img_seconds)
    elif ext in VIDEO_EXTS:
        convert_video(input_path, vid_out, args.cols, bw, show, max_seconds=args.seconds)
    else:
        raise SystemExit(f"Unsupported file type '{ext}'. Upload an image or video.")


if __name__ == "__main__":
    main()
