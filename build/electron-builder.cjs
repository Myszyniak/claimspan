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
  config.linux = { ...original.linux, executableArgs: [] };
  const mimeMappings = [
    `${path.join(__dirname, 'claimspan-mime.xml')}=/usr/share/mime/packages/claimspan.xml`,
    ...[16, 32, 48, 64, 128, 256, 512].map(size => `${path.join(__dirname, 'project-icons', `${size}x${size}.png`)}=/usr/share/icons/hicolor/${size}x${size}/mimetypes/application-x-claimspan.png`)
  ];
  config.deb = { ...original.deb, fpm: [...(original.deb.fpm ?? []), ...mimeMappings] };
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
