#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
image='ubuntu@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb'
downloads=${CLAIMSPAN_FFMPEG_DOWNLOAD_ROOT:-/tmp/claimspan-third-party}
mkdir -p "$downloads"
docker run --rm --platform linux/amd64 --mount "type=bind,src=$root,dst=/repo" \
  --mount "type=bind,src=$downloads,dst=/downloads" \
  -e "BUILD_UID=$(id -u)" -e "BUILD_GID=$(id -g)" -e "BUILD_IMAGE=$image" \
  -e "CLAIMSPAN_BUILD_JOBS=${CLAIMSPAN_BUILD_JOBS:-8}" -e DEBIAN_FRONTEND=noninteractive \
  "$image" bash -euc '
    apt-get update
    apt-get install -y --no-install-recommends build-essential binutils pkg-config curl ca-certificates xz-utils bzip2
    export CFLAGS="-O2 -march=x86-64 -mtune=generic" CLAIMSPAN_FFMPEG_DOWNLOAD_ROOT=/downloads
    setpriv --reuid="$BUILD_UID" --regid="$BUILD_GID" --clear-groups bash /repo/third_party/ffmpeg/build-linux-x64.sh
    {
      printf "\nBuild environment:\nContainer: %s\n" "$BUILD_IMAGE"
      cc --version | sed -n "1p"
      ld --version | sed -n "1p"
      dpkg-query -W gcc libc6 libc6-dev binutils pkg-config
      printf "CFLAGS: %s\n" "$CFLAGS"
    } >> /repo/third_party/ffmpeg/linux-x64/BUILD_INFO.txt
  '
