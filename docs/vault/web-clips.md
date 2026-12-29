# Save web pages

Saving a web page turns the article on it into a plain markdown note in your vault, with the menus, ads and scripts left out and the address kept in the note's properties. Run **Save web page…** from the command palette and paste a link, or use `bismuth clip` from a terminal or an agent.

```bash
bismuth clip https://en.wikipedia.org/wiki/Zettelkasten --vault ~/vault
```

```json
{"path":"clippings/Zettelkasten.md","title":"Zettelkasten","words":5078}
```

The note opens with what the page says about itself:

```markdown
---
title: Zettelkasten
source: https://en.wikipedia.org/wiki/Zettelkasten
author: Wikipedia
site: Wikipedia
saved: 2026-12-14
---
```

A page that states no author, site or publish date gets no such line. The editor knows these properties on a saved page, so it does not mark them as unknown. Each saved page is its own note: saving a page twice makes `Zettelkasten 1.md` and never changes the first.

## Save a link from the app

Open the command palette (`Mod+P`), choose **Save web page…**, paste the link and press Enter. The note opens when it is saved. If the page cannot be saved, the dialog stays open and says why. Closing the dialog while it is saving does not stop the save; a toast names the note.

Bismuth downloads the page itself, so it sees what the site sends to someone who is not signed in. A page behind a login, or one drawn by scripts after it loads, fails with `this page has no readable text` or saves only what a stranger sees.

## Save a link from the terminal

`bismuth clip <url>` downloads the page and writes the note. The flags are in the [CLI reference](../cli/reference.md#clip). An agent runs the same command in its shell, or passes the same words to the `bismuth_cli` MCP tool; it can save only into folders it can see (see [visibility](visibility.md)).

## Choose where saved pages go

Saved pages go to the `clippings` folder. Set another one in `.settings`, or pass `--folder` for one save:

```yaml
clip:
  folder: reading/web
```

An empty `folder` saves at the vault root. The app and the command both use it. When a file has the folder's name, nothing is saved and the message names the file.

## Keep a page's pictures in the vault

A saved page links to its pictures on the web unless `clip.images` is `download`; then each picture is saved into the vault and the note shows the saved copy, so it stays when the site removes it or you are offline:

```yaml
clip:
  images: download
```

`bismuth clip <url> --images download` does the same for one save, and `--images link` keeps the links for one save. The app's **Save web page…** follows the setting.

The pictures go in the attachment folder (`attachments.folder`, `attachments` unless set; `.` puts them beside the note), named after the note: `Zettelkasten-1.jpg`, `Zettelkasten-2.png`. A save never overwrites a file that is already there. The command prints the saved pictures as `images` in its JSON.

A picture stays linked to the web when it does not download, is not a PNG, JPEG, GIF, WebP, AVIF or BMP (an SVG can hold a script), is over 20 MB, comes after the first 100 pictures or 200 MB of one page, or is still downloading a minute after the pictures started. A picture that fails to download or to be written never fails the save. When the attachment folder is hidden, or an agent cannot see it or may not write where it leads, every picture stays linked. Pictures inside a code block are text and stay as written.

## What a saved page keeps

A saved page keeps headings, lists, quotes, links, images, tables, code blocks and footnotes as markdown, and math as LaTeX. A table with merged cells stays an HTML table, because markdown has none.

Code blocks keep their text, with a few changed characters: a tab becomes four spaces, and `%%` in list code can get an invisible character so it is not read as a comment. A Makefile or notebook cell copied from a saved page can fail for no visible reason.

A page that is mostly a picture, such as a pin, becomes a note with its title, the picture and its description: what the page gives other sites for a link preview.

Images stay on the web unless `clip.images` is `download`: the note links to them, so they need a connection and disappear if the site removes them. A picture that was a link keeps the picture and loses the link.

The text of a page is only text. Words that look like a Bismuth task, tag, wikilink, comment, button or query show as written and do nothing, so a page cannot add tasks to your lists or run anything in your vault.

## When a page does not save

| Message | What to do |
|---|---|
| `this page has no readable text` | The page needs a login or is drawn by scripts, and gives no picture or description for link previews. Copy its text into a note |
| `that site could not be found.` | Check the link and your internet connection |
| `that link is a pdf, not a web page.`, or an image, a video and so on | Download the file into the vault instead |
| `that address is on this machine or your network, so it was not fetched.` | Bismuth opens only public pages |
| `that page is too big to save.` | A page over 20 MB is refused |

## How it works

A save runs in three steps. `core/src/webClip/fetchPage.ts` downloads the page: it accepts `http` and `https`, checks the address of every redirect before connecting, and stops at 20 seconds or `MAX_PAGE_BYTES`. `pageToNote.ts` extracts the article with defuddle on a linkedom document, scrubs it and converts it to markdown; a page with no text is replaced by its link preview (`og:title`, `og:image`, `og:description`), which takes the same path. `inertMarkdown.ts` disarms anything a note reader would act on. `saveClip.ts` names the file and creates it, never overwriting one. With `clip.images: download`, `clipImages.ts` first downloads each picture through `fetchImage` (the same address checks, with the page as the Referer), writes it with an exclusive create, and points the note at it; if the note cannot be written, the pictures it wrote are removed again. Its last step, before the file is written, is `quietNote.ts`: it checks the finished note, with its title and properties, and disarms anything still left.

**Save web page…** is `SaveWebPage` in `app/src/clip/`. It calls `POST /clip` (`core/src/routes/clip.ts`), which answers only the owner and runs the same `saveClip`. `core/src/schema/clipSchema.ts` declares the properties a saved page carries.

Source: `core/src/webClip/`, `core/src/routes/clip.ts`, `core/src/schema/clipSchema.ts`, `cli/src/commands/clip.ts`, `app/src/clip/`
