"""Generate genuine bitstreams with PyAV encoders, not renamed containers."""
import json
import sys
from pathlib import Path
from fractions import Fraction
import av
import numpy as np

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=False)
records = []
for name, encoder, rate, frames in [
    ("genuine-mp3.mp3", "libmp3lame", 48000, 288000),
    ("genuine-hevc.mp4", "libx265", 10, 60),
    ("genuine-av1.mp4", "libsvtav1", 10, 60),
]:
    target = out / name
    with av.open(str(target), "w") as container:
        stream = container.add_stream(encoder, rate=rate)
        if encoder == "libmp3lame":
            stream.layout = "mono"
            for start in range(0, frames, 1152):
                n = min(1152, frames - start)
                samples = (.4 * np.sin(2 * np.pi * 440 * (np.arange(n) + start) / rate)).astype("float32")[None, :]
                frame = av.AudioFrame.from_ndarray(samples, format="fltp", layout="mono")
                frame.sample_rate = rate
                frame.time_base = Fraction(1, rate)
                frame.pts = start
                for packet in stream.encode(frame):
                    container.mux(packet)
        else:
            stream.width, stream.height, stream.pix_fmt = 256, 144, "yuv420p"
            stream.options = {"preset": "ultrafast", "x265-params": "pools=1:frame-threads=1:log-level=error"} if encoder == "libx265" else {"preset": "12", "svtav1-params": "lp=1"}
            for index in range(frames):
                pixels = np.zeros((144, 256, 3), dtype=np.uint8)
                pixels[:, :, 0] = (index * 5) % 255
                pixels[:, (index * 4) % 220:((index * 4) % 220) + 30, 1] = 255
                frame = av.VideoFrame.from_ndarray(pixels, format="rgb24")
                frame.pts = index
                frame.time_base = Fraction(1, rate)
                for packet in stream.encode(frame):
                    container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    with av.open(str(target)) as check:
        records.append({"file": name, "codec": {"libmp3lame": "mp3", "libx265": "hevc", "libsvtav1": "av1"}[encoder], "decoder": check.streams[0].codec_context.name, "bytes": target.stat().st_size})
(out / "manifest.json").write_text(json.dumps(records, indent=2))
print(json.dumps(records))
