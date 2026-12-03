---
under: the rule
kind: brief
status: open
---

# The page handed over

The surface is handed to a reader who will not lay it, so it stands fixed until a reader turns arranging on in the settings, and it can be written out as a folder that opens from disk, with nothing hosted and nothing fetched as it is read.

An organization the page is handed to cannot run a server for it wherever it is read, and a page that lets every reader drag its programs about asks more of a reader than reading does. Both are answered by one setting and one flag.

*Preferred, the author's, 2026-12-02, in discussion with the session. What the session proposed says so where it stands, and the author has not yet answered it.*

## 1. ![A lightbulb](../.img/why.icon.svg) Why fixed

[The page laid by hand](layout.md) made the surface a workspace: programs pressed in and out, dragged between columns, sized by their gaps, kept as nine layouts. That is what the author wants while working, and it is more than a reader needs while reading. A dock full of icons asks a reader what to open before it has shown them anything.

So the page stands as the author's defaults lay it, the prose, the shape and the tree, and laying it by hand is opted into.

*Preferred, the author's, 2026-12-02.*

## 2. ![A switch](.img/modes.icon.svg) The switch

The settings open on a group of their own, more, holding a switch named for what it brings: the canvas, the plate, layouts and moving programs. It is off by default. On, the page is [laid by hand](layout.md), and the switch for git's history joins it in the group. Off, the page is fixed: the arranging is taken out and the sizing left in, since widening the prose is reading rather than arranging:

- The row is the default row and its programs do not move. No grip drags a program, and alt held does nothing.

- A gap is pulled as it is by hand, and pressed twice gives the widths back. The widths stand apart from the layout laid by hand, by program, and are kept across a reload.

- The dock holds the settings and the keys alone, and stands at the foot. A press opens either as a column at the row's right end and closes it again. Where the page is too narrow for it, the tree and then the shape give way for it, never the prose. With only the prose left, the keys give way before the settings, since the settings hold the switch back, and a reader at a laptop's half width must always reach them. The icon shakes only where even the prose leaves no room. Which of them stand open is not kept across a reload.

