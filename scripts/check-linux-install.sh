#!/usr/bin/env bash
set -euo pipefail
shopt -s globstar nullglob dotglob

# These transactions are destructive to the tested package. Use a fresh container.
[[ -f /.dockerenv && $EUID -eq 0 ]] || { echo 'Run as root inside a disposable Docker container.' >&2; exit 2; }
package="$(realpath "$1")"
checksum="$2"
mode="$3"
previous="${4:-}"
[[ "$mode" == default || "$mode" == minimal ]]
printf '%s  %s\n' "$checksum" "$package" | sha256sum --check
cat /etc/os-release
uname -mrv
getconf GNU_LIBC_VERSION

case "$package" in
  *.deb)
    export DEBIAN_FRONTEND=noninteractive
    install=(apt-get -y install)
    [[ "$mode" == default ]] || install+=(--no-install-recommends)
    installed=(dpkg-query -W -f='${Status} ${Version}\n' claimspan)
    removed=(apt-get -y purge claimspan)
    dpkg-deb -I "$package"
    apt-get update
    ;;
  *.rpm)
    if command -v dnf >/dev/null; then
      install=(dnf -y install)
      [[ "$mode" == default ]] || install+=(--setopt=install_weak_deps=False)
      removed=(dnf -y remove claimspan)
    else
      # Only the local, checksum-verified CI RPM is unsigned. Keep repository checks.
      install=(zypper --non-interactive install --allow-unsigned-rpm)
      [[ "$mode" == default ]] || install+=(--no-recommends)
      removed=(zypper --non-interactive remove claimspan)
      zypper --non-interactive refresh
    fi
    installed=(rpm -q claimspan)
    rpm -qpR "$package"
    ;;
  *.pkg.tar.zst)
    install=(pacman --noconfirm -U)
    installed=(pacman -Qi claimspan)
    removed=(pacman --noconfirm -R claimspan)
    bsdtar -xOf "$package" .PKGINFO
    pacman-key --init
    pacman --noconfirm -Syu
    ;;
  *) echo "Unsupported package: $package" >&2; exit 2 ;;
esac

for tool in claimspan ffmpeg node; do
  if command -v "$tool"; then echo "Expected a clean system without $tool" >&2; exit 1; fi
done
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
if [[ -n "$previous" ]]; then
  "${install[@]}" "$previous"
  "${installed[@]}"
fi
mkdir -p "$tmp/Workspace с пробелами/projects"
echo 'synthetic workspace' > "$tmp/Workspace с пробелами/projects/notes.txt"
"${install[@]}" "$package"
"${installed[@]}"

app=/opt/claimspan
ffmpeg="$app/resources/third_party/ffmpeg/linux-x64/ffmpeg"
ffprobe="$app/resources/third_party/ffmpeg/linux-x64/ffprobe"
[[ "$(readlink -f "$(command -v claimspan)")" == "$app/claimspan" ]]
[[ "$(stat -c '%U:%G %a' "$app/chrome-sandbox")" == 'root:root 4755' ]]
desktop=/usr/share/applications/claimspan.desktop
desktop-file-validate "$desktop"
grep -Fq 'application/x-claimspan' "$desktop"
grep -Fq 'application/x-claimspan' /usr/share/mime/packages/claimspan.xml
test -r /usr/share/icons/hicolor/48x48/mimetypes/application-x-claimspan.png

for file in "$app" "$app"/**/*; do
  [[ ! -L "$file" ]] || continue
  read -r owner group mode_bits < <(stat -c '%u %g %a' "$file")
  [[ "$owner:$group" == 0:0 && $((8#$mode_bits & 022)) -eq 0 ]]
  [[ -f "$file" ]] || continue
  [[ "$(od -An -tx1 -N4 "$file" | tr -d ' \n')" == '7f454c46' ]] || continue
  echo "Loader check for $file"
  dependencies="$(ldd "$file" 2>&1)" || { echo "$dependencies"; exit 1; }
  printf '%s\n' "$dependencies"
  [[ "$dependencies" != *'not found'* ]]
done

media_dir="$(dirname "$ffmpeg")"
(cd "$media_dir" && sha256sum --check SHA256SUMS)
[[ "$(cat "$media_dir/SHA256SUMS")" == "$(cat /qa/media-sha256)" ]]
"$ffmpeg" -version
"$ffprobe" -version
fixture="$tmp/Синтетическое видео.mp4"
"$ffmpeg" -nostdin -v error -f lavfi -i testsrc2=size=1280x720:rate=24 \
  -f lavfi -i sine=frequency=440:sample_rate=48000 -t 2 -c:v libx264 -c:a aac "$fixture"
streams="$("$ffprobe" -v error -show_entries stream=codec_name,width,height -of compact=p=0 "$fixture")"
printf '%s\n' "$streams"
[[ "$streams" == *'codec_name=h264|width=1280|height=720'* && "$streams" == *'codec_name=aac'* ]]

"${removed[@]}"
[[ ! -e /usr/bin/claimspan && ! -L /usr/bin/claimspan ]]
[[ ! -e "$app/claimspan" && ! -e "$desktop" && ! -e /usr/share/mime/packages/claimspan.xml ]]
[[ "$(cat "$tmp/Workspace с пробелами/projects/notes.txt")" == 'synthetic workspace' ]]
echo "PASS $mode install, loader resolution, bundled video encoding, removal and workspace preservation"
