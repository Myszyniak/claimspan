# claimspan brand assets

These are the author-supplied claimspan masters. Keep them unchanged; generated
platform assets live one directory above.

- `claimspan-app-icon-*` is the application icon.
- `claimspan-project-file-icon-*` identifies `.claimspan` project archives.
- `claimspan-mark-*` and `claimspan-wordmark*` are UI brand marks.
- `claimspan-project-browser-empty.svg` is the Project Browser empty state.
- `claimspan-readme-hero.png` and `claimspan-github-social-preview.png` are
  repository presentation assets.
- `claimspan-windows-installer.png` is the Windows installer sidebar master.

Regenerate committed Linux PNG sizes, Windows ICO files and the NSIS bitmap with
Python 3 and Pillow 12.1.1 or newer:

```bash
npm run assets:generate
```

The social preview must still be uploaded manually in GitHub repository
settings; merely committing it does not change the GitHub preview.
