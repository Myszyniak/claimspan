"""Verify actual Electron PDFs from either Linux or Windows; requires pdfplumber.

Run after test:pdf with its persistent output directory. This complements native
Electron assertions and visual inspection, not a replacement for either.
"""
import json
import pathlib
import re
import sys

import pdfplumber

root = pathlib.Path(sys.argv[1])
expectations = json.loads((root / "pdf-expectations.json").read_text(encoding="utf-8"))
results = []
compact = lambda value: re.sub(r"\s+", "", value)
for target in expectations["targets"]:
    with pdfplumber.open(root / target) as pdf:
        text = ""
        pages = []
        control_sizes = []
        for index, page in enumerate(pdf.pages):
            # Remove the generated footer before matching text that spans pages.
            content = page.crop((0, 0, page.width, page.height - 40))
            text += compact(content.extract_text() or "")
            margin_violations = [c for c in page.chars if c["x0"] < 47 or c["x1"] > page.width - 47]
            page_violations = [c for c in page.chars if c["top"] < 0 or c["bottom"] > page.height]
            for word in content.extract_words(extra_attrs=["size"]):
                if expectations["fontControl"] in word["text"]:
                    control_sizes.append(word["size"])
            pages.append({"page": index + 1, "characters": len(page.chars), "horizontal_margin_violations": len(margin_violations), "outside_page": len(page_violations)})
        missing = [value for value in expectations["requiredText"] if compact(value) not in text]
        forbidden = [value for value in expectations["forbiddenText"] if compact(value) in text]
        failures = []
        if len(pdf.pages) < expectations["minPages"]:
            failures.append("Expected a genuinely long report")
        if missing:
            failures.append(f"Missing {len(missing)} expected text values")
        if forbidden:
            failures.append("Typed reference cited unrelated content")
        if not control_sizes or any(abs(size - expectations["fontSize"]) > .1 for size in control_sizes):
            failures.append(f"Body text unexpectedly shrank: {control_sizes}")
        if any(p["horizontal_margin_violations"] or p["outside_page"] for p in pages):
            failures.append("Text extends outside the page or print margins")
        results.append({"target": target, "status": "FAIL" if failures else "PASS", "page_count": len(pdf.pages), "body_font_sizes": control_sizes, "pages": pages, "missing_text": missing, "forbidden_text": forbidden, "failures": failures})
(root / "pdf-content-verification.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
print(json.dumps(results, indent=2))
if any(result["failures"] for result in results):
    raise SystemExit(1)
