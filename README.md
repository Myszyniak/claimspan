# claimspan

![claimspan — local video and audio analysis](build/branding/claimspan-readme-hero.svg)

claimspan is a free, local-first desktop application for researching video and audio. I built it to make it easier to go through long recordings, work with transcripts, connect evidence and keep track of findings without juggling several different tools.

It is designed for researchers, journalists, investigators and anyone who needs to analyse source material in detail.

- Import video or audio, generate transcripts locally or import existing subtitles.
- Work with time-linked segments, notes, sources and connections.
- Search research material, export clips from the original media and transfer projects as `.claimspan` archives.
- Use AI if you want to. The core research workflow does not require an AI provider, account or internet connection once the required local tools and models are installed.

Your projects are stored locally. Optional external AI integrations send the context required for your requests to the selected provider.

## Download and install

Get the latest available build from [GitHub Releases](https://github.com/Myszyniak/claimspan/releases).

### Windows (x64)

Windows 10 22H2 or newer.

Download the `-setup.exe` installer and run it. A portable executable is also available for builds that include one.

Unsigned builds may trigger a Windows SmartScreen warning. Check the published SHA-256 checksum before running the file.

### Linux x64 distro support builds

Download a package and its Linux SHA-256 manifest from [GitHub Releases](https://github.com/Myszyniak/claimspan/releases/latest). The [Linux packaging run](https://github.com/Myszyniak/claimspan/actions/workflows/ci.yml?query=branch%3Amain) includes the Ubuntu 22.04 installation and media check and the ABI report for each package. The bundled media tools target glibc 2.35.

| Package | Install from the download directory |
| --- | --- |
| DEB | `sudo apt install ./claimspan-0.6.31-1-amd64.deb` |
| RPM on Fedora | `sudo dnf install ./claimspan-0.6.31-1.x86_64.rpm` |
| RPM on openSUSE | `sudo zypper install ./claimspan-0.6.31-1.x86_64.rpm` |
| pacman | `sudo pacman -U ./claimspan-0.6.31-1-x86_64.pkg.tar.zst` |

Verify the SHA-256 of the local RPM before accepting Zypper's unsigned package prompt. The native packages add claimspan to the application menu.

Native installation and loader checks passed on Ubuntu 22.04, 24.04 and 26.04, Debian 12 and 13, Fedora 45, openSUSE Tumbleweed and Leap 16.1, Arch Linux and CachyOS. These checks cover installation, bundled media tools and library resolution. The portable launcher reports missing libraries and names the native package to install.

For CachyOS, download **`claimspan-0.6.31-linux-x64-portable.tar.gz`** from the release assets. Extract it in your file manager, open the extracted folder and double-click **claimspan**. You can move the entire folder and start it the same way. Start the native package if the portable launcher reports a sandbox restriction.

Video import, proxy generation and clip export use the bundled FFmpeg and ffprobe. Local transcription setup is available under **Settings → Setup / update local transcription**. APT recommends `python3-venv` for the system Python path. Fedora's RPM installs `python3-onnxruntime` for system Python 3.15. If a compatible system venv is unavailable, setup downloads pinned CPython 3.12.15. The first transcription downloads the selected model. NVIDIA acceleration has a separate setup button.

## Documentation

The [user and developer guide](docs/GUIDE.md) covers Evidence Matrix, Research Chat, project archives, and building from source.

## Feedback

Found a bug or have a suggestion? Open an [issue](https://github.com/Myszyniak/claimspan/issues). For security problems, see [SECURITY.md](SECURITY.md).

## License

claimspan is free to use, including in professional and commercial work. Its source is available for inspection and auditing, but it is not open-source software. Modification and redistribution of the original software are restricted, subject to the terms of the license and applicable rights.

- [claimspan Source-Available License](LICENSE)
- [Third-party licenses and notices](THIRD_PARTY_NOTICES.md)
- [AI-assisted development](AI_USAGE.md)

