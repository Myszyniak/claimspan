# Security policy

## Supported versions

Security fixes are provided for the latest published claimspan release. Older
builds should be upgraded before reporting a problem.

## Reporting a vulnerability

Please do not open a public Issue for a suspected vulnerability or include
credentials, private research data, media, or project archives in a report.

Use **Security → Report a vulnerability** in this GitHub repository. If private
vulnerability reporting is temporarily unavailable, contact the repository
owner through their GitHub profile and request a private reporting channel.

Include the claimspan version and operating system, a minimal reproduction, the
expected security boundary, and whether the issue requires opening an untrusted
media file, independent Evidence Matrix attachment, `.claimspan` archive, or
`.claimspan-matrix` bundle. Replace all real credentials and research
content with synthetic data.

## Detached workspace windows

Workspace panels may detach only through the application's internal `claimspan-panel-*` window path. Electron permits only a same-origin `about:blank` child, applies context isolation, sandboxing, disabled Node integration, enabled web security, and denies subsequent navigation, popups, and webviews. Requested native bounds are clamped to connected display work areas. Detached panels reuse the owning window's restricted API surface and canonical in-memory state; no project path, credential, API key, or unrestricted filesystem capability is copied into a new renderer bootstrap payload.
