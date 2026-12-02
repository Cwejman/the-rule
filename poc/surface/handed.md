---
under: the rule
kind: brief
status: open
---

# The page handed over

The surface is handed to a reader who will not lay it, so it stands fixed until a reader turns arranging on in the settings, and it can be written out as a folder that opens from disk with nothing hosted and nothing fetched.

Hosting a page across an organization's environments asks more than a client can give, and a page that lets every reader drag its programs about asks more of a reader than reading does. Both are bought back by one setting and one flag.

*The author's, 2026-12-02, in discussion with the session. What the session proposed says so where it stands, and the author has not yet answered it.*

## 1. ![A lightbulb](../.img/why.icon.svg) Why fixed

[The page laid by hand](layout.md) made the surface a workspace: programs pressed in and out, dragged between columns, sized by their gaps, kept as nine layouts. That is what the author wants while working, and it is more than a reader needs while reading. A dock of ten icons asks a reader what to open before it has shown them anything.

So the page stands as the author's defaults lay it, the prose, the shape and the tree, and laying it by hand is opted into.

*The author's, 2026-12-02.*

## 2. ![A row of icons on a bar beneath the page](.img/dock.icon.svg) Arranging is a setting

The settings carry a switch, the page, fixed or laid by hand, and fixed is the default. Laid by hand, the page is exactly what [the page laid by hand](layout.md) says, with nothing taken away. Fixed, it is that page with the arranging taken out:

- The row is the default row and does not move. No grip drags a program, no gap is pulled, and alt held does nothing.
- The dock holds the settings and the keys alone, and a press opens or closes them beside the row. Neither is kept across a reload.
- The canvas, the plate and the layouts are not offered, and neither are their letters or the digits.
- Git's history is offered only when the page is laid by hand, since git's programs are programs laid in the row.
- A program's head keeps its own settings and the depth, which are reading rather than arranging, and loses only its grip.

A reader's layout is kept while the page is fixed, so turning arranging back on returns the page as they left it.

*The author's, 2026-12-02, that the page is fixed and that dragging, moving and the canvas are opted into in the settings. What the dock keeps, the head keeping its settings, git following the switch, and the kept layout are the session's.*

## 3. ![A closed box](../../.img/repository.svg) The export

`--export <dir>` writes a folder that opens from disk: an `index.html` holding the body, every image the body shows beside it at its relative path, and the fonts. Any project that takes the rule in runs it the same way:

```
bun the-rule/poc/surface/surface.ts <root> --export <dir> [--by-hand]
```

Opened from disk, a page cannot fetch the files beside it, so everything the page reads after it loads is either inside it or left out:

- Git is left out: its history, its stories, what each commit changed, and when each brief was last edited. The switch for git's history is not offered.
- The fonts are fetched once, as the export is written, and stand beside the page, so it reads the same with no network. Where they cannot be fetched the page falls back to the system's faces, and the export says so.
- A remote image is fetched and written beside the page as well, since a client's machine may have no way out.
- `--by-hand` makes laid by hand the page's default; without it the page is fixed. A reader's own choice is kept and wins over either.

Every page opened from disk shares one store in the browser, so a reader's settings carry from one export to the next. That is accepted.

As built, the folder holds `index.html`, the body's images at their paths, `remote/` for what was fetched and `fonts/` with its stylesheet, about four megabytes for this repository, most of it the fonts. It is marked as an export, so a later export into it clears it first; a folder holding anything else is refused and left as it was. A host that refuses a remote image is asked once more, since Wikimedia turned one away the first time; one that still refuses leaves the image remote, and the export says so.

*The author's, 2026-12-02: a folder that runs offline, the images beside it, git dropped, the edits dropped, the default set at export, and the shared store accepted. The fonts and remote images fetched at export, the flags' names, and the mark that lets a folder be cleared are the session's.*

## 4. ![A speech bubble holding a question](../.img/open.icon.svg) Proved before it ships

The page goes to a real client, so nothing here ships until it is shown not to have moved what it did not mean to. Laid by hand, the page is screenshotted against the commit before this change across the states a reader reaches, wide and on a phone, and every one must match; fixed, the same states are read by the author; and the export is opened from disk and read with no network.

As run on 2026-12-02, twenty-four states were screenshotted in Chromium against the commit before this change, each taken once the page stood still: walks by the keys, a going in, the whole unfolded, an undo, each program pressed, the layouts, the dock at the left, light, two layouts of the reader's own, a head and the tree pointed at, a program and a gap dragged, git's history read, and a tablet and a phone. A control run of the old page against itself found the same states alike, once text was drawn without subpixel colour and the fonts were served from one copy to both. Laid by hand, every state matched but the settings, where the new switch stands. Fixed, every difference was read and was the arranging taken out. The export was opened from disk with the network cut, and asked for nothing outside its folder, failed nothing, and drew its fonts and its three images.

*Seen, 2026-12-02. The harness stands outside the repository, in the session's scratch.*
