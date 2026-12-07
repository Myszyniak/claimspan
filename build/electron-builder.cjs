const targets = require('../src/shared/mediaTargets.json');
const packageJson = require('../package.json');
const path = require('node:path');
const original = packageJson.build;
const targetKey = process.env.CLAIMSPAN_BUILD_TARGET || process.platform + '-' + process.arch;
const target = targets[targetKey];
if (!target) throw new Error('No controlled media-tool mapping for this target.');
const extraResources = [{ from: target.directory, to: target.directory, filter: [target.ffmpeg, target.ffprobe, 'BUILD_INFO.txt', 'SHA256SUMS'] }, ...original.extraResources.slice(1)];
const config = { ...original, extraResources };
if (targetKey === 'linux-x64') {
  const fs = require('node:fs/promises');
  const runtime = require('../src/shared/linuxTargets.json');
  const revision = process.env.CLAIMSPAN_LINUX_PACKAGE_REVISION || '1';
  if (!/^[1-9][0-9]*$/.test(revision)) throw new Error('Invalid Linux package revision.');
  config.buildNumber = revision;
  extraResources.push(
    { from: runtime.runtimeDirectory, to: runtime.runtimeDirectory, filter: ['uv', 'BUILD_INFO.txt', 'SHA256SUMS'] },
    { from: 'third_party/transcription', to: 'third_party/transcription', filter: ['requirements-linux-*.lock', 'requirements-fedora-3.15.lock', 'README.md'] }
  );
  // Electron's Linux zip contains writable files that FPM copies into /opt.
  config.afterPack = async ({ appOutDir }) => {
    const entries = await fs.readdir(appOutDir, { recursive: true, withFileTypes: true });
    const paths = entries.filter(entry => entry.isFile() || entry.isDirectory())
      .map(entry => path.join(entry.parentPath, entry.name));
    for (const file of [appOutDir, ...paths]) {
      const { mode } = await fs.stat(file);
      if (mode & 0o022) await fs.chmod(file, mode & 0o7755);
    }
  };
  config.linux = { ...original.linux, executableArgs: [], publish: null };
  const mimeMappings = [
    `${path.join(__dirname, 'claimspan-mime.xml')}=/usr/share/mime/packages/claimspan.xml`,
    ...[16, 32, 48, 64, 128, 256, 512].map(size => `${path.join(__dirname, 'project-icons', `${size}x${size}.png`)}=/usr/share/icons/hicolor/${size}x${size}/mimetypes/application-x-claimspan.png`)
  ];
  const scripts = { afterInstall: 'build/after-install.sh', afterRemove: 'build/after-remove.sh' };
  const migration = original.deb.fpm;
  config.deb = {
    ...original.deb,
    artifactName: 'claimspan-${version}-' + revision + '-amd64.deb',
    depends: ['default', 'libc6 (>= 2.35)', 'libgbm1', 'libasound2t64 | libasound2',
      'libcups2t64 | libcups2', 'libxkbcommon0', 'libudev1', 'desktop-file-utils', 'shared-mime-info', 'ca-certificates'],
    recommends: ['python3-venv'],
    fpm: [...migration, ...mimeMappings]
  };
  config.rpm = {
    ...scripts,
    packageName: 'claimspan',
    artifactName: 'claimspan-${version}-' + revision + '.x86_64.rpm',
    compression: 'gzip',
    depends: [
      'glibc >= 2.35', 'xdg-utils', 'desktop-file-utils', 'shared-mime-info', 'ca-certificates',
      '(python3-onnxruntime if fedora-release-common)',
      ...[
        'libX11.so.6', 'libXcomposite.so.1', 'libXdamage.so.1', 'libXext.so.6', 'libXfixes.so.3', 'libXrandr.so.2',
        'libasound.so.2', 'libatk-1.0.so.0', 'libatk-bridge-2.0.so.0', 'libatspi.so.0', 'libcairo.so.2',
        'libcups.so.2', 'libdbus-1.so.3', 'libexpat.so.1', 'libgbm.so.1', 'libgcc_s.so.1', 'libgio-2.0.so.0',
        'libglib-2.0.so.0', 'libgobject-2.0.so.0', 'libgtk-3.so.0', 'libnspr4.so', 'libnss3.so', 'libnssutil3.so',
        'libpango-1.0.so.0', 'libsmime3.so', 'libstdc++.so.6', 'libudev.so.1', 'libxcb.so.1', 'libxkbcommon.so.0',
        'libsecret-1.so.0', 'libnotify.so.4'
      ].map(soname => soname + '()(64bit)')
    ],
    fpm: [...migration, ...mimeMappings]
  };
  config.pacman = {
    ...scripts,
    packageName: 'claimspan',
    artifactName: 'claimspan-${version}-' + revision + '-x86_64.pkg.tar.zst',
    synopsis: packageJson.description,
    compression: 'zstd',
    depends: ['glibc>=2.35', 'gcc-libs', 'gtk3', 'nss', 'alsa-lib', 'mesa', 'libcups', 'libxkbcommon',
      'systemd-libs', 'libnotify', 'libsecret', 'xdg-utils', 'desktop-file-utils', 'shared-mime-info', 'ca-certificates'],
    fpm: [...migration, ...mimeMappings]
  };
}
if (targetKey === 'win32-x64') {
  const manifest = require('../src/shared/windowsTargets.json');
  const windowsTarget = manifest.targets[targetKey];
  if (!windowsTarget) throw new Error('No Windows runtime mapping for '+targetKey+'.');
  extraResources.push(
    { from: windowsTarget.runtimeDirectory, to: windowsTarget.runtimeDirectory, filter: ['uv.exe', 'uvx.exe', 'BUILD_INFO.txt', 'SHA256SUMS'] },
    { from: windowsTarget.requirements, to: windowsTarget.requirements },
    { from: windowsTarget.cudaRequirements, to: windowsTarget.cudaRequirements },
    { from: 'third_party/transcription/README.md', to: 'third_party/transcription/README.md' }
  );
  config.extraMetadata = { name: packageJson.name, version: manifest.applicationVersion };
  config.directories = { ...original.directories, output: 'release/windows/'+manifest.applicationVersion };
  config.win = {
    target: [{ target: 'nsis', arch: ['x64'] }, { target: 'portable', arch: ['x64'] }],
    publish: null,
    icon: 'build/icon.ico',
    executableName: 'claimspan',
    requestedExecutionLevel: 'asInvoker',
    artifactName: 'claimspan-windows-${version}-${arch}.${ext}'
  };
  config.nsis = {
    oneClick: false,
    perMachine: false,
    allowElevation: false,
    deleteAppDataOnUninstall: false,
    installerSidebar: 'build/claimspan-windows-installer.bmp',
    uninstallerSidebar: 'build/claimspan-windows-installer.bmp',
    artifactName: 'claimspan-windows-${version}-${arch}-setup.${ext}'
  };
  config.portable = {
    artifactName: 'claimspan-windows-${version}-${arch}-portable.${ext}'
  };
}
module.exports = config;
