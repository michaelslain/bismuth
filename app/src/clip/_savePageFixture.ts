// One made-up web page and the note `bismuth clip` writes from it, for the save-a-page story.
// savePageFixture.test.ts saves the page with the real code and compares the result with the note.

export const PAGE_URL = 'https://kitchen-garden.example/guides/cold-climate-sage'
export const PAGE_TITLE = 'Growing sage in a cold climate'

export const PAGE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<title>${PAGE_TITLE}</title>
<meta name="author" content="Ada Fern">
<meta property="og:site_name" content="Kitchen Garden">
<style>
body { margin: 0; background: white; color: black; font: 16px/1.5 Georgia, serif; }
nav, footer { background: whitesmoke; padding: 10px 20px; font: 13px sans-serif; }
nav a { margin-right: 14px; }
.ad { margin: 14px 20px; padding: 14px; background: gold; font: bold 15px sans-serif; text-align: center; }
article { padding: 0 20px 20px; }
h1 { font-size: 26px; line-height: 1.2; }
table { border-collapse: collapse; }
td, th { border: 1px solid silver; padding: 4px 10px; text-align: left; }
</style>
</head>
<body>
<nav><a href="/">Home</a><a href="/guides">Guides</a><a href="/shop">Shop</a><a href="/login">Log in</a></nav>
<div class="ad advertisement">Autumn sale: 40% off every trowel!</div>
<article>
<h1>${PAGE_TITLE}</h1>
<p>Sage is a Mediterranean shrub, but it survives a hard winter if its roots stay <strong>dry</strong>. Cold alone rarely kills it. Cold and wet together do, because the roots rot while the plant is asleep and cannot recover.</p>
<h2>Choose a variety</h2>
<p>Broadleaf kinds give the most leaves, and the older garden kinds take the most frost. The <a href="/guides/hardiness">hardiness guide</a> explains how to find the zone you garden in.</p>
<table>
<thead><tr><th>Variety</th><th>Coldest night</th></tr></thead>
<tbody>
<tr><td>Garden sage</td><td>-29 °C</td></tr>
<tr><td>Berggarten</td><td>-26 °C</td></tr>
<tr><td>Purple sage</td><td>-20 °C</td></tr>
</tbody>
</table>
<h2>Before the first frost</h2>
<ol>
<li>Stop cutting leaves six weeks early, so new shoots can harden.</li>
<li>Rake the soil away from the stem, so water runs off it.</li>
<li>Lay a loose cover of straw once the ground freezes.</li>
</ol>
<blockquote><p>Prune in spring, never in autumn. A cut made in autumn stays open all winter.</p></blockquote>
<p>In spring, wait until new leaves show at the base of the plant before you cut the old wood back by a third. Feed it lightly, if at all: rich soil makes soft growth that the next winter takes.</p>
</article>
<footer>Subscribe to our newsletter. We use cookies.</footer>
</body>
</html>`

/** The note saved from PAGE_HTML, with the title and the day of the save filled in. */
export const savedNote = (title: string, saved: string) => `---
title: ${title}
source: ${PAGE_URL}
author: Ada Fern
site: Kitchen Garden
saved: ${saved}
---

Sage is a Mediterranean shrub, but it survives a hard winter if its roots stay **dry**. Cold alone rarely kills it. Cold and wet together do, because the roots rot while the plant is asleep and cannot recover.

## Choose a variety

Broadleaf kinds give the most leaves, and the older garden kinds take the most frost. The [hardiness guide](https://kitchen-garden.example/guides/hardiness) explains how to find the zone you garden in.

| Variety | Coldest night |
| --- | --- |
| Garden sage | \\-29 °C |
| Berggarten | \\-26 °C |
| Purple sage | \\-20 °C |

## Before the first frost

1. Stop cutting leaves six weeks early, so new shoots can harden.
2. Rake the soil away from the stem, so water runs off it.
3. Lay a loose cover of straw once the ground freezes.

> Prune in spring, never in autumn. A cut made in autumn stays open all winter.

In spring, wait until new leaves show at the base of the plant before you cut the old wood back by a third. Feed it lightly, if at all: rich soil makes soft growth that the next winter takes.
`
