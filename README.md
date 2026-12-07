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

### Ubuntu Linux (x64)

The Linux builds are verified on Ubuntu 26.04 LTS. The bundled media tools require glibc 2.43 or later in both the `.deb` and the portable archive.

Download the `.deb` package. Open a terminal in the download directory and run:

```bash
sudo apt install ./claimspan-VERSION-amd64.deb
```

Replace `VERSION` with the downloaded version number. A portable `.tar.gz` archive is also available for builds that include one.

FFmpeg is bundled. You do not need to install Node.js or npm to run the application.

Local transcription requires a separate runtime and model download. On Ubuntu, it also requires the system `python3-venv` package. If it is not already installed, run this once:

```bash
sudo apt install python3-venv
```

In claimspan, open **Settings** and select **Setup / update local transcription**. The first transcription downloads the selected model. CPU transcription works on both platforms. A supported NVIDIA GPU can accelerate transcription.

## Documentation

The [user and developer guide](docs/GUIDE.md) covers Evidence Matrix, Research Chat, project archives, and building from source.

## Feedback

Found a bug or have a suggestion? Open an [issue](https://github.com/Myszyniak/claimspan/issues). For security problems, see [SECURITY.md](SECURITY.md).

## License

claimspan is free to use, including in professional and commercial work. Its source is available for inspection and auditing, but it is not open-source software. Modification and redistribution of the original software are restricted, subject to the terms of the license and applicable rights.

- [claimspan Source-Available License](LICENSE)
- [Third-party licenses and notices](THIRD_PARTY_NOTICES.md)
- [AI-assisted development](AI_USAGE.md)

