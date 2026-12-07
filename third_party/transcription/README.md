# Managed transcription runtimes

claimspan creates a replaceable transcription environment under the selected
workspace. Environments, downloaded models, and optional CUDA libraries are
rebuildable resources: they are outside project archives and are never part of
authoritative research data.

On Linux x64, setup prefers an isolated venv with system Python 3.10 through
3.14. APT recommends `python3-venv`. Fedora with system Python 3.15 uses the
RPM-managed `python3-onnxruntime` in an environment created with
`/usr/bin/python3 -m venv --system-site-packages`. Setup verifies that the ONNX
module belongs to the Fedora package.

When a compatible system venv cannot be created, the bundled uv bootstrap
installs pinned CPython 3.12.15 under the workspace runtime. Each Linux CPU
configuration uses a version- and hash-locked set of wheels. Setup checks
the new environment before making it active. CPU uses int8. Optional Linux
CUDA setup uses a separate hash lock for cuBLAS, cuDNN and NVRTC.

Windows x64 uses an app-managed CPython 3.12 runtime obtained through the
bundled, checksum-verified uv bootstrap. Its Windows-specific wheel graph is
fully version- and hash-locked and uses native `Scripts\python.exe` semantics.
CPU int8 is the mandatory baseline. Optional CUDA 12/cuBLAS/cuDNN 9 libraries
stay inside the rebuildable runtime and are added only to transcription
child-process search paths; a failed accelerator setup or inference always
falls back to CPU. Neither the managed environment nor speech models are
included in the base installer.

The Windows settings panel exposes a separate optional acceleration setup.
It first requires an NVIDIA device, installs the hash-locked official
`nvidia-cublas-cu12` and `nvidia-cudnn-cu12` wheels into the active rebuildable
runtime, and changes `PATH` only for transcription child processes. CUDA is not
reported healthy until a bundled local tone has completed a real `tiny.en`
model inference. Any setup or inference failure leaves CPU int8 available.

Regenerate the optional Windows CUDA lock natively on Windows x64:

```powershell
uv pip compile third_party/transcription/requirements-windows-cuda.in `
  --python-version 3.12.15 --python-platform x86_64-pc-windows-msvc `
  --only-binary :all: --generate-hashes --no-emit-index-url `
  --output-file third_party/transcription/requirements-windows-cuda-win32-x64.lock
```
