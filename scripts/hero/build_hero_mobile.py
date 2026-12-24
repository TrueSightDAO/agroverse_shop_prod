#!/usr/bin/env python3
"""Build the portrait (9:16) hero loop for agroverse.shop mobile.

Cut: hero-mobile, variant: agroverse, v1.
Ladder (MEDIA_ARCHIVE_PIPELINE.md): clips (S3 raw originals) -> BEATS -> segments -> cut
-> master (1080x1920) -> share copy (720x1280 web loop, no audio).

Source clips are iPhone HLG (arib-std-b67 / bt2020) shot in portrait; they are tonemapped
to SDR bt709 so they match the existing landscape hero on desktop.
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "src")
OUT = os.path.join(HERE, "out")
os.makedirs(OUT, exist_ok=True)

FONT_REG = "/usr/share/fonts/opentype/urw-base35/NimbusSans-Regular.otf"

# (beat name, source key, archive id, in-point s, duration s)
BEATS = [
    ("pod-cut",   "pod",  "raw/fernando-carla/IMG_0400.MOV",        4.0, 2.4),
    ("pod-open",  "pod",  "raw/fernando-carla/IMG_0400.MOV",       16.3, 2.2),
    ("drying",    "dry",  "raw/cleide/IMG_4861.MOV",                3.5, 2.4),
    ("seedlings", "seed", "raw/cacau-na-veia-pacaje/IMG_9555.MOV",  0.3, 2.4),
    ("chocolate", "choc", "raw/cleide/IMG_4921.MOV",                6.2, 2.4),
    ("roda",      "roda", "raw/event-media/IMG_5617.MOV",           1.0, 2.8),
    ("cup",       "cup",  "raw/event-media/IMG_4027.MOV",           2.5, 2.6),
]

# Caption groups: (first beat index, last beat index, small line, large line).
# Same copy as the desktop landscape hero so both viewports tell one story.
COPY = {
    "agroverse": [
        (0, 2, "For Gourmet-Grade", "Cacau Beans"),
        (3, 4, "From", "Tree To Bar"),
        (5, 5, "Enabling", "Community Gatherings"),
        (6, 6, "And", "Holistic Experiences"),
    ]
}

W, H = 1080, 1920


def probe_duration(path):
    out = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]
    )
    return float(out)


def assert_plan(variant):
    caps = COPY[variant]
    covered = []
    for a, b, small, large in caps:
        covered.extend(range(a, b + 1))
        for t in (small, large):
            assert "\\u" not in t and "\\\\" not in t, f"escape in caption {t!r}"
            assert not any(ord(c) > 0x2FFF for c in t), f"CJK in Agroverse caption {t!r}"
    assert covered == list(range(len(BEATS))), "every beat must sit in exactly one caption group"
    for name, key, _, start, dur in BEATS:
        src = os.path.join(SRC, f"{key}.mov")
        assert os.path.exists(src), f"missing clip {src}"
        total = probe_duration(src)
        assert start + dur <= total - 0.05, f"{name}: asks {start}+{dur}s of a {total:.2f}s clip"


TONEMAP = (
    "zscale=tin=arib-std-b67:pin=bt2020:min=bt2020nc:t=linear:npl=203,"
    "format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,"
    "zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
)


def render_segments():
    segs = []
    for i, (name, key, _, start, dur) in enumerate(BEATS):
        seg = os.path.join(OUT, f"seg{i}_{name}.mp4")
        vf = (
            f"{TONEMAP},scale={W}:{H}:force_original_aspect_ratio=increase,"
            f"crop={W}:{H},fps=30,setsar=1"
        )
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-ss", str(start), "-i", os.path.join(SRC, f"{key}.mov"),
             "-t", str(dur), "-an", "-vf", vf, "-c:v", "libx264", "-preset", "medium", "-crf", "16",
             "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", seg],
            check=True,
        )
        segs.append(seg)
    return segs


def esc(t):
    return t.replace("\\", "\\\\").replace(":", "\\:").replace("'", "’")


def caption_filters(variant):
    starts = [0.0]
    for _, _, _, _, d in BEATS:
        starts.append(starts[-1] + d)
    f = []
    for a, b, small, large in COPY[variant]:
        t0, t1 = starts[a], starts[b + 1]
        en = f"enable='between(t,{t0:.3f},{t1 - 0.001:.3f})'"
        common = f"fontfile={FONT_REG}:fontcolor=white:shadowcolor=black@0.55:shadowx=2:shadowy=2:x=(w-text_w)/2"
        f.append(f"drawtext={common}:text='{esc(small)}':fontsize=58:y=h*0.40:{en}")
        f.append(f"drawtext={common}:text='{esc(large)}':fontsize=84:y=h*0.40+78:{en}")
    return ",".join(f), starts[-1]


def main():
    variant = "agroverse"
    assert_plan(variant)
    segs = render_segments()
    lst = os.path.join(OUT, "concat.txt")
    with open(lst, "w") as fh:
        fh.writelines(f"file '{s}'\n" for s in segs)
    caps, total = caption_filters(variant)
    master = os.path.join(OUT, f"hero-mobile-{variant}-v1-master.mp4")
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-vf", caps,
         "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p",
         "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
         "-movflags", "+faststart", "-an", master],
        check=True,
    )
    share = os.path.join(OUT, f"hero-mobile-{variant}-v1-share.mp4")
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-i", master, "-vf", "scale=720:1280",
         "-c:v", "libx264", "-preset", "slow", "-crf", "26", "-maxrate", "2.2M", "-bufsize", "4.4M",
         "-profile:v", "high", "-pix_fmt", "yuv420p",
         "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
         "-movflags", "+faststart", "-an", share],
        check=True,
    )
    for s in segs:
        os.remove(s)
    print(json.dumps({"master": master, "share": share, "duration_s": round(total, 2),
                      "share_bytes": os.path.getsize(share)}, indent=1))


if __name__ == "__main__":
    sys.exit(main())
