# claimspan third-party component inventory

The public component and license inventory is maintained in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). It is regenerated from the
production dependency tree by `npm run compliance:notices` for every release.

Controlled FFmpeg recipes, pinned source hashes, binary provenance and license
texts live under `third_party/`. `npm run third-party:source` creates the Linux
and Electron corresponding-source archive. The native Windows release process
creates its matching Windows FFmpeg source ZIP with
`scripts/build-windows-third-party-source.ps1`.

Internal QA and audit workpapers are intentionally not distributed in this
source repository. Release artifacts, checksums and the matching source archive
are published together on the GitHub Releases page.
