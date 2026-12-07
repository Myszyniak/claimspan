# Repository instructions

## Cross-platform requirement

claimspan officially supports Linux and Windows.

All changes must be treated as cross-platform by default.

- Do not implement a fix for only the current host OS.
- Prefer shared implementations.
- Isolate platform-specific behavior.
- Never assume POSIX paths, shell commands, filesystem semantics, executable names, or environment variables.
- Run or reason through both Linux and Windows test paths.
- A task is not complete if either supported platform fails CI.

## Remote publication authorization

- Only the exact current-message token formed by Unicode code points U+043F U+0443 U+0448 authorizes `git push`.
- Building, packaging, preparing a release, asking for an installation link, or saying that work is ready does not authorize a push.
- The authorization applies only to the push currently requested; it does not carry over to later work.
- Without that explicit authorization, do not push commits or tags, create or modify GitHub releases, or upload release assets.
- A request for an installation link, installation command, download, or similarly worded access to a newly built version means the newest local build artifact by default, not a GitHub release or other remote publication.
- For such requests, provide the local artifact path and an appropriate local installation command. Do not publish anything merely to produce a link.