- Only [the letters](layout.md#72-a-letter-presses-each-icon) of the settings and the keys, M and K, act, since every other letter would move the row, and the digits lay no layout. The canvas, the plate and the layouts are not offered, and the keys list none of them.

- Git's history is offered only when the page is laid by hand, since git's programs are programs laid in the row.

- The settings offer what any reader sets: the size, the lines, the prose's face and the theme, beneath the switch. The rest is finer tuning, offered once the switch is on, and holds its value meanwhile.

- A program's head keeps its own settings and the depth, which are reading rather than arranging, and loses only its grip.

- On a phone, or in a window narrowed as far, where there is no row, the foot no longer offers the canvas, and the lane stands alone.

A reader's layout is kept while the page is fixed, so turning arranging back on returns the page as they left it, with the settings they pressed it from added beside it where there is room; turning it off leaves the settings open beside the fixed row, since that is where it was pressed.

*Preferred, the author's, 2026-12-02, that the page is fixed and that dragging, moving and the canvas are opted into; the session's the same day: what the dock keeps and where it stands, the row giving way for the settings, the letters, the head, git following the switch, the phone and the kept layout. Preferred, the author's, 2026-12-03, that a fixed page is still sized by its gaps and that settings a reader does not need wait behind the switch; the switch standing first, named for what it brings, the widths kept by program, and which settings wait are the session's.*

## 3. ![An open door](.img/door.icon.svg) The export

`--export <dir>` writes a folder that opens from disk: an `index.html` holding the body, every image the body shows in one folder beside it, and the fonts. A project that takes the rule in as a submodule at `the-rule/` writes its own body out the same way:

```
bun the-rule/poc/surface/surface.ts <root> --export <dir> [--by-hand]
```

Opened from disk, a page can show the images and fonts beside it but cannot fetch data, so what it would read after it loads is either written into it or left out:

- Git is left out: its history, its stories, what each commit changed, and when each brief was last edited. The switch for git's history is not offered.

- The fonts are fetched once, as the export is written, and stand beside the page, so it reads the same with no network. Where they cannot be fetched the page falls back to the system's faces, and the export says so.

- A remote image is fetched and written beside the page as well, since the machine it is opened on may have no way out.

- With `--by-hand` the page opens laid by hand, and without it fixed. Once a reader has pressed the switch their choice is kept and wins over either, even where it matches the page's own default.

In Chromium, where it was seen, every page opened from disk shares one store in the browser, so an export keeps its settings under its own place on disk: it opens on its own defaults, whatever another page was set to, and keeps only what is changed in it.

As built, the folder holds `index.html`, `images/` and `fonts/` with its stylesheet, and nothing else a file browser shows. Each image is named flat by its path with the `.img` folders left out, since those are hidden, and a folder holding only them looked empty to a reader of an export. It comes to about four megabytes for this repository, most of it the fonts. It is marked as an export, so a later export into it clears it first, and says so; a folder holding anything else, or a file, is refused and left as it was, a link to a folder is written through into the folder it names, and a root that traces nothing writes nothing. A host that refuses a remote image is asked twice more, waiting longer each time. Where an image or the fonts still cannot be had, the folder is written but the export ends in failure, saying what is missing, since a folder that reaches out of its machine is not what was asked for.

*The author's, 2026-12-02: a folder that runs offline, the images beside it, git's history and the last edits left out, the default set at export, and the shared store accepted; the author's, 2026-12-03, that an export opens on its own defaults after all, when another page's settings drew its tree abnormally large. The fonts and remote images fetched at export, the flags' names, and the mark that lets a folder be cleared are the session's. Seen as built, 2026-12-02; the further askings are there because Wikimedia turned the one image here away, and the failing end because a rubber duck found the folder reported whole when it was not, 2026-12-03.*

## 4. ![The reading line between two quiet lines](.img/focus.icon.svg) Steady for a reader

What a reader handed the page meets first was found by using it and settled, fixed or laid by hand alike.

- The settings always open, laid by hand too: where the row has no room for them they come in at the prose's left, and the columns further out go out of sight as they do when the page narrows, since the settings hold the way back.

- In a window narrowed to one pane, M and K open the settings and the keys as the pill does, escape closes them, and the keys list only those two.

- The tree follows the row the reader stands on, easing to keep it in view when the reader comes to another brief, rather than sweeping after the water's tip at every pixel of the scroll, which swept it far under a short scroll. What moves each frame is drawn once, after the scroll has read where the reader stands, and touches only the element it is set on; a tree laid again for a step of the focus is patched in place where only its attributes change. With the processor slowed four times, as a client's may be, frames past twenty milliseconds fell from eighteen to seven and past fifty from six to three, over the same scroll.

- A meter takes the focus: the arrows turn it a step, the page keys five, home and end to its ends, and pressed twice it goes back to the page's default. Its value is kept on its steps, without the noise a sum of them left.

*Preferred, the author's, 2026-12-03, that what a fleet of rubber ducks found a reader meeting be settled, and that the dock over the lane's foot stays, since the fade makes it good. How each is settled is the session's. The prose moving as the tree's width follows its names was found too, and is let stand: it is how the page has always behaved, and the author has had no trouble with it; the tree and the shape held at their widest were tried and reverted the same day, since the shape is a scrollbar's width and the row stood out of balance.*

## 5. ![A shield with a tick](.img/keeping.icon.svg) Shown unmoved

The page goes to an organization that will read it, so nothing here ships until shown not to move what it did not mean to. Laid by hand, the page is screenshotted against 7ce05e8, the commit before this change, across the states a reader reaches, wide and on a phone, and each must match; fixed, the same states are read by the author; and the export is opened from disk and read with no network.

As run on 2026-12-02, twenty-four states were screenshotted in Chromium against the commit before this change, each taken once the page stood still: walks by the keys, a going in, the whole unfolded, an undo, each program pressed, the layouts, the dock at the left, light, two layouts of the reader's own, a head and the tree pointed at, a program and a gap dragged, git's history read, and a tablet and a phone. A control run of the old page against itself first differed by antialiasing alone, and found the same states alike once text was drawn without subpixel colour and the fonts were served from one copy to both. Laid by hand, every state matched but the settings, where the new switch stands. Fixed, the session read every difference, and each was the arranging taken out; the author's reading is still owed. The export was opened from disk with the network cut, and asked for nothing outside its folder, failed nothing, and drew its fonts and its three images.

*Seen, 2026-12-02. The harness was not kept in the repository, so it cannot yet be run again from here.*
