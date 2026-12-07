"""Deterministic isolated speech fixture: real local eSpeak voice + measured noise."""
import ctypes, ctypes.util, json, math, pathlib, random, struct, sys, wave

output, voice, text, snr = sys.argv[1:]
lib = ctypes.CDLL(ctypes.util.find_library('espeak-ng'))
callback_type = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(ctypes.c_short), ctypes.c_int, ctypes.c_void_p)
chunks = []
@callback_type
def callback(samples, count, events):
    if samples and count > 0: chunks.append(ctypes.string_at(samples, count * 2))
    return 0
lib.espeak_Initialize.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
lib.espeak_Initialize.restype = ctypes.c_int
lib.espeak_SetSynthCallback.argtypes = [callback_type]
lib.espeak_SetVoiceByName.argtypes = [ctypes.c_char_p]
lib.espeak_SetParameter.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int]
lib.espeak_Synth.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint, ctypes.c_int, ctypes.c_uint, ctypes.c_uint, ctypes.POINTER(ctypes.c_uint), ctypes.c_void_p]
rate = lib.espeak_Initialize(1, 0, None, 0)
assert rate > 0
lib.espeak_SetSynthCallback(callback)
assert lib.espeak_SetVoiceByName(voice.encode()) == 0
lib.espeak_SetParameter(1, 130, 0)
payload = text.encode() + b'\0'
identifier = ctypes.c_uint()
assert lib.espeak_Synth(payload, len(payload), 0, 1, 0, 1, ctypes.byref(identifier), None) == 0
assert lib.espeak_Synchronize() == 0
raw = b''.join(chunks)
samples = list(struct.unpack('<' + 'h' * (len(raw)//2), raw))
rms = math.sqrt(sum(x*x for x in samples) / len(samples))
noise_rms = 0 if snr == 'clean' else rms / (10 ** (float(snr)/20))
rng = random.Random(20261130)
noise = [rng.gauss(0, noise_rms) for _ in samples]
mixed = [max(-32768, min(32767, round(x+n))) for x,n in zip(samples,noise)]
target = pathlib.Path(output)
target.parent.mkdir(parents=True, exist_ok=True)
with wave.open(str(target),'wb') as out:
    out.setnchannels(1); out.setsampwidth(2); out.setframerate(rate)
    out.writeframes(struct.pack('<' + 'h'*len(mixed),*mixed))
print(json.dumps({'file':output,'voice':voice,'expected':text,'seconds':len(samples)/rate,'sampleRate':rate,'speechRms':rms,'requestedSnrDb':snr,'actualNoiseRms':math.sqrt(sum(x*x for x in noise)/len(noise))},ensure_ascii=False))
