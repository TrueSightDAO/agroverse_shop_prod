#!/usr/bin/env python3
"""KAN-324 Part A -- sitewide canonical / duplicate-URL fix.

The site serves at https://agroverse.shop/<path>/ (apex, trailing slash).
Every other spelling is a duplicate or a redirect hop:

  https://www.agroverse.shop/<path>   -> 301 -> apex -> 301 -> slash  (2 hops)
  https://agroverse.shop/<path>       -> 301 -> slash                (1 hop)
  https://agroverse.shop/<path>/index.html -> 200, a SECOND serving path

This script makes each page's <link rel=canonical>, og:url and twitter:url name
the final 200 URL, points internal links at the folder URL instead of
index.html, and repairs the static <loc> entries in sitemap.xml. It also
de-chains cross-page canonicals (A -> B -> C becomes A -> C) and repairs
canonicals that point off-site.

Idempotent. Run with --check to verify without writing (exit 1 on any offender).
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APEX = "https://agroverse.shop"
WWW = "https://www.agroverse.shop"

# Tag-level matching: attribute ORDER differs between pages (agl15 writes
# rel="canonical" BEFORE href, and it is a docs.google.com URL). An
# href-first regex silently misses those and a second canonical gets added,
# which is worse than the bug being fixed.
LINK_TAG = re.compile(r"<link\b[^>]*>")
META_TAG = re.compile(r"<meta\b[^>]*>")
CANON_NEEDLE = 'rel="canonical"'


def _attr(tag: str, name: str) -> str | None:
    m = re.search(r'\b%s="([^"]*)"' % name, tag)
    return m.group(1) if m else None


def _set_attr(tag: str, name: str, val: str) -> str:
    return re.sub(r'\b%s="[^"]*"' % name, lambda _m: '%s="%s"' % (name, val), tag, count=1)


def _find_tag(text: str, rx: re.Pattern, needles: tuple) -> re.Match | None:
    for m in rx.finditer(text):
        t = m.group(0)
        if any(n in t for n in needles):
            return m
    return None
JSONLD_URL_RE = re.compile(r'("url"\s*:\s*")([^"]+)(")')
HREF_INDEX_RE = re.compile(r'href="([^"]*?)index\.html(#[^"]*)?"')
LOC_RE = re.compile(r'(<loc>)([^<]+)(</loc>)')
AUTO_BEGIN = "<!-- BEGIN_AUTO_BLOG_POSTS -->"
AUTO_END = "<!-- END_AUTO_BLOG_POSTS -->"


def url_rel(u: str) -> str | None:
    """A site URL -> its page-relative path ('' for the root). None if off-site."""
    for base in (WWW, APEX):
        if u.startswith(base):
            return u[len(base):].strip("/")
    return None


def final_url(rel: str) -> str:
    """The one URL that returns 200 with no redirect hop."""
    return APEX + "/" + (rel + "/" if rel else "")


def collect_pages() -> dict[str, Path]:
    pages = {}
    for p in sorted(ROOT.rglob("index.html")):
        if ".git" in p.parts or "node_modules" in p.parts:
            continue
        rel = p.parent.relative_to(ROOT).as_posix()
        pages["" if rel == "." else rel] = p
    return pages


def build_targets(pages: dict[str, Path], html: dict[str, str]) -> dict[str, str | None]:
    """rel -> rel of the page its canonical names (None when off-site/dangling)."""
    target: dict[str, str | None] = {}
    for rel in pages:
        m = _find_tag(html[rel], LINK_TAG, (CANON_NEEDLE,))
        t = url_rel(_attr(m.group(0), "href") or "") if m else None
        target[rel] = t if (t is not None and t in pages) else None
    return target


def terminal(rel: str, target: dict[str, str | None]) -> str:
    """Follow the canonical chain to its endpoint, so A->B->C collapses to A->C."""
    cur, seen = rel, {rel}
    while True:
        t = target.get(cur)
        if t is None or t == cur or t in seen:
            return cur
        seen.add(t)
        cur = t


def fix_href(m: re.Match) -> str:
    prefix, frag = m.group(1), m.group(2) or ""
    if prefix == "":
        return 'href="./' + frag + '"'
    return 'href="' + prefix + frag + '"'


def fix_html(rel: str, text: str, tgt_rel: str) -> tuple[str, list[str]]:
    notes: list[str] = []
    want = final_url(tgt_rel)

    m = _find_tag(text, LINK_TAG, (CANON_NEEDLE,))
    if m:
        cur = _attr(m.group(0), "href") or ""
        if cur != want:
            notes.append("canonical %s -> %s" % (cur, want))
        text = text[: m.start()] + _set_attr(m.group(0), "href", want) + text[m.end():]
    else:
        text = text.replace("</head>", '  <link href="%s" rel="canonical"/>\n</head>' % want, 1)
        notes.append("added canonical %s" % want)

    # og:url / twitter:url -- must name the same URL as the canonical
    for needle in ('property="og:url"', 'property="twitter:url"', 'name="twitter:url"'):
        m = _find_tag(text, META_TAG, (needle,))
        if m:
            text = text[: m.start()] + _set_attr(m.group(0), "content", want) + text[m.end():]

    def _jsonld(x: re.Match) -> str:
        got = url_rel(x.group(2))
        if got is not None and got in (rel, tgt_rel):
            return x.group(1) + want + x.group(3)
        return x.group(0)

    text = JSONLD_URL_RE.sub(_jsonld, text)

    n_before = len(HREF_INDEX_RE.findall(text))
    text = HREF_INDEX_RE.sub(fix_href, text)
    if n_before:
        notes.append("%d internal index.html link(s)" % n_before)
    return text, notes


def fix_sitemap(pages: dict[str, Path]) -> tuple[str, list[str]]:
    path = ROOT / "sitemap.xml"
    xml = path.read_text()
    i, j = xml.find(AUTO_BEGIN), xml.find(AUTO_END)
    head, auto, tail = xml[:i], xml[i:j], xml[j:]
    notes: list[str] = []

    def _loc(x: re.Match) -> str:
        rel = url_rel(x.group(2))
        if rel is None:
            notes.append("OFF-SITE loc left alone: %s" % x.group(2))
            return x.group(0)
        if rel not in pages:
            notes.append("DANGLING loc left alone: %s" % x.group(2))
            return x.group(0)
        want = final_url(rel)
        if x.group(2) != want:
            notes.append("loc %s -> %s" % (x.group(2), want))
        return x.group(1) + want + x.group(3)

    head = LOC_RE.sub(_loc, head)
    return head + auto + tail, notes


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true", help="verify only; exit 1 on any offender")
    ap.add_argument("--no-flatten", action="store_true",
                    help="do NOT de-chain cross-page canonicals (A->B->C stays A->B)")
    args = ap.parse_args()

    pages = collect_pages()
    html = {rel: p.read_text(errors="ignore") for rel, p in pages.items()}
    target = build_targets(pages, html)

    changed, problems = 0, []
    for rel, p in sorted(pages.items()):
        tgt_rel = rel if args.no_flatten else terminal(rel, target)
        new, notes = fix_html(rel, html[rel], tgt_rel)
        if notes:
            problems.append((rel or "/", notes))
        if new != html[rel]:
            changed += 1
            if not args.check:
                p.write_text(new)

    new_xml, sm_notes = fix_sitemap(pages)
    if sm_notes:
        problems.append(("sitemap.xml", sm_notes))
    if new_xml != (ROOT / "sitemap.xml").read_text() and not args.check:
        (ROOT / "sitemap.xml").write_text(new_xml)

    for where, notes in problems:
        print("%s" % where)
        for n in notes:
            print("    %s" % n)
    print("\n%d page(s) %s; %d file(s) with findings"
          % (changed, "would change" if args.check else "rewritten", len(problems)))
    if args.check and problems:
        print("\nFAIL: canonical/duplicate-URL offenders remain.")
        return 1
    print("OK: every canonical names a 200 URL with no redirect hop.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
