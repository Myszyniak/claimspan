#!/usr/bin/env python3
"""Create a deterministic local speech fixture with the installed eSpeak NG library."""

import ctypes
import ctypes.util
import pathlib
import sys
import wave


def main() -> int:
    if len(sys.argv) != 3:
        raise SystemExit("usage: synthesize-speech.py OUTPUT.wav TEXT")
    target = pathlib.Path(sys.argv[1])
    text = sys.argv[2]
    library = ctypes.util.find_library("espeak-ng")
    if not library:
        raise RuntimeError("libespeak-ng is unavailable")
    espeak = ctypes.CDLL(library)
    callback_type = ctypes.CFUNCTYPE(
        ctypes.c_int,
        ctypes.POINTER(ctypes.c_short),
        ctypes.c_int,
        ctypes.c_void_p,
    )
    chunks: list[bytes] = []

    @callback_type
    def callback(samples, count, _events):
        if samples and count > 0:
            chunks.append(ctypes.string_at(samples, count * 2))
        return 0

    espeak.espeak_Initialize.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
    espeak.espeak_Initialize.restype = ctypes.c_int
    espeak.espeak_SetSynthCallback.argtypes = [callback_type]
    espeak.espeak_SetVoiceByName.argtypes = [ctypes.c_char_p]
    espeak.espeak_SetParameter.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int]
    espeak.espeak_Synth.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_uint,
        ctypes.c_int,
        ctypes.c_uint,
        ctypes.c_uint,
        ctypes.POINTER(ctypes.c_uint),
        ctypes.c_void_p,
    ]
    espeak.espeak_Synchronize.restype = ctypes.c_int

    # AUDIO_OUTPUT_RETRIEVAL=1 and espeakRATE=1. A slower voice keeps the fixture
    # inside the requested 10-30 second window without any network TTS service.
    sample_rate = espeak.espeak_Initialize(1, 0, None, 0)
    if sample_rate <= 0:
        raise RuntimeError("eSpeak NG initialization failed")
    espeak.espeak_SetSynthCallback(callback)
    espeak.espeak_SetVoiceByName(b"en-us")
    espeak.espeak_SetParameter(1, 138, 0)
    payload = text.encode("utf-8") + b"\0"
    identifier = ctypes.c_uint(0)
    result = espeak.espeak_Synth(payload, len(payload), 0, 1, 0, 1, ctypes.byref(identifier), None)
    if result != 0:
        raise RuntimeError(f"eSpeak NG synthesis failed with code {result}")
    if espeak.espeak_Synchronize() != 0:
        raise RuntimeError("eSpeak NG synchronization failed")
    target.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(target), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(sample_rate)
        output.writeframes(b"".join(chunks))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
