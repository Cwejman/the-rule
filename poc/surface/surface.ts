// surface.ts — the surface: one page that reads knowledge written under the rule.
//
// # 1. What it is and how it is run
//
// One file serves two moments of a repository. Run against a path in a working
// tree it serves the page live and tells it when a file changes; run once with
// a flag it writes the page with the body inside, and that is all a pipeline
// does on each commit. The file is laid by the gradient, as a brief is: what it
// is and how it runs, then how the body is assembled, then how it is drawn,
// with the details beneath each. Its sections carry numbered headings in
// comments, so it is read by depth like anything else under the rule.
//
//   bun surface.ts <path>                  serve live, http://localhost:4141
//   bun surface.ts <path> --port 8080      serve on another port
//   bun surface.ts <path> --build [out]    write the page, default ./surface.html
//   bun surface.ts <path> --export <dir> [--by-hand]
//                                          write a folder that opens from disk, offline and without git (1.5)
//   bun surface.ts <path> --check          trace only, print the warnings
//   bun surface.ts <path> --history        trace the history only, print it and its warnings
//
// <path> is a stamped README.md, a folder holding one, or a single stamped file.
// The surface never reads above it: the root is the body.
//
// Two parts of this file are handed to the browser as well: the substrate the
// two sides share (2.1) and the drawing (3). The server slices them out of this
// very file and strips the types, so nothing is declared twice.
//
// For taste, the code follows the sister project's principles: simple and
// coherent, declarative over imperative, data over logic, pure functions with
// their side effects kept apart, flat data with one source of truth.

import { readFileSync, existsSync, statSync, writeFileSync, watch, openSync, readSync, closeSync, mkdirSync, copyFileSync, renameSync, rmSync, readdirSync, realpathSync } from "node:fs";
import { resolve, dirname, relative, join, sep, basename } from "node:path";
import { marked } from "marked";

const PORT = 4141;

/** The length of visible text past which the practice asks that a brief's face be read again. */
const FACE_FLAG = 400;

// ## 1.1 The run

async function run(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (f: string) => args.indexOf(f);
  const root = args.find((a, i) => !a.startsWith("--") && !["--port", "--build", "--export"].includes(args[i - 1]));
  if (!root) {
    console.error("usage: bun surface.ts <path> [--port N | --build [out.html] | --export <dir> [--by-hand] | --check | --history]");
    process.exit(2);
  }
  if (flag("--check") >= 0) {
    const body = await trace(root);
    console.log(`${body.briefs.length} briefs traced from ${body.root}`);
    body.warnings.forEach((w) => console.log("  " + w));
    const many = body.briefs.filter((b) => b.card).filter((b) => tokensIn("card", body.briefs.flatMap((x) => x.body)).filter((t) => t.to === b.address).length > 1);
    if (many.length) console.log(`${many.length} part${many.length === 1 ? "" : "s"} placed in more than one place:\n${many.map((b) => `  ${b.file} "${b.title}"`).join("\n")}`);
    const sets = body.briefs.filter((b) => b.set);
    if (sets.length) console.log(`${sets.length} level${sets.length === 1 ? "" : "s"} of letters: ${sets.map((b) => `${b.file} ${b.number || "·"}`).join(", ")}`);
    // faces past the practice's flag are listed apart from the warnings, since each is read and may be left with a reason
    const long = body.briefs.flatMap((b) => {
      const face = textOf(b.body.filter((t) => t.type !== "space").slice(0, 1)).length;
      return face > FACE_FLAG ? [`${b.file} ${b.number || "·"} "${b.title}": a face of ${face}`] : [];
    });
    if (long.length) console.log(`${long.length} face${long.length === 1 ? "" : "s"} past ${FACE_FLAG} characters, to be read:\n${long.map((l) => "  " + l).join("\n")}`);
    return;
  }
  // the history is traced apart from the body, as it is served, so a session writing a story can read what it told
  if (flag("--history") >= 0) {
    let h: Body;
    try {
      h = await traceHistory(root);
    } catch (e) {
      // a tree that is not a repository, or a clone without its history, has none to tell
      return void console.error(`no history: ${(e as Error).message}`);
    }
    const subject = new Map((await historyOf(root)).commits.map((c) => [c.hash, c.subject]));
    h.briefs.forEach((b) => console.log(`${"  ".repeat(depthOf(b.address))}${b.commit ? `${b.commit.slice(0, 7)} ${subject.get(b.commit)}` : `# ${b.title}  [${b.address || "·"}]`}`));
    h.warnings.forEach((w) => console.log("  " + w));
    return;
  }
  if (flag("--export") >= 0) {
    const dir = args[flag("--export") + 1];
    if (!dir || dir.startsWith("--")) {
      console.error("usage: bun surface.ts <path> --export <dir> [--by-hand]");
      process.exit(2);
    }
    return exportTo(root, dir, flag("--by-hand") >= 0 ? "hand" : "fixed");
  }
  if (flag("--build") >= 0) {
    const next = args[flag("--build") + 1];
    return build(root, next && !next.startsWith("--") && next !== root ? next : "surface.html");
  }
  const p = flag("--port") >= 0 ? Number(args[flag("--port") + 1]) : PORT;
  return serve(root, p);
}

// ## 1.2 The page
//
// The page is one HTML document: the style, the body when published, and the
// script. The script is this file's own sections 2.1 and 3, transpiled.

async function clientScript(): Promise<string> {
  const src = await Bun.file(import.meta.path).text();
  const between = (from: string, to: string) => {
    const a = src.search(new RegExp(`^// ${from} `, "m"));
    const b = src.search(new RegExp(`^// ${to} `, "m"));
    if (a < 0 || b < 0 || b < a) throw new Error(`cannot slice ${from} to ${to} out of this file`);
    return src.slice(a, b);
  };
  const ts = `${between("## 2\\.1", "## 2\\.2")}\n${between("# 3\\.", "## 3\\.16")}`;
  const js = new Bun.Transpiler({ loader: "ts", target: "browser" }).transformSync(ts);
  if (js.includes("</script")) throw new Error("the client script would close its own tag");
  return js;
}

/** The fonts the page is set in, asked of Google; an export fetches them once and writes them beside it (1.5). */
const FONTS_CSS =
  "https://fonts.googleapis.com/css2?family=Source+Serif+4:ital,opsz,wght@0,8..60,300..700;1,8..60,300..700&family=Source+Sans+3:ital,wght@0,300..700;1,300..700&family=Source+Code+Pro:ital,wght@0,300..700;1,300..700&display=swap";

/**
 * The page, with the body inside it when one is given. An export says where its fonts stand beside it, or that it has
 * none and reads in the system's faces, and carries what it was written as for the script to read (3.15).
 */
function page(body: Body | null, script: string, as?: { fonts: string | null; page: Record<string, unknown> }): string {
  const title = body?.title || "The surface";
  const data = body ? `<script type="application/json" id="substrate">${JSON.stringify(body).replace(/</g, "\\u003c")}</script>\n` : "";
  const said = as ? `<script type="application/json" id="page">${JSON.stringify(as.page).replace(/</g, "\\u003c")}</script>\n` : "";
  const fonts = !as
    ? `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="${FONTS_CSS}" rel="stylesheet">`
    : as.fonts
      ? `<link href="${as.fonts}" rel="stylesheet">`
      : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="data:,">
${fonts}
<style>${CSS}</style>
</head>
<body>
${data}${said}<script>${script}</script>
</body>
</html>
`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ## 1.3 Live
//
// One process answers five requests: the page, the body as JSON, a stream that
// says when a file under the root changed, the images the body holds, and
// history's light tier, which is asked for apart from the body (2.8). The
// body is assembled again whole on any change, which a body this size allows.

async function serve(rootArg: string, port: number): Promise<void> {
  const rootDir = dirname(rootFileOf(rootArg));
  const script = await clientScript();
  // the page a process serves, named, so a page left open across a restart with new code knows to load it
  // the style is served in the page rather than in the script, so a palette edit reaches an open page only if it is named here too
  const version = `version ${Bun.hash(script + CSS).toString(36)}`;
  const listeners = new Set<(s: string) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // a change to the markdown or to an image the body may hold is a change to the body
  watch(rootDir, { recursive: true }, (_event, name) => {
    if (name && !/\.md$/i.test(String(name)) && !imageType(String(name))) return;
    clearTimeout(timer);
    timer = setTimeout(() => listeners.forEach((send) => send("change")), 120);
  });

  const changes = () => {
    let send: (s: string) => void;
    const stream = new ReadableStream({
      start(controller) {
        send = (s) => controller.enqueue(`data: ${s}\n\n`);
        listeners.add(send);
        controller.enqueue(": open\n\n");
        send(version);
      },
      cancel() {
        listeners.delete(send);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  };

  // an image is served only when the last trace reached it, so nothing else under the root is handed out
  let held = new Set<string>();
  let traced: Body | null = null;
  const retrace = async (): Promise<Body> => {
    const b = await trace(rootArg);
    b.warnings.forEach((w) => console.warn("  " + w));
    held = new Set(assetsOf(b));
    traced = b;
    return b;
  };
  // nothing the live process serves may be kept by the browser: the page carries the whole of the drawing, so a reader
  // who reloads after a change must be handed the page as it is now and never the one they had
  const fresh = { "cache-control": "no-store, must-revalidate" };
  const body = async () => {
    const r = Response.json(await retrace(), { headers: fresh });
    warm();
    return r;
  };
  // history is asked for apart from the body, and only when a view wants it, at the one path it has published as well
  const none = (e: unknown) => new Response((e as Error).message, { status: 404, headers: fresh });
  // what is read of the history is kept in memory by where git's head stands, and the stories by the text they are
  // told in as well, since a session may be writing them; so a reader turning to the history again waits for nothing
  // that has not changed. A reading that failed is not kept, and is tried again when next asked for
  const memo = { head: "", told: "", past: null as Promise<History> | null, stories: null as Promise<Body> | null };
  const headNow = async () => (await git(rootDir, ["rev-parse", "HEAD"])).toString().trim();
  const toldNow = () => (existsSync(join(rootDir, "history.md")) ? readFileSync(join(rootDir, "history.md"), "utf8") : "");
  // a read that has not answered in two minutes is given up, since one that hangs would hang every read after it
  const bounded = <T,>(p: Promise<T>): Promise<T> =>
    Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error("the history took too long to read")), 120_000))]);
  const pastNow = async (): Promise<History> => {
    const head = await headNow();
    if (memo.head !== head) Object.assign(memo, { head, past: null, stories: null });
    if (memo.past) return memo.past;
    // a read that failed is dropped, and only if it is still the one kept, so it never takes a newer read with it
    const p: Promise<History> = bounded(historyOf(rootArg));
    memo.past = p;
    p.catch(() => memo.past === p && (memo.past = null));
    return p;
  };
  const storiesNow = async (): Promise<Body> => {
    const read = await pastNow();
    const told = toldNow();
    if (memo.told !== told) Object.assign(memo, { told, stories: null });
    if (memo.stories) return memo.stories;
    // what the trace had to say is printed as the body's warnings are, once for each telling
    const p: Promise<Body> = bounded(traceHistory(rootArg, read).then((h) => (h.warnings.forEach((w) => console.warn("  " + w)), h)));
    memo.stories = p;
    p.catch(() => memo.stories === p && (memo.stories = null));
    return p;
  };
  const past = () => pastNow().then((h) => Response.json(h, { headers: fresh }), none);
  // when each brief was last edited, read after the body and apart from it, from the body as last traced
  // one read for each tracing of the body, so a page and its reload asking at once blame each file once
  let editing: { of: Body; p: Promise<Edits> } | null = null;
  const edits = async () => {
    const of = traced ?? (await retrace());
    if (editing?.of !== of) editing = { of, p: editsOf(rootArg, of) };
    const p = editing.p;
    p.catch(() => editing?.p === p && (editing = null));
    return p.then((e) => Response.json(e, { headers: fresh }), none);
  };
  const stories = () => storiesNow().then((h) => Response.json(h, { headers: fresh }), none);
  // the history is read ahead of the reader, once the page has had its body, so the first turn to it finds it read: a
  // cold read of every commit takes seconds, and the body must never wait behind it
  let warmed = false;
  const warm = () => void (!warmed && ((warmed = true), setTimeout(() => void storiesNow().catch(() => {}), 400)));
  const asset = (path: string) => {
    const file = decodeURIComponent(path.slice("/asset/".length));
    return held.has(file) ? new Response(Bun.file(join(rootDir, file)), { headers: { "cache-control": "no-cache" } }) : new Response("not an image the body holds", { status: 404 });
  };

  // a commit changes no file the body holds, so git's own log of where its head moved is what says the history grew. It
  // is watched where git keeps it, which for a root inside a repository or a worktree is not beneath the root; a tree
  // that is not a repository has no history to tell of
  let moved: ReturnType<typeof setTimeout> | undefined;
  try {
    const log = resolve(rootDir, (await git(rootDir, ["rev-parse", "--git-path", "logs/HEAD"])).toString().trim());
    mkdirSync(dirname(log), { recursive: true });
    watch(dirname(log), (_event, name) => {
      if (String(name) !== basename(log)) return;
      clearTimeout(moved);
      moved = setTimeout(() => listeners.forEach((send) => send("history")), 120);
    });
  } catch {}

  await retrace();
  const routes: Record<string, () => Response | Promise<Response>> = { "/body": body, "/changes": changes, "/history.json": past, "/stories.json": stories, "/edits.json": edits };
  Bun.serve({
    port,
    idleTimeout: 0, // the change stream stays open as long as the page does
    fetch: (req) => {
      const path = new URL(req.url).pathname;
      if (path.startsWith("/asset/")) return asset(path);
      if (path.startsWith("/commits/")) {
        const hash = /^\/commits\/([0-9a-f]{40}|[0-9a-f]{64})\.json$/.exec(path)?.[1];
        if (!hash) return none(new Error("not a commit's full hash"));
        return commitOf(rootArg, hash).then((c) => (c ? Response.json(c, { headers: fresh }) : none(new Error("no commit under the root"))), none);
      }
      return (routes[path] ?? (() => new Response(page(null, script), { headers: { "content-type": "text/html; charset=utf-8", ...fresh } })))();
    },
  });
  console.log(`the surface reads ${rootDir}\n  http://localhost:${port}/`);
}

// ## 1.4 Published
//
// The same process runs once and writes the page with the body inside it, in a
// script tag that holds data rather than code. Every `<` in the JSON is written
// as \u003c, so a brief containing the closing tag cannot end it early. Images
// other than sketches are written beside the page, and so is history (2.8).

async function build(rootArg: string, out: string): Promise<void> {
  const body = await trace(rootArg);
  body.warnings.forEach((w) => console.warn("  " + w));
  // a sketch is already inside, as markup; every other image the body holds as a file is written beside the page at the
  // path it has in the body, and its address carries a hash of its bytes, so a changed image is fetched again. A remote
  // image stays remote, since it may change after the build
  const rootDir = dirname(rootFileOf(rootArg));
  const outDir = dirname(resolve(out));
  const images = body.briefs.flatMap((b) => [...b.body, ...(b.picture ? [b.picture] : [])]).filter((t) => t.type === "image" && t.asset && !t.svg);
  const written = new Set<string>();
  images.forEach((t) => {
    const from = join(rootDir, t.asset!);
    const to = join(outDir, t.asset!);
    if (!written.has(to) && resolve(from) !== resolve(to)) (mkdirSync(dirname(to), { recursive: true }), copyFileSync(from, to));
    written.add(to);
    t.src = `${t.asset!.split("/").map(encodeURIComponent).join("/")}?v=${Bun.hash(readFileSync(from)).toString(36)}`;
  });
  writeFileSync(out, page(body, await clientScript()));
  console.log(`${body.briefs.length} briefs from ${body.root} → ${out}${written.size ? `, ${written.size} image${written.size === 1 ? "" : "s"} written beside it` : ""}`);
  // history's light tier stands beside the page as a file of its own, never inside it, at the path the live process
  // answers too; a tree that is not a repository, or a clone without its history, has none to write
  // the history is written whole or not at all: what an earlier build left is taken away first, and nothing is written
  // until every part of it has been read, so a page never reads a history out of step with itself
  // when each brief was last edited stands beside the page as well, read after it and never inside it
  if (existsSync(join(outDir, "edits.json"))) rmSync(join(outDir, "edits.json"));
  try {
    writeFileSync(join(outDir, "edits.json"), JSON.stringify(await editsOf(rootArg, body)));
  } catch (e) {
    console.warn(`  no edits written: ${(e as Error).message}`);
  }
  ["history.json", "stories.json", "commits"].forEach((f) => existsSync(join(outDir, f)) && rmSync(join(outDir, f), { recursive: true }));
  try {
    const past = await historyOf(rootArg);
    // the heavy tier is a file per commit, read in one pass, at the path the live process answers too
    const { cwd, prefix } = await repoOf(rootArg);
    const heavy = await changesOf(cwd, prefix, past.commits.map((c) => c.hash));
    // the stories stand beside them, traced as the page is built
    const stories = await traceHistory(rootArg, past);
    stories.warnings.forEach((w) => console.warn("  " + w));
    mkdirSync(join(outDir, "commits"), { recursive: true });
    heavy.forEach((c, hash) => writeFileSync(join(outDir, "commits", `${hash}.json`), JSON.stringify(c)));
    writeFileSync(join(outDir, "history.json"), JSON.stringify(past));
    writeFileSync(join(outDir, "stories.json"), JSON.stringify(stories));
    console.log(`${past.commits.length} commits → ${join(outDir, "history.json")}, what each changed → ${join(outDir, "commits")}, and ${stories.briefs.length - 1} stories and commits → ${join(outDir, "stories.json")}`);
  } catch (e) {
    console.warn(`  no history written: ${(e as Error).message}`);
  }
}

// ## 1.5 Exported
//
// A folder that opens from disk: the page with the body inside it, every image
// the body shows beside it at its path, and the fonts. Opened from disk a page
// can fetch nothing beside it, so what the page would read after it loads is
// left out: git's history and when each brief was last edited. A remote image
// and the fonts are fetched once, as the folder is written, since the machine
// it is opened on may have no way out. The folder says it is an export, so a
// later export into it may clear it first, and nothing else ever is.

const EXPORT_MARK = ".surface-export";

async function exportTo(rootArg: string, dirArg: string, arrange: "fixed" | "hand"): Promise<void> {
  const refuse = (why: string): never => (console.error(why), process.exit(1));
  // a link to a folder is written through, into the folder it names, and never replaced by one of its own
  const dir = existsSync(resolve(dirArg)) ? realpathSync(resolve(dirArg)) : resolve(dirArg);
  if (existsSync(dir) && !statSync(dir).isDirectory()) refuse(`${dirArg} is a file, not a folder; give an empty folder or a new one`);
  // what a file browser leaves behind in a folder it opened is not anything the folder holds
  const held = existsSync(dir) ? readdirSync(dir).filter((f) => f !== ".DS_Store" && f !== "Thumbs.db") : [];
  if (held.length && !held.includes(EXPORT_MARK)) {
    refuse(`${dirArg} holds files that are not an export; give an empty folder or a new one`);
  }
  const body = await trace(rootArg);
  body.warnings.forEach((w) => console.warn("  " + w));
  if (!body.briefs.length) refuse(`nothing was traced from ${rootArg}, so nothing is written`);
  if (held.length) (rmSync(dir, { recursive: true }), console.log(`  the export already in ${dirArg} was cleared first`));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, EXPORT_MARK), "written by the surface's --export; a later export into this folder clears it\n");
  const rootDir = dirname(rootFileOf(rootArg));
  const rel = (path: string) => path.split("/").map(encodeURIComponent).join("/");
  // every image the body shows: a file in the body is copied to its own path, a remote one is fetched to a path of its
  // own; a sketch is already inside the page, as markup
  const images = body.briefs.flatMap((b) => [...b.body, ...(b.picture ? [b.picture] : [])]).filter((t) => t.type === "image" && !t.svg);
  const files = new Set<string>();
  const fetched = new Map<string, { path: string } | { why: string }>();
  // every image stands in one folder a file browser shows, named flat by its path with the .img folders left out, since
  // a body's images stand in hidden .img folders, and the folders holding only those looked empty to a reader
  const named = new Map<string, string>();
  const flat = (asset: string): string => {
    if (named.has(asset)) return named.get(asset)!;
    const base = asset.split("/").filter((p) => p !== ".img" && p !== ".").join("-").replace(/^\.+/, "");
    const taken = new Set(named.values());
    const name = taken.has(base) ? base.replace(/(\.[^.]*)?$/, `-${Bun.hash(asset).toString(36)}$1`) : base;
    named.set(asset, name);
    return name;
  };
  for (const t of images) {
    if (t.asset) {
      const name = `images/${flat(t.asset)}`;
      const to = join(dir, name);
      if (!files.has(to)) (mkdirSync(dirname(to), { recursive: true }), copyFileSync(join(rootDir, t.asset), to), files.add(to));
      t.src = rel(name);
    } else if (t.src && /^https?:\/\//.test(t.src)) {
      if (!fetched.has(t.src)) fetched.set(t.src, await fetchInto(t.src, dir, "images"));
      const got = fetched.get(t.src)!;
      if ("path" in got) t.src = rel(got.path);
    }
  }
  const missed = [...fetched].filter(([, got]) => "why" in got);
  missed.forEach(([u, got]) => console.warn(`  a remote image could not be fetched (${(got as { why: string }).why}), and stays remote: ${u}`));
  const fonts = await fontsInto(dir);
  if (!fonts) console.warn("  the fonts could not be fetched, so the page reads in the system's faces");
  writeFileSync(join(dir, "index.html"), page(body, await clientScript(), { fonts, page: { history: false, arrange } }));
  const n = files.size + [...fetched.values()].filter((got) => "path" in got).length;
  console.log(`${body.briefs.length} briefs from ${body.root} → ${join(dir, "index.html")}, ${n} image${n === 1 ? "" : "s"} beside it${fonts ? ", and the fonts" : ""}; it opens ${arrange === "hand" ? "laid by hand" : "fixed"}`);
  // a folder that would reach out of its machine is not what was asked for, so it is said by the exit as well as in words
  if (missed.length || !fonts) {
    console.error(`the folder is written, but does not open wholly offline: ${[missed.length ? `${missed.length} remote image${missed.length === 1 ? "" : "s"}` : "", fonts ? "" : "the fonts"].filter(Boolean).join(" and ")} could not be fetched; export again once the network allows`);
    process.exit(1);
  }
}

/**
 * Fetches a remote file into the folder under a name from its address, and gives its path there, or why it could not;
 * a host that refuses is asked twice more, waiting longer each time, since one may turn away requests that come close.
 */
async function fetchInto(url: string, dir: string, sub: string): Promise<{ path: string } | { why: string }> {
  let why = "";
  for (const wait of [0, 2000, 6000]) {
    await Bun.sleep(wait);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { "user-agent": "the-surface-export" } });
      if (!r.ok) {
        why = `answered ${r.status}`;
        continue;
      }
      const ext = (new URL(url).pathname.match(/\.[a-z0-9]{1,5}$/i)?.[0] ?? "").toLowerCase();
      const path = `${sub}/${Bun.hash(url).toString(36)}${ext}`;
      mkdirSync(join(dir, sub), { recursive: true });
      writeFileSync(join(dir, path), new Uint8Array(await r.arrayBuffer()));
      return { path };
    } catch (e) {
      why = (e as Error).message;
    }
  }
  return { why };
}

/**
 * Fetches the fonts the page is set in and writes them beside it with a stylesheet that names them there, and gives
 * that stylesheet's path; null where they cannot be had. Google answers with the format the asking browser reads, so
 * it is asked as a browser that reads woff2, which every browser a reader opens this in does.
 */
async function fontsInto(dir: string): Promise<string | null> {
  try {
    const ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
    const r = await fetch(FONTS_CSS, { signal: AbortSignal.timeout(20000), headers: { "user-agent": ua } });
    if (!r.ok) return null;
    let css = await r.text();
    const urls = [...new Set([...css.matchAll(/url\((https:[^)]+)\)/g)].map((m) => m[1]))];
    if (!urls.length) return null;
    for (const u of urls) {
      const got = await fetchInto(u, dir, "fonts");
      if (!("path" in got)) return (rmSync(join(dir, "fonts"), { recursive: true, force: true }), null);
      css = css.split(u).join(basename(got.path));
    }
    writeFileSync(join(dir, "fonts", "fonts.css"), css);
    return "fonts/fonts.css";
  } catch {
    return null;
  }
}

// # 2. How the body is assembled
//
// A program should receive structure, never recover it. This section reads the
// stamped files once, traces the body from the root by its mounts, gives every
// brief its address, and rewrites every link to the address it reaches. The
// page is handed the result and never sees markdown.

// ## 2.1 The substrate both sides stand on
//
// The body is a flat list of briefs in reading order, each carrying its
// address, its title, the file it came from and its prose as parsed tokens.
// Everything else follows from those, so these are the only types there are,
// and the few functions beneath them follow from the types alone. This part
// imports nothing and touches no file, since the browser receives it verbatim.

/** A parsed markdown token, structurally: what marked produces, and what the trace adds to a link. */
type Tok = {
  type: string;
  text?: string;
  tokens?: Tok[];
  items?: Tok[];
  header?: Tok[];
  rows?: Tok[][];
  align?: (string | null)[];
  ordered?: boolean;
  start?: number | string;
  loose?: boolean;
  depth?: number;
  href?: string;
  title?: string | null;
  lang?: string;
  /** set by the trace on a link that stays in the body: the address it reaches */
  to?: string;
  /** set by the trace on a link that leaves it: the web, a file outside the body, or a brief not yet written */
  out?: "web" | "outside" | "owed";
  /** set by the trace on an image it reached: where the page loads it from */
  src?: string;
  /** set by the trace on an image that is a file in the body: its path from the root's directory */
  asset?: string;
  /** set by the trace on an image whose size it could read: its own size, in pixels */
  width?: number;
  height?: number;
  /** set by the cut on an image block: the text written beneath it in its paragraph */
  caption?: Tok[];
  /** set by the cut on an image block whose text beneath follows a plain line break rather than a backslash */
  soft?: boolean;
  /** set by the trace on a sketch: its markup, cleaned of anything that could run, to be set into the page */
  svg?: string;
};

/** One brief: its place, its face and its own prose. */
type Brief = {
  /** the titles on the way down from the root, slugged and joined by slashes; the root's is "" */
  address: string;
  /** the heading without its number */
  title: string;
  /** the number derived from its place, "3.2"; "" for the root */
  number: string;
  /** the number the heading carries as written, "" if none */
  written: string;
  /** the file it came from, relative to the root's directory */
  file: string;
  /** the file's stamp: brief, record, directive */
  kind: string;
  /** its own prose, links rewritten; the mount paragraph removed */
  body: Tok[];
  /** whether a level stands beneath it, by subsections or by a mount */
  door: boolean;
  /** set by the trace when the brief's level is a set of letters: no brief of it stands on another */
  set?: boolean;
  /** set by the trace on the root brief of a placed file: it is the whole a card raises, and the boundary of a reading */
  card?: boolean;
  /** set by the trace on the root brief of a file: what its stamp says of it beyond being under the rule, its status or who ratified it */
  stamp?: Record<string, string>;
  /** set by the trace on the root brief of a file that carries a graphic: its markup, cleaned as a sketch's is */
  drawing?: string;
  /** set by the trace on the root brief of a file whose graphic has an icon beside it: its markup, cleaned as a sketch's is */
  icon?: string;
  /** set by the trace on a brief whose heading carries an icon after its number: its markup, cleaned as a sketch's is (practice 8.8) */
  glyph?: string;
  /** set by the trace on the root brief of a file that carries an image: the image, measured as any image is */
  picture?: Tok;
  /** set by the history's trace on a leaf: the full hash of the commit it stands for, which the light tier tells the rest of */
  commit?: string;
};

/** The body: every brief in reading order, and what the trace had to say. */
type Body = {
  title: string;
  root: string;
  briefs: Brief[];
  warnings: string[];
  traced: string;
};

/**
 * A commit as history's light tier holds it: enough to draw it, colour what it touched and find it from an address,
 * and none of its lines. A brief it touched is named by its path within its file, the headings' slugs from the file's
 * own title down, "" for the title and its opening, since where a file is placed in the body changes and the commit
 * does not.
 */
type Commit = {
  hash: string;
  parents: string[];
  author: string;
  /** when it was authored, as ISO 8601 */
  date: string;
  subject: string;
  /** every file it changed under the root, by its path from the root's directory */
  files: { path: string; add: number; del: number; briefs?: string[] }[];
};

/** History's light tier: every commit that touched the root, newest first. */
type History = { head: string; commits: Commit[]; traced: string };

/**
 * When each brief's own prose was last edited, read apart from the body: the commits that last touched a brief, each
 * once, by its short hash, who made it, when, as seconds, and its subject; and for each address the commit, by its
 * place in that list, or -1 where the lines are written and not yet committed, with the time they were found so.
 */
type Edits = { commits: [string, string, number, string][]; at: Record<string, [number, number]> };

/** What a commit changed in one brief: the lines it took and gave, and the line each run began on in the file before and after, on a side that has lines. */
type Change = { brief: string; old?: number; new?: number; removed: string[]; added: string[] };

/** History's heavy tier for one commit: what it changed in every stamped file under the root, brief by brief. */
type Changes = { hash: string; files: { path: string; changes: Change[] }[] };

/** GitHub's anchor for a heading, which is also how an address segment is written. */
const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");

/** The text a reader sees in a run of tokens: no syntax, no link targets, and of an image only the text beneath it, since an image is not text. */
const textOf = (toks: Tok[] = []): string =>
  toks
    .map((t) =>
      t.type === "image"
        ? textOf(t.caption)
        : t.type === "space" || t.type === "hr"
        ? ""
        : t.type === "table"
          ? textOf(t.header) + (t.rows ?? []).map((r) => textOf(r)).join("")
          : t.tokens
            ? textOf(t.tokens)
            : t.items
              ? textOf(t.items)
              : (t.text ?? ""),
    )
    .join("");

/**
 * The heading's number as written and its title without it. A segment is digits for a step, or letters for a brief of a
 * set, 4.a; a lone letter counts only with its period, a., so a heading that begins with a word is never read as one.
 */
const splitHeading = (text: string): { written: string; title: string } => {
  const m = /^(\d+(?:\.(?:\d+|[a-z]{1,2}))*\.?|[a-z]{1,2}\.)\s+(.*)$/.exec(text.trim());
  return m ? { written: m[1].replace(/\.$/, ""), title: m[2].trim() } : { written: "", title: text.trim() };
};

/** The letter of a place in a set: a to z, then aa, as columns are lettered. */
const letterOf = (i: number): string => (i >= 26 ? letterOf(Math.floor(i / 26) - 1) : "") + String.fromCharCode(97 + (i % 26));

/** Whether a written number's last segment is a letter. */
const isLettered = (written: string): boolean => /[a-z]+$/.test(written);

/** The address one level up; the root's parent is the root. */
const parentOf = (address: string): string => address.slice(0, Math.max(0, address.lastIndexOf("/")));

/** The depth of an address: the root is 0. */
const depthOf = (address: string): number => (address === "" ? 0 : address.split("/").length);

/** The addresses on the way to an address, the root first. */
const prefixesOf = (address: string): string[] =>
  address === "" ? [""] : ["", ...address.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"))];

/** The blocks of a brief's prose: every token that is not spacing. */
const blocksOf = (b: Brief): Tok[] => b.body.filter((t) => t.type !== "space");

/** Whether a brief is a reading of its own: the root of a placed file, which a card raises and the lane stops at. */
const isCard = (b: Brief | undefined): boolean => b?.card === true;

/** A brief's confidence line: the last block, where it is a paragraph that is nothing but italics. */
const confidenceOf = (blocks: Tok[]): Tok | null => {
  const last = blocks[blocks.length - 1];
  return last?.type === "paragraph" && bare(last).length === 1 && bare(last)[0].type === "em" ? last : null;
};

/** What a file's stamp says of it, as the card shows it: who ratified it, or what its status is. */
const stampOf = (b: Brief): string => (b.stamp?.["ratified"] ? `ratified · ${b.stamp["ratified"]}` : (b.stamp?.["status"] ?? ""));

/** Every token of a kind in a run, however deep. */
const tokensIn = (type: string, toks: Tok[] = []): Tok[] =>
  toks.flatMap((t) => [
    ...(t.type === type ? [t] : []),
    ...tokensIn(type, t.tokens),
    ...tokensIn(type, t.caption),
    ...tokensIn(type, t.items),
    ...tokensIn(type, Array.isArray(t.header) ? t.header : []),
    ...(t.rows ?? []).flatMap((r) => tokensIn(type, r)),
  ]);

/** Every link token in a run, however deep. */
const linksIn = (toks: Tok[] = []): Tok[] => tokensIn("link", toks);

/** A paragraph's inline tokens without the blank text between them. */
const bare = (t: Tok | undefined): Tok[] => (t?.tokens ?? []).filter((x) => !(x.type === "text" && (x.text ?? "").trim() === ""));

/** Whether a link's target is a web address: only the schemes a page may safely follow. */
const isWeb = (href: string): boolean => /^(https?:|mailto:)/i.test(href);

// ## 2.2 A file says it is under the rule

/** Frontmatter as key: value lines between two rules, and the markdown after it. */
function stamped(src: string): { front: Record<string, string>; rest: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src);
  if (!m) return null;
  const front = Object.fromEntries(
    m[1].split(/\r?\n/).flatMap((line) => {
      const kv = /^([\w-]+):\s*(.*)$/.exec(line);
      return kv ? [[kv[1], kv[2].trim()]] : [];
    }),
  );
  return front["under"] === "the rule" || front["under"] === "the code" ? { front, rest: src.slice(m[0].length) } : null;
}

/** A path as handed: a folder means its entry file. */
const entryOf = (abs: string): string => (existsSync(abs) && statSync(abs).isDirectory() ? join(abs, "README.md") : abs);
const rootFileOf = (arg: string): string => entryOf(resolve(arg));

/** The tokens without their raw source, which the page never reads and which doubles the body. */
const lean = (toks: Tok[]): Tok[] => JSON.parse(JSON.stringify(toks, (k, v) => (k === "raw" ? undefined : v)));

// ## 2.3 A file is cut by its headings
//
// Before anything is traced, a file is cut into what the practice says it
// holds: a title, the prose before the first section, and the sections nested
// by heading depth. The cut is pure: it reads tokens and returns structure.

type Section = { depth: number; heading: string; icon?: Tok; body: Tok[]; children: Section[] };
type Cut = { title: string | null; before: Tok[]; lead: Tok[]; sections: Section[]; strays: string[] };

function cut(toks: Tok[]): Cut {
  const out: Cut = { title: null, before: [], lead: [], sections: [], strays: [] };
  const open: Section[] = []; // the state.opened of sections a token falls under, shallowest first
  toks.forEach((t) => {
    const isHeading = t.type === "heading";
    if (isHeading && t.depth === 1 && out.title === null) return void (out.title = textOf(t.tokens));
    if (isHeading && t.depth! >= 2) {
      // an image in a heading is its icon, and no part of its text, so the address is the title's alone (practice 8.8)
      const icon = (t.tokens ?? []).find((x) => x.type === "image");
      const s: Section = { depth: t.depth!, heading: textOf(t.tokens), ...(icon ? { icon } : {}), body: [], children: [] };
      open.length = open.findLastIndex((o) => o.depth < s.depth) + 1;
      (open.length ? open[open.length - 1].children : out.sections).push(s);
      return void open.push(s);
    }
    if (isHeading) out.strays.push(textOf(t.tokens));
    (open.length ? open[open.length - 1].body : out.title === null ? out.before : out.lead).push(t);
  });
  return out;
}

/**
 * What a file carries of its own above its face (practice 8.7): its graphic, the first image before its title, and its
 * image, an image standing first after the title before any prose. Both are the file's rather than its brief's, so the
 * image is lifted out of the prose it would otherwise open.
 */
function ownImages(c: Cut): { graphic?: Tok; picture?: Tok; lead: Tok[] } {
  const graphic = c.before.find((t) => t.type === "image");
  const at = c.lead.findIndex((t) => t.type !== "space");
  const picture = c.lead[at]?.type === "image" ? c.lead[at] : undefined;
  return { graphic, picture, lead: picture ? c.lead.filter((_, i) => i !== at) : c.lead };
}

/** The lone link a quote is, where it holds nothing else: that quote relates a brief rather than placing it (practice 3.8). */
function relatedIn(tok: Tok): Tok | null {
  const inner = (tok.tokens ?? []).filter((t) => t.type !== "space");
  return tok.type === "blockquote" && inner.length === 1 ? placementIn(inner[0]) : null;
}

/**
 * An image block: a paragraph that opens with an image, and holds nothing else or the text beneath it on the next line,
 * stands as the image with that text as its caption, so the page is handed a block of its own kind rather than a
 * paragraph to look inside. The text beneath follows a backslash, which every renderer breaks the line on; a plain line
 * break is taken too and marked, since a document renderer runs the text on beside a narrow image. An image anywhere
 * else stays where it is written.
 */
const imageBlocks = (toks: Tok[]): Tok[] =>
  toks.map((t) => {
    const inline = t.tokens ?? [];
    const blank = (x: Tok) => x.type === "text" && (x.text ?? "").trim() === "";
    const at = inline.findIndex((x) => !blank(x));
    if (t.type !== "paragraph" || inline[at]?.type !== "image") return t;
    const after = inline.slice(at + 1);
    if (after.every(blank)) return inline[at];
    const hard = after[0].type === "br";
    const soft = after[0].type === "text" && /^[ \t]*\n/.test(after[0].text ?? "");
    // text on the image's own line is running text, which the practice forbids, and the paragraph stays as written
    if (!hard && !soft) return t;
    const lead = hard ? [] : [{ ...after[0], text: (after[0].text ?? "").replace(/^\s+/, "") }].filter((x) => x.text !== "");
    const caption = [...lead, ...after.slice(1)];
    return { ...inline[at], ...(caption.length ? { caption } : {}), ...(soft ? { soft: true } : {}) };
  });

/** A mount: a paragraph that is nothing but one link, standing last in a brief. */
/** The lone link a paragraph is, where it is nothing but a relative link: that paragraph places a part. */
function placementIn(tok: Tok): Tok | null {
  const inline = bare(tok);
  const link = tok.type === "paragraph" && inline.length === 1 && inline[0].type === "link" ? inline[0] : null;
  return link && link.href && !/^[a-z]+:/i.test(link.href) ? link : null;
}

/** Every paragraph of a body that is nothing but a relative link, in the order they stand. */
const placementsIn = (body: Tok[]): Tok[] => body.filter((t) => placementIn(t) !== null);

// ## 2.4 It is traced from a root, by its mounts
//
// From the root the trace follows the mounts: every brief that ends with a
// lone link names a file or a folder's entry, and a stamped file named that
// way is read, cut and traced in turn, until nothing new is reached. So the
// body is whatever the root connects, and nothing is scanned. What the trace
// gathers on the way, the briefs, the warnings and the table of addresses,
// lives in this one function; everything it calls is pure.

async function trace(rootArg: string): Promise<Body> {
  const rootFile = rootFileOf(rootArg);
  const rootDir = dirname(rootFile);
  const briefs: Brief[] = [];
  const warnings: string[] = [];
  const table = new Map<string, string>(); // "abs" or "abs#anchor" → address
  const seen = new Set<string>();
  const addresses = new Set<string>();
  const links: { tok: Tok; file: string }[] = [];
  const images: { tok: Tok; file: string }[] = [];
  const rel = (abs: string) => relative(rootDir, abs) || "README.md";
  const within = (abs: string) => abs === rootDir || abs.startsWith(rootDir + sep);
  const warn = (s: string) => void warnings.push(s);

  /** Reads and cuts a stamped file, or says why it cannot. */
  const read = (abs: string): { kind: string; stamp: Record<string, string>; cut: Cut } | { fault: string } => {
    if (seen.has(abs)) return { fault: "read twice; the second reading is skipped" };
    seen.add(abs);
    if (!existsSync(abs) || statSync(abs).isDirectory()) return { fault: "missing; the placement is skipped" };
    const st = stamped(readFileSync(abs, "utf8"));
    const keep = (f: Record<string, string>) => Object.fromEntries(Object.entries(f).filter(([k]) => k === "status" || k === "ratified"));
    return st ? { kind: st.front["kind"] ?? "brief", stamp: keep(st.front), cut: cut(imageBlocks(lean(marked.lexer(st.rest) as unknown as Tok[]))) } : { fault: "not under the rule; the placement is skipped" };
  };

  /** A free address for a title under a parent: the slug, suffixed when a sibling already took it. */
  const addressFor = (parent: string, title: string): string => {
    const base = parent ? `${parent}/${slug(title)}` : slug(title);
    const free = [base, ...Array.from({ length: 99 }, (_, k) => `${base}-${k + 2}`)].find((a) => !addresses.has(a))!;
    addresses.add(free);
    return free;
  };

  /** The icons headings carry, set on their briefs once every image is measured. */
  const headed: { brief: Brief; tok: Tok; abs: string }[] = [];
  /** A file's graphic and image, held on its root brief and measured with every other image once the trace is done. */
  const owned: { brief: Brief; graphic?: Tok; abs: string }[] = [];
  const carried = (brief: Brief, own: { graphic?: Tok; picture?: Tok }, abs: string): void => {
    if (own.picture) (brief.picture = own.picture), images.push({ tok: own.picture, file: abs });
    if (own.graphic) owned.push({ brief, graphic: own.graphic, abs }), images.push({ tok: own.graphic, file: abs });
  };

  /**
   * Gathers a brief's prose for the rewriting after the trace, and says where it breaks the practice's rules for
   * images: a face is prose, so a brief never opens with an image, and an image stands as a block of its own.
   */
  const gather = (body: Tok[], abs: string, file: string, title: string): void => {
    links.push(...linksIn(body).map((tok) => ({ tok, file: abs })));
    images.push(...body.filter((t) => t.type === "image").map((tok) => ({ tok, file: abs })));
    if (body.find((t) => t.type !== "space")?.type === "image") warn(`${file}: "${title}" opens with an image; a face is prose`);
    if (tokensIn("image", body.filter((t) => t.type !== "image")).length) warn(`${file}: "${title}" holds an image inside running text; an image opens a paragraph of its own, so only its alt text is drawn`);
    if (body.some((t) => t.type === "image" && t.soft)) warn(`${file}: "${title}" has text beneath an image after a plain line break; end the image's line with a backslash, or a document renderer runs the text on beside the image`);
  };

  /** Traces one file's sections under `owner`, in reading order, following each mount as it is met. */
  const traceLevel = (sections: Section[], owner: Brief, abs: string, file: string, kind: string): void => {
    // a level is a set when its headings carry letters; a level that mixes letters and numbers is read by its first
    const heads = sections.map((s) => splitHeading(s.heading));
    const marked = heads.filter((h) => h.written);
    const set = marked.length > 0 && isLettered(marked[0].written);
    if (marked.some((h) => isLettered(h.written) !== set)) warn(`${file}: the level under "${owner.title || "the title"}" mixes letters and numbers; read as ${set ? "a set" : "a sequence"}`);
    if (set) owner.set = true;
    sections.forEach((s, i) => {
      const { written, title } = heads[i];
      // Numbers restart in every file, as the practice writes them: a mounted level counts from one.
      const place = set ? letterOf(i) : `${i + 1}`;
      const number = owner.number && owner.file === file ? `${owner.number}.${place}` : place;
      const address = addressFor(owner.address, title);
      if (!address.endsWith(slug(title))) warn(`${file}: another brief titled "${title}" in the same level; this one is addressed ${address}`);
      if (written && written !== number) warn(`${file}: "${title}" is numbered ${written} and stands at ${number}`);
      const brief: Brief = { address, title, number, written, file, kind, body: s.body, door: s.children.length > 0 };
      briefs.push(brief);
      if (s.icon) headed.push({ brief, tok: s.icon, abs }), images.push({ tok: s.icon, file: abs });
      table.set(`${abs}#${slug(s.heading)}`, address);
      gather(s.body, abs, file, title);
      // the parts stand in the order a reader meets them: what the prose places, then the sections beneath it
      tracePlacements(brief, abs, file);
      traceLevel(s.children, brief, abs, file, kind);
      brief.door = level0(brief.address);
    });
  };

  /** Whether anything stands beneath an address: a card its prose raised, or a section of its own. */
  const level0 = (a: string): boolean => briefs.some((b) => parentOf(b.address) === a && b.address !== a);

  /**
   * Follows every lone link in a brief's prose, in the order they stand. Each places a part: the file it names is read,
   * its own brief becomes a brief beneath this one, and the paragraph that was the link becomes a card in its place. A
   * link to a file already placed raises a card on that same part, since a part stands in every place that links it.
   */
  const tracePlacements = (holder: Brief, abs: string, file: string): void => {
    placementsIn(holder.body).forEach((para) => {
      const m = placementIn(para)!;
      const hash = m.href!.indexOf("#");
      const path = hash < 0 ? m.href! : m.href!.slice(0, hash);
      const anchor = hash < 0 ? "" : m.href!.slice(hash + 1);
      const target = entryOf(path ? resolve(dirname(abs), path) : abs);
      const said = `${file}: "${holder.title || "the title"}" places ${m.href}`;
      if (!within(target)) return void warn(`${said}, which lies above the root; the placement is skipped`);
      // a part already placed is raised again, whole: one file, and as many places as link it
      const standing = table.get(anchor ? `${target}#${anchor}` : target);
      if (standing !== undefined) {
        if (standing === holder.address) return void warn(`${said}, which is itself; the link is skipped`);
        return void Object.assign(para, { type: "card", to: standing, tokens: undefined, text: undefined });
      }
      if (anchor) return void warn(`${said}, a heading the reading has not met; the link is skipped`);
      const r = read(target);
      if ("fault" in r) return void warn(`${rel(target)}: ${r.fault}`);
      const tfile = rel(target);
      if (r.cut.title === null) return void warn(`${tfile}: no title; the placement is skipped`);
      r.cut.strays.forEach((x) => warn(`${tfile}: a second title "${x}"; read as prose`));
      // a file holds its level as sections, as cards its prose places, or as both; with neither it is a brief, not a part
      if (r.cut.sections.length === 0 && placementsIn(r.cut.lead).length === 0) return void warn(`${tfile}: placed by "${holder.title || "the title"}" and has no section and places nothing; a level with nothing in it`);
      const own = ownImages(r.cut);
      const lead = own.lead.filter((t) => t.type !== "space");
      if (lead.length === 0) warn(`${tfile}: no brief of its own; a placed file opens with the prose that gives its understanding, which is what its card shows`);
      const address = addressFor(holder.address, r.cut.title);
      if (!address.endsWith(slug(r.cut.title))) warn(`${tfile}: another part titled "${r.cut.title}" stands in the same place; this one is addressed ${address}`);
      // a heading whose words the card repeats earns the reader nothing, and doubles the address as well
      if (holder.address.endsWith("/" + slug(r.cut.title)) || holder.address === slug(r.cut.title)) warn(`${tfile}: placed by a brief of the same title, so its card repeats that heading and its address reads ${address}; the heading earns nothing here`);
      const brief: Brief = { address, title: r.cut.title, number: "", written: "", file: tfile, kind: r.kind, body: own.lead, door: true, card: true, stamp: r.stamp };
      briefs.push(brief);
      carried(brief, own, target);
      table.set(target, address);
      table.set(`${target}#${slug(r.cut.title)}`, address);
      gather(own.lead, target, tfile, r.cut.title);
      Object.assign(para, { type: "card", to: address, tokens: undefined, text: undefined });
      tracePlacements(brief, target, tfile);
      traceLevel(r.cut.sections, brief, target, tfile, r.kind);
    });
  };

  // The root: its title and opening are its own brief, and its sections are the first level.
  const r = read(rootFile);
  if ("fault" in r || r.cut.title === null) {
    const why = "fault" in r ? r.fault : "no title";
    return { title: "", root: rel(rootFile), briefs: [], warnings: [`${rel(rootFile)}: ${why}; nothing traced`], traced: new Date().toISOString() };
  }
  const rootOwn = ownImages(r.cut);
  const root: Brief = { address: "", title: r.cut.title, number: "", written: "", file: rel(rootFile), kind: r.kind, body: rootOwn.lead, door: r.cut.sections.length > 0, stamp: r.stamp };
  briefs.push(root);
  carried(root, rootOwn, rootFile);
  addresses.add("");
  table.set(rootFile, "");
  table.set(`${rootFile}#${slug(root.title)}`, "");
  r.cut.strays.forEach((s) => warn(`${root.file}: a second title "${s}"; read as prose`));
  gather(root.body, rootFile, root.file, root.title);
  tracePlacements(root, rootFile, root.file);
  traceLevel(r.cut.sections, root, rootFile, root.file, r.kind);
  root.door = level0("");

  // ## 2.5 Links are rewritten to addresses
  //
  // The table maps each file, and each heading in it, to the address it holds:
  // a file alone is the brief that mounts it, since the file is that brief's
  // level. Every link is now rewritten through that table. A web address is
  // left as it is, and a link to a file the trace never reached is marked as
  // leaving the body.
  const resolveLink = (href: string, file: string): Partial<Tok> => {
    if (href === "") return { out: "owed" };
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      if (!isWeb(href)) warn(`${rel(file)}: a link with the scheme ${href.split(":")[0]}: is not followed`);
      return { out: isWeb(href) ? "web" : "outside" };
    }
    const hash = href.indexOf("#");
    const p = hash < 0 ? href : href.slice(0, hash);
    const anchor = hash < 0 ? "" : href.slice(hash + 1);
    const abs = entryOf(p ? resolve(dirname(file), p) : file);
    const exact = table.get(anchor ? `${abs}#${anchor}` : abs);
    if (exact !== undefined) return { to: exact, href: `#/${exact}` };
    if (anchor && table.has(abs)) {
      warn(`${rel(file)}: a link to ${p || "this file"}#${anchor} names no heading there; it lands on the file`);
      return { to: table.get(abs), href: `#/${table.get(abs)}` };
    }
    return { out: "outside", href: (within(abs) ? relative(rootDir, abs) : "above the root") + (anchor ? `#${anchor}` : "") };
  };
  links.forEach(({ tok, file }) => Object.assign(tok, resolveLink(tok.href ?? "", file)));
  // a quote that is nothing but a lone link to a brief in the body relates that brief, and raises its card outside the shape
  briefs.forEach((b) =>
    b.body.forEach((t) => {
      const m = relatedIn(t);
      if (!m) return;
      if (m.to === undefined) return void warn(`${b.file}: "${b.title || "the title"}" relates ${m.href}, which is not in the body; it stands as a quote`);
      if (m.to === b.address) return void warn(`${b.file}: "${b.title || "the title"}" relates itself; it stands as a quote`);
      Object.assign(t, { type: "related", to: m.to, tokens: undefined, text: undefined });
    }),
  );

  // ## 2.6 Images are measured
  //
  // Every image is given where the page loads it from and, where it can be read,
  // its own size, so the page lays an image at its size before it has loaded. A
  // file in the body is read for its header and served by its path. A remote
  // image is asked for its first bytes, and a size that cannot be had is left to
  // the page, which measures it when it loads. A file that is missing, or is not
  // an image, leaves only its alt text.
  const resolveImage = async (tok: Tok, file: string): Promise<Partial<Tok>> => {
    const href = tok.href ?? "";
    const said = `${rel(file)}: the image ${href || "with no source"}`;
    if (/^https?:/i.test(href)) {
      const size = await remoteSize(href);
      if (!size) warn(`${said} could not be measured; the page measures it when it loads`);
      return { src: href, ...size };
    }
    const abs = href && !/^[a-z][a-z0-9+.-]*:/i.test(href) ? resolve(dirname(file), decoded(href)) : "";
    const fault = !abs || !within(abs) || !existsSync(abs) || statSync(abs).isDirectory() ? "is not a file in the body" : !imageType(abs) ? "is not an image the surface draws" : "";
    if (fault) {
      warn(`${said} ${fault}; its alt text stands`);
      return {};
    }
    // the practice keeps an image in a .img folder beside the file that shows it, or beside a folder above it that
    // covers every file showing it
    const home = dirname(dirname(abs));
    if (basename(dirname(abs)) !== ".img" || !(dirname(file) === home || dirname(file).startsWith(home + sep))) warn(`${said} does not stand in a .img folder beside the file or above it`);
    const size = imageSize(head(abs));
    if (!size) warn(`${said} does not say its size; the page measures it when it loads`);
    const asset = relative(rootDir, abs).split(sep).join("/");
    // a sketch is set into the page rather than shown as an image, so the page's own palette and type reach it
    const svg = imageType(abs) === "image/svg+xml" && isSketch(head(abs)) ? cleanSketch(readFileSync(abs, "utf8")) : undefined;
    return { asset, src: `/asset/${asset.split("/").map(encodeURIComponent).join("/")}?v=${Math.round(statSync(abs).mtimeMs)}`, ...size, ...(svg ? { svg } : {}) };
  };
  await Promise.all(images.map(async ({ tok, file }) => Object.assign(tok, await resolveImage(tok, file))));

  // a file's drawing stands in the .img beside it under the file's own name, linked by nothing but that name, and is set
  // into the page cleaned as a sketch is, so the hue of the branch the file stands under reaches it (practice 8.7)
  // a file's graphic is set into the page, cleaned as a sketch is, so the hue of the branch the file stands under reaches
  // it; its icon stands beside it under its name with .icon before the extension (practice 8.7.1)
  owned.forEach(({ brief, graphic, abs }) => {
    const at = graphic?.asset ? join(rootDir, graphic.asset) : "";
    if (!at || imageType(at) !== "image/svg+xml") return void (graphic?.asset && warn(`${rel(abs)}: its graphic ${graphic.asset} is not an SVG; a graphic is drawn, and it is not shown`));
    brief.drawing = cleanSketch(readFileSync(at, "utf8"));
    const ico = at.replace(/\.svg$/i, ".icon.svg");
    if (existsSync(ico) && statSync(ico).isFile()) brief.icon = cleanSketch(readFileSync(ico, "utf8"));
  });

  // a heading's icon is set into the page cleaned as a file's is, so the hue of its branch reaches it (practice 8.8)
  headed.forEach(({ brief, tok, abs }) => {
    const at = tok.asset ? join(rootDir, tok.asset) : "";
    if (at && imageType(at) === "image/svg+xml") brief.glyph = cleanSketch(readFileSync(at, "utf8"));
    else if (tok.asset || tok.href) warn(`${rel(abs)}: "${brief.title}" carries ${tok.asset ?? tok.href} in its heading, which is not an SVG kept beside it; an icon is drawn, and it is not shown`);
  });

  return { title: root.title, root: root.file, briefs, warnings, traced: new Date().toISOString() };
}

// ## 2.7 What an image says of its size
//
// An image's size is in its first bytes, and reading it there is a few lines per
// format, so no library is brought in. These are pure but for reading a file's
// head and asking a remote image for its own.

type Size = { width: number; height: number };

/** The image formats the page draws, by extension, with the type each is served and carried as. */
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif" };
const imageType = (path: string): string | undefined => IMAGE_TYPES[/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? ""];

const decoded = (href: string): string => {
  try {
    return decodeURI(href);
  } catch {
    return href;
  }
};

/** How far into an image its size is looked for. */
const HEAD = 512 * 1024;

/** The first bytes of a file, which is where an image says its size. */
function head(abs: string): Uint8Array {
  const fd = openSync(abs, "r");
  try {
    const bytes = new Uint8Array(Math.min(HEAD, statSync(abs).size));
    readSync(fd, bytes, 0, bytes.length, 0);
    return bytes;
  } finally {
    closeSync(fd);
  }
}

/** Remote sizes, kept a few minutes, since a remote image may change and a live trace runs on every save. */
const remoteSizes = new Map<string, { at: number; size: Promise<Size | null> }>();

/** A remote image's size, read from as few of its first bytes as it takes; null when it cannot be had. */
function remoteSize(url: string): Promise<Size | null> {
  const kept = remoteSizes.get(url);
  if (kept && Date.now() - kept.at < 5 * 60_000) return kept.size;
  const size = (async (): Promise<Size | null> => {
    try {
      const res = await fetch(url, { headers: { range: `bytes=0-${HEAD - 1}` }, signal: AbortSignal.timeout(5000) });
      if (!res.ok || !res.body) return null;
      const reader = res.body.getReader();
      let bytes = new Uint8Array(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (value) {
          const next = new Uint8Array(bytes.length + value.length);
          next.set(bytes);
          next.set(value, bytes.length);
          bytes = next;
        }
        const found = imageSize(bytes);
        if (found || done || bytes.length >= HEAD) {
          reader.cancel().catch(() => {});
          return found;
        }
      }
    } catch {
      return null;
    }
  })();
  remoteSizes.set(url, { at: Date.now(), size });
  return size;
}

/** An image's size as its own header gives it: PNG, GIF, WebP, JPEG turned as its EXIF says, or SVG; null otherwise. */
function imageSize(b: Uint8Array): Size | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const has = (n: number) => b.length >= n;
  const ascii = (at: number, s: string) => has(at + s.length) && Array.from(s).every((c, i) => b[at + i] === c.charCodeAt(0));
  const size = (width: number, height: number): Size | null => (width > 0 && height > 0 ? { width, height } : null);
  if (ascii(1, "PNG") && has(24)) return size(dv.getUint32(16), dv.getUint32(20));
  if (ascii(0, "GIF8") && has(10)) return size(dv.getUint16(6, true), dv.getUint16(8, true));
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) {
    if (ascii(12, "VP8 ") && has(30)) return size(dv.getUint16(26, true) & 0x3fff, dv.getUint16(28, true) & 0x3fff);
    if (ascii(12, "VP8L") && has(25)) return size(1 + (((b[22] & 0x3f) << 8) | b[21]), 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)));
    if (ascii(12, "VP8X") && has(30)) return size(1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16)));
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    // segments follow one another to the frame header; an EXIF orientation of 5 to 8 turns the image a quarter
    let turned = false;
    for (let i = 2; has(i + 9) && b[i] === 0xff; ) {
      const marker = b[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      const len = dv.getUint16(i + 2);
      if (marker === 0xe1 && ascii(i + 4, "Exif")) {
        const t = i + 10;
        const le = ascii(t, "II");
        const ifd = has(t + 8) ? t + dv.getUint32(t + 4, le) : -1;
        const count = ifd > 0 && has(ifd + 2) ? dv.getUint16(ifd, le) : 0;
        for (let e = 0; e < count && has(ifd + 2 + 12 * (e + 1)); e++) {
          const at = ifd + 2 + 12 * e;
          if (dv.getUint16(at, le) === 0x0112) turned = dv.getUint16(at + 8, le) >= 5;
        }
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const [w, h] = [dv.getUint16(i + 7), dv.getUint16(i + 5)];
        return turned ? size(h, w) : size(w, h);
      }
      i += 2 + len;
    }
    return null;
  }
  const svg = /<svg\b[^>]*>/i.exec(new TextDecoder().decode(b.subarray(0, 8192)))?.[0];
  if (!svg) return null;
  const attr = (name: string) => Number(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`, "i").exec(svg)?.[1] ?? NaN);
  const box = /\sviewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i.exec(svg);
  return attr("width") > 0 && attr("height") > 0 ? size(attr("width"), attr("height")) : box ? size(Number(box[1]), Number(box[2])) : null;
}

/** Whether an SVG is a sketch: its root carries the class, which is what the sketching skill writes. */
const isSketch = (b: Uint8Array): boolean => /<svg\b[^>]*\sclass\s*=\s*["'][^"']*\bsketch\b/i.test(new TextDecoder().decode(b.subarray(0, 8192)));

/** The elements a sketch may hold when it is set into the page: drawing, text and their definitions, and nothing that runs or reaches out. */
export const SKETCH_ELEMENTS = new Set("svg g defs style title desc rect circle ellipse line polyline polygon path text tspan marker lineargradient radialgradient stop clippath mask pattern use symbol".split(" "));

/**
 * A sketch's markup, cleaned for the page: only the elements above, no event attributes, no reference that leaves the
 * file, and no style that fetches. A sketch is written by a session, but its markup is set into the page, so it is
 * cleaned as though it were not.
 */
function cleanSketch(src: string): string {
  const at = src.search(/<svg\b/i);
  const external = /url\(\s*(?!["']?#)[^)]*\)|@import[^;]*;?/gi;
  return new HTMLRewriter()
    .on("*", {
      element(el) {
        if (!SKETCH_ELEMENTS.has(el.tagName)) return void el.remove();
        for (const [name, value] of el.attributes) {
          if (/^on/i.test(name) || (/href$/i.test(name) && !value.startsWith("#"))) el.removeAttribute(name);
          else if (name === "style" && value.replace(external, "none") !== value) el.setAttribute(name, value.replace(external, "none"));
        }
      },
    })
    .on("style", {
      text(t) {
        const kept = t.text.replace(external, "");
        if (kept !== t.text) t.replace(kept, { html: false });
      },
    })
    .transform(at < 0 ? "" : src.slice(at).replace(/<!--[\s\S]*?-->/g, ""));
}

/** Every image the body holds as a file, by its path from the root's directory. */
const assetsOf = (body: Body): string[] => body.briefs.flatMap((b) => [...b.body, ...(b.picture ? [b.picture] : [])].flatMap((t) => (t.type === "image" && t.asset ? [t.asset] : [])));

// ## 2.8 History is had apart from the body
//
// Git's history is a second substrate, a view apart, so nothing here enters the
// body, the trace or the check. Its light tier is every commit that touched the
// root with the files and the briefs it changed, had whole; its heavy tier is
// what one commit changed in the stamped files, line by line and brief by
// brief, had a commit at a time. Both are read from a commit's own diff laid
// against the headings of each file as it stood before and after. A commit
// never changes, so what is read of it is kept in the repository's git folder
// and read again only for commits not yet kept.

/**
 * What a reader's own git settings would change in what is parsed here, pinned: paths unquoted and prefixed a/ and b/,
 * diffs of the whole repository rather than of the folder asked from, and no signatures in the log.
 */
const GIT_PINNED = ["core.quotepath=false", "diff.noprefix=false", "diff.mnemonicPrefix=false", "diff.relative=false", "log.showSignature=false", "color.ui=never"].flatMap((c) => ["-c", c]);

/** Runs git in a folder and hands back what it printed, or throws what it said. */
async function git(cwd: string, args: string[], input?: string): Promise<Buffer> {
  const p = Bun.spawn(["git", ...GIT_PINNED, ...args], { cwd, stdin: input === undefined ? "ignore" : new Blob([input]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`git ${args[0]}: ${err.trim()}`);
  return Buffer.from(out);
}

/**
 * The line each brief of a markdown file begins on, in order, with its path within the file as the trace addresses it;
 * "" is the title and what precedes the first section. Lexing every version of every file whole cost thirty seconds on
 * this repository's history, and lexing its blocks alone no less, so the headings are found by their lines: outside the
 * stamp and the fences, not inside a list, written with hashes or underlined. Only a heading's own lines are lexed,
 * with the file's link definitions, so its slug is the trace's, and a slug a sibling already took is suffixed as the
 * trace suffixes it.
 */
function briefLines(src: string): { line: number; path: string }[] {
  const lines = src.split(/\r?\n/);
  const out = [{ line: 1, path: "" }];
  const open: { depth: number; path: string }[] = [];
  const taken = new Set<string>();
  const stamp = /^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/.exec(src);
  const from = stamp ? stamp[0].split(/\r?\n/).length - (stamp[1] ? 1 : 0) : 0;
  const defs = lines.filter((l) => /^ {0,3}\[[^\]]+\]:\s*\S/.test(l)).join("\n");
  const heading = (text: string, depth: number, line: number) => {
    const tok = (marked.lexer(text.includes("[") && defs ? `${text}\n\n${defs}` : text) as unknown as Tok[]).find((t) => t.type === "heading");
    if (!tok || depth < 2) return;
    open.length = open.findLastIndex((o) => o.depth < depth) + 1;
    const parent = open.length ? open[open.length - 1].path : "";
    const base = (parent ? parent + "/" : "") + slug(splitHeading(textOf(tok.tokens)).title);
    const path = [base, ...Array.from({ length: 99 }, (_, k) => `${base}-${k + 2}`)].find((a) => !taken.has(a))!;
    taken.add(path);
    open.push({ depth, path });
    out.push({ line, path });
  };
  let fence = "";
  let para = -1; // where the paragraph being read began, or -1
  let list = false;
  lines.forEach((l, i) => {
    if (i < from) return;
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(l);
    if (fence) return void (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim() && (fence = ""));
    if (f && !(f[1][0] === "`" && f[2].includes("`"))) return void ((fence = f[1]), (para = -1));
    if (!l.trim()) return void (para = -1);
    const indented = /^[ \t]/.test(l);
    if (/^ {0,3}([-*+]|\d{1,9}[.)])([ \t]|$)/.test(l)) return void ((list = true), (para = -1));
    if (!indented && para < 0) list = false;
    if (list && indented) return;
    const atx = /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(l);
    if (atx) return void ((list = false), (para = -1), heading(l.trim(), atx[1].length, i + 1));
    const under = /^ {0,3}(=+|-+)[ \t]*$/.exec(l);
    if (under && para >= 0) return void (heading(lines.slice(para, i + 1).join("\n"), under[1][0] === "=" ? 1 : 2, para + 1), (para = -1));
    if (para < 0 && !/^ {0,3}>/.test(l)) para = i;
  });
  return out;
}

/** The brief a line falls in: the last to begin at or before it. */
const briefAt = (lines: { line: number; path: string }[], n: number): string => lines.findLast((l) => l.line <= n)?.path ?? "";

/** The blobs a batch of object names hold, as text, read from one git process. */
async function blobs(cwd: string, names: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!names.length) return out;
  const buf = await git(cwd, ["cat-file", "--batch"], names.join("\n") + "\n");
  let at = 0;
  names.forEach((name) => {
    const eol = buf.indexOf(10, at);
    const [, type, size] = buf.subarray(at, eol).toString().split(" ");
    at = eol + 1;
    if (type !== "blob") return; // "missing"
    out.set(name, buf.subarray(at, at + Number(size)).toString("utf8"));
    at += Number(size) + 1;
  });
  return out;
}

/** One hunk of a diff: where it begins in the file before and after, and the lines it took and gave. */
type Hunk = { old: number; new: number; removed: string[]; added: string[] };

/** What a commit's diff did to one file: its blobs before and after, "" where there was none, and its hunks. */
type FileDiff = { path: string; old: string; new: string; add: number; del: number; hunks: Hunk[] };

/** A path git wrote in C's quoting, where it has characters it will not write bare. */
const unquote = (q: string): string => {
  const bytes: number[] = [];
  const esc: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, "\\": 92 };
  for (let i = 1; i < q.length - 1; i++) {
    if (q[i] !== "\\") bytes.push(...new TextEncoder().encode(q[i]));
    else if (/[0-7]/.test(q[i + 1])) bytes.push(parseInt(q.slice(i + 1, i + 4), 8)), (i += 3);
    else bytes.push(esc[q[i + 1]] ?? q.charCodeAt(i + 1)), i++;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
};

/** The one path of `a/P b/P`, the two halves of a diff's first line, quoted or bare. */
const pathOfDiff = (rest: string): string => {
  if (rest.startsWith('"')) return unquote(/^"(?:[^"\\]|\\.)*"/.exec(rest)![0]).slice(2);
  return rest.slice(2, 2 + (rest.length - 5) / 2);
};

/** Parses `git log -p -U0 --full-index` output, each commit opened by a record separator and its hash, into the files each changed. */
function parseDiffs(text: string): Map<string, FileDiff[]> {
  const out = new Map<string, FileDiff[]>();
  text.split("\x1e").filter(Boolean).forEach((rec) => {
    const lines = rec.split("\n");
    const files: FileDiff[] = [];
    out.set(lines[0].trim(), files);
    let f: FileDiff | undefined;
    let h: Hunk | undefined;
    lines.slice(1).forEach((l) => {
      // renames are off, so both sides name one path; it is read here, where a change of mode or an empty file has it too
      if (l.startsWith("diff --git ")) return void ((h = undefined), files.push((f = { path: pathOfDiff(l.slice(11)), old: "", new: "", add: 0, del: 0, hunks: [] })));
      if (!f) return;
      const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (at) return void f.hunks.push((h = { old: Number(at[1]), new: Number(at[2]), removed: [], added: [] }));
      // the header of a file's diff stands before its first hunk, so a removed line that reads "-- " is never taken for one
      if (!h) {
        const idx = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(l);
        if (idx) return void ((f.old = /^0+$/.test(idx[1]) ? "" : idx[1]), (f.new = /^0+$/.test(idx[2]) ? "" : idx[2]));
        return;
      }
      if (l.startsWith("-")) return void (f.del++, h.removed.push(l.slice(1)));
      if (l.startsWith("+")) return void (f.add++, h.added.push(l.slice(1)));
    });
  });
  return out;
}

/** Commits' diffs read and laid against the headings: the diffs in one git process, the files as they stood in another. */
async function readDiffs(cwd: string, hashes: string[]): Promise<{ diffs: Map<string, FileDiff[]>; underRule: (f: FileDiff) => boolean; briefOf: (f: FileDiff, side: "old" | "new", line: number) => string }> {
  const log = await git(cwd, ["log", "--no-walk=unsorted", "--stdin", "-p", "-U0", "--full-index", "--no-renames", "--no-color", "--no-ext-diff", "--diff-merges=off", "--format=%x1e%H", "--", "."], hashes.join("\n") + "\n");
  const diffs = parseDiffs(log.toString("utf8"));
  const md = (p: string) => /\.md$/i.test(p);
  const names = [...new Set([...diffs.values()].flat().filter((f) => md(f.path)).flatMap((f) => [f.old, f.new].filter(Boolean)))];
  const text = await blobs(cwd, names);
  const lined = new Map<string, { line: number; path: string }[]>();
  const linesOf = (blob: string) => (lined.has(blob) ? lined.get(blob)! : (lined.set(blob, briefLines(text.get(blob) ?? "")), lined.get(blob)!));
  const stampedBlob = (blob: string) => !!blob && stamped(text.get(blob) ?? "") !== null;
  return {
    diffs,
    underRule: (f) => md(f.path) && (stampedBlob(f.old) || stampedBlob(f.new)),
    briefOf: (f, side, line) => briefAt(linesOf(side === "old" ? f.old : f.new), line),
  };
}

/**
 * What a commit changed in a stamped file, brief by brief: a hunk that runs across a heading is cut there, each line
 * going to the brief it stands in, and a run of nothing but blank lines is no change.
 */
function changesIn(f: FileDiff, briefOf: (f: FileDiff, side: "old" | "new", line: number) => string): Change[] {
  return f.hunks.flatMap((h) => {
    const by = new Map<string, Change>();
    const put = (brief: string, side: "removed" | "added", text: string, line: number) => {
      const c = by.get(brief) ?? (by.set(brief, { brief, removed: [], added: [] }), by.get(brief)!);
      if (!c[side].length) c[side === "removed" ? "old" : "new"] = line;
      c[side].push(text);
    };
    h.removed.forEach((t, i) => put(briefOf(f, "old", h.old + i), "removed", t, h.old + i));
    h.added.forEach((t, i) => put(briefOf(f, "new", h.new + i), "added", t, h.new + i));
    return [...by.values()].filter((c) => [...c.removed, ...c.added].some((t) => t.trim()));
  });
}

/** Reads the commits not yet kept into history's light tier: the files each changed, and in a stamped file the briefs. */
async function readCommits(cwd: string, prefix: string, heads: { hash: string; parents: string[]; author: string; date: string; subject: string }[]): Promise<Commit[]> {
  if (!heads.length) return [];
  const { diffs, underRule, briefOf } = await readDiffs(cwd, heads.map((h) => h.hash));
  return heads.map((h) => ({
    ...h,
    files: (diffs.get(h.hash) ?? [])
      .filter((f) => f.path.startsWith(prefix))
      .map((f) => {
        const briefs = underRule(f) ? [...new Set(changesIn(f, briefOf).map((c) => c.brief))] : undefined;
        return { path: f.path.slice(prefix.length), add: f.add, del: f.del, ...(briefs ? { briefs } : {}) };
      }),
  }));
}

/** Where a root stands in its repository, and where what is kept of its history lives in the repository's git folder. */
async function repoOf(rootArg: string): Promise<{ cwd: string; prefix: string; kept: (name: string) => Promise<string> }> {
  const cwd = dirname(rootFileOf(rootArg));
  const [prefix, shallow] = (await git(cwd, ["rev-parse", "--show-prefix", "--is-shallow-repository"])).toString().split("\n");
  // a clone of a few commits would tell a history that never happened, the first of them adding every file there is
  if (shallow === "true") throw new Error("a shallow clone holds only part of its history, so none is read");
  // a commit is read for the files under one root, so each root keeps its own, named by the root's path
  const tag = prefix ? "-" + Bun.hash(prefix).toString(36) : "";
  return { cwd, prefix, kept: async (name) => resolve(cwd, (await git(cwd, ["rev-parse", "--git-path", `surface/${name.replace("*", tag)}`])).toString().trim()) };
}

/** History's heavy tier for commits, keyed by hash: what each changed in the stamped files under the root, line by line. */
async function changesOf(cwd: string, prefix: string, hashes: string[]): Promise<Map<string, Changes>> {
  const { diffs, underRule, briefOf } = await readDiffs(cwd, hashes);
  return new Map(
    hashes.map((hash) => [
      hash,
      {
        hash,
        files: (diffs.get(hash) ?? []).filter((f) => f.path.startsWith(prefix) && underRule(f)).map((f) => ({ path: f.path.slice(prefix.length), changes: changesIn(f, briefOf) })),
      },
    ]),
  );
}

/**
 * A lone link of the git scheme, which in the history places a commit, `git:<hash>`, or a run of them,
 * `git:<first>..<last>`; one whose target is neither is still a placement, and says so, rather than being read as prose.
 */
function gitPlacement(tok: Tok): { href: string; from: string; to: string } | { href: string; fault: true } | null {
  const inline = bare(tok);
  const link = tok.type === "paragraph" && inline.length === 1 && inline[0].type === "link" ? inline[0] : null;
  if (!link || !/^git:/i.test(link.href ?? "")) return null;
  const m = /^git:([0-9a-f]{4,64})(?:\.\.([0-9a-f]{4,64}))?$/i.exec(link.href!);
  return m ? { href: link.href!, from: m[1].toLowerCase(), to: (m[2] ?? m[1]).toLowerCase() } : { href: link.href!, fault: true };
}

/**
 * The history, traced: the stories of `history.md` beside the root's entry, with the commits they place standing
 * beneath them as leaves, and every commit no story tells standing among the stories where it happened. It is handed
 * over flat, as the body is, newest first since it is a record: each story before what stands beneath it, and each
 * level ordered by time, a story taking the place of the newest commit it tells. A leaf's address is its story's with
 * the commit's hash beneath it, cut as git cuts one and lengthened where two commits would meet; the leaf carries the
 * full hash, and the light tier holds the rest of the commit.
 */
async function traceHistory(rootArg: string, read?: History): Promise<Body> {
  const rootDir = dirname(rootFileOf(rootArg));
  const file = join(rootDir, "history.md");
  // told from the history the caller has already read, where it has, so a commit landing between the two reads never
  // leaves a story naming a commit the light tier does not hold
  const past = read ?? (await historyOf(rootArg));
  const { cwd } = await repoOf(rootArg);
  const told = existsSync(file) ? await trace(file) : null;
  // a link of the git scheme is the history's own, so the trace's word that it is not followed is not a fault here;
  // and a file that is not under the rule is said once, as the history's, rather than as a placement skipped
  const warnings = told && told.briefs.length === 0 ? ["history.md is not under the rule, so no story is read"] : (told?.warnings ?? []).filter((w) => !w.includes("the scheme git:"));
  const warn = (w: string) => void warnings.push(`history.md: ${w}`);
  const root: Brief = told?.briefs[0] ?? { address: "", title: "History", number: "", written: "", file: "history.md", kind: "record", body: [], door: false };
  // the history places commits and not files: a lone link to a file would pull that file's briefs in as stories, so
  // what the trace reached in other files is left out, and the link says so
  const stories = told ? told.briefs.slice(1).filter((b) => b.file === root.file) : [];
  told?.briefs.slice(1).forEach((b) => b.file !== root.file && b.card && warn(`"${told.briefs.find((x) => x.address === parentOf(b.address))?.title ?? root.title}" places ${b.file}; the history places commits, not files, and it is left out`));
  if (told && root.kind !== "record") warn(`stamped as ${root.kind}; the history is a record`);
  const commits = past.commits;
  const at = new Map(commits.map((c, i) => [c.hash, i]));
  // the least length at which every hash under the root is told apart, and never shorter than git's own seven
  const cut = (() => {
    for (let n = 7; n < 64; n++) if (new Set(commits.map((c) => c.hash.slice(0, n))).size === commits.length) return n;
    return 64;
  })();
  const find = (short: string, said: string): number | null => {
    const hits = commits.filter((c) => c.hash.startsWith(short));
    if (hits.length === 1) return at.get(hits[0].hash)!;
    warn(`${said} names ${short}, which ${hits.length ? `is ${hits.length} commits under the root; give more of the hash` : "is no commit under the root"}`);
    return null;
  };
  /**
   * The commits under the root from one commit to another, both held, by descent: the first, and every commit that
   * descends from it and is an ancestor of the last, which is git's ancestry path. So a run is read by descent and not by
   * date, and what was made on another branch, forked before the first and merged before the last, is not taken in; a
   * plain range, first^..last, would take it, since it is an ancestor of the last and not of the first's parents.
   */
  const between = async (first: number, last: number): Promise<number[]> => {
    const out = await git(cwd, ["log", "--format=%H", "--ancestry-path", `${commits[first].hash}..${commits[last].hash}`, "--", "."]);
    const found = out.toString().split("\n").flatMap((h: string) => (at.has(h) ? [at.get(h)!] : []));
    return [first, ...found].sort((x: number, y: number) => x - y);
  };
  // what each story places, in the order its links stand; the list is newest first, so a run's first is its oldest
  // and stands at the larger index
  const own = new Map<string, number[]>();
  const placedBy = new Map<number, string>();
  for (const b of [root, ...stories]) {
    const said = `"${b.title}"`;
    const mine: number[] = [];
    const kept: Tok[] = [];
    for (const t of b.body) {
      const g = gitPlacement(t);
      if (!g) {
        kept.push(t);
        continue;
      }
      if ("fault" in g) {
        warn(`${said} places ${g.href}, which is neither a commit's hash of four characters or more nor a run of two`);
        continue;
      }
      let from = find(g.from, said);
      let to = g.to === g.from ? from : find(g.to, said);
      if (from === null || to === null) continue;
      if (from < to) {
        warn(`${said} places ${g.from}..${g.to}, whose first is newer than its last; a run is written oldest first, and it is read the other way round`);
        [from, to] = [to, from];
      }
      const run = from === to ? [from] : await between(from, to);
      // a first that is no ancestor of the last has nothing descending from it to the last, and the run is the first alone
      if (from !== to && !run.includes(to)) warn(`${said} places ${g.from}..${g.to}, and ${g.from} is not an ancestor of ${g.to}; only ${g.from} is placed`);
      // separate links are written newest first, as the record is, so each stands older than the one before it
      if (mine.length && Math.min(...run) <= Math.max(...mine)) warn(`${said} places ${g.from === g.to ? g.from : `${g.from}..${g.to}`} out of time's order; the record stands newest first`);
      run.forEach((i) => {
        const was = placedBy.get(i);
        if (was !== undefined) return warn(`${said} places ${commits[i].hash.slice(0, cut)}, which "${was}" already tells; a commit is told once`);
        placedBy.set(i, b.title);
        mine.push(i);
      });
    }
    b.body = kept;
    // a git link anywhere else places nothing, and a reader who wrote one meant it to
    linksIn(kept)
      .filter((l) => /^git:/i.test(l.href ?? ""))
      .forEach((l) => warn(`${said} links ${l.href} inside other prose, which places nothing; a commit is placed by a paragraph that is its link alone`));
    own.set(b.address, mine);
  }
  if (own.get("")!.length) warn(`the history's own brief places commits; a commit is placed by the story that tells it`);
  // a story's run is its own commits and every smaller story's beneath it, and it leaves nothing out between its ends
  const kids = (a: string) => stories.filter((b) => parentOf(b.address) === a && b.address !== a);
  const runOf = new Map<string, number[]>();
  const gather = (a: string): number[] => {
    const all = [...(own.get(a) ?? []), ...kids(a).flatMap((k) => gather(k.address))].sort((x, y) => x - y);
    runOf.set(a, all);
    return all;
  };
  gather("");
  // what each story's run spans, by descent from its oldest commit to its newest
  const span = new Map<string, number[]>();
  for (const b of stories) {
    const run = runOf.get(b.address)!;
    if (!run.length) {
      warn(`"${b.title}" tells no commit, so it has no place in time and stands first`);
      continue;
    }
    const whole = run.length === 1 ? run : await between(run[run.length - 1], run[0]);
    span.set(b.address, whole);
    const left = whole.filter((i) => !run.includes(i)).length;
    if (left) warn(`"${b.title}" leaves out ${left === 1 ? "a commit" : `${left} commits`} between its first and its last; a story's commits are one run`);
  }
  // no two stories beside each other overlap: neither tells a commit the other's run spans. A story may hold a smaller
  // one whole, which is nesting
  for (const a of ["", ...stories.map((b) => b.address)]) {
    const level = kids(a).filter((k) => span.has(k.address));
    level.forEach((x, i) =>
      level.slice(i + 1).forEach((y) => {
        const crosses = (p: string, q: string) => runOf.get(p)!.some((c) => span.get(q)!.includes(c));
        if (crosses(x.address, y.address) || crosses(y.address, x.address)) warn(`"${x.title}" and "${y.title}" overlap; a story holds a smaller one whole or stands apart from it`);
      }),
    );
  }
  // the flat list: each level in time's order, newest first, a story standing where its newest commit would
  const taken = new Set(stories.map((b) => b.address));
  const leaf = (i: number, parent: string): Brief => {
    const c = commits[i];
    const at = (h: string) => (parent ? `${parent}/${h}` : h);
    // a story titled as a hash would share the leaf's address, and then the leaf takes the whole hash
    const address = taken.has(at(c.hash.slice(0, cut))) ? at(c.hash) : at(c.hash.slice(0, cut));
    // the subject stands in the light tier, which the page joins by the hash, so it is not carried twice
    return { address, title: "", number: "", written: "", file: "history.md", kind: "commit", body: [], door: false, commit: c.hash };
  };
  const untold = commits.map((_, i) => i).filter((i) => !placedBy.has(i));
  const when = (a: string) => runOf.get(a)?.[0] ?? -1;
  const briefs: Brief[] = [root];
  const titleOf = (a: string) => (a === "" ? root.title : (stories.find((b) => b.address === a)?.title ?? a));
  const lay = (holder: Brief, placed: number[]): void => {
    const a = holder.address;
    const items = [...kids(a).map((b) => ({ t: when(b.address), b, story: true })), ...placed.map((i) => ({ t: i, b: leaf(i, a), story: false }))].sort((x, y) => x.t - y.t);
    // the stories are written newest first, and read in time's order whatever order they were written in; one that
    // tells no commit has no time, and is said once already
    const dated = (b: Brief) => runOf.get(b.address)!.length > 0;
    const written = kids(a).filter(dated).map((b) => b.address);
    const timed = items.filter((x) => x.story && dated(x.b)).map((x) => x.b.address);
    if (written.join("|") !== timed.join("|")) warn(`the stories under "${titleOf(a)}" are not written newest first; they are read in time's order`);
    holder.door = items.length > 0;
    items.forEach((x) => {
      briefs.push(x.b);
      if (x.story) lay(x.b, own.get(x.b.address) ?? []);
    });
  };
  lay(root, [...untold, ...own.get("")!].sort((x, y) => x - y));
  return { title: root.title, root: "history.md", briefs, warnings, traced: new Date().toISOString() };
}

/** Writes what is kept whole or not at all, so a request that reads it while another writes it never reads half. */
const keep = (file: string, data: unknown): void => {
  mkdirSync(dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  writeFileSync(part, JSON.stringify(data));
  renameSync(part, file);
};

/** One commit's heavy tier, read once and kept by its hash; a hash no commit under the root holds is none. */
async function commitOf(rootArg: string, hash: string): Promise<Changes | null> {
  const { cwd, prefix, kept } = await repoOf(rootArg);
  const file = await kept(`commits*/${hash}.json`);
  try {
    const c = JSON.parse(readFileSync(file, "utf8"));
    if (c.form === HISTORY_FORM) return c.changes;
  } catch {}
  // a commit is one the light tier holds, which is kept, so a hash that is none costs no more than reading it
  if (!(await historyOf(rootArg)).commits.some((c) => c.hash === hash)) return null;
  const changes = (await changesOf(cwd, prefix, [hash])).get(hash)!;
  keep(file, { form: HISTORY_FORM, changes });
  return changes;
}

/** What the cache is written in; a change to how a commit is read changes it, and every kept commit is read again. */
const HISTORY_FORM = 3;

/** History's light tier for the root: every commit that touched it, newest first, reading only what the cache does not hold. */
async function historyOf(rootArg: string): Promise<History> {
  const { cwd, prefix, kept: keptAt } = await repoOf(rootArg);
  const cacheFile = await keptAt("history*.json");
  let kept: Record<string, Commit> = {};
  try {
    const c = JSON.parse(readFileSync(cacheFile, "utf8"));
    if (c.form === HISTORY_FORM) kept = c.commits;
  } catch {}
  const listed = (await git(cwd, ["log", "--format=%x1e%H%x1f%P%x1f%an%x1f%aI%x1f%s", "--", "."])).toString("utf8").split("\x1e").filter(Boolean).map((r) => {
    const [hash, parents, author, date, subject] = r.replace(/\n+$/, "").split("\x1f");
    return { hash, parents: parents ? parents.split(" ") : [], author, date, subject };
  });
  const fresh = await readCommits(cwd, prefix, listed.filter((h) => !kept[h.hash]));
  if (fresh.length) {
    fresh.forEach((c) => (kept[c.hash] = c));
    keep(cacheFile, { form: HISTORY_FORM, commits: kept });
  }
  return { head: listed[0]?.hash ?? "", commits: listed.map((h) => kept[h.hash]), traced: new Date().toISOString() };
}

/**
 * When each brief's own prose was last edited, by blaming each file the body reads: the newest line from a brief's
 * heading to the next heading is when the brief was last touched. It is a second substrate and is read apart from the
 * body, after it, and never inside it; what a file's blame said is kept by its text and git's head, so a reread blames
 * only a file that changed. A tree that is not a repository has no edits to tell.
 */
const blamed = new Map<string, { key: string; lines: { hash: string; author: string; time: number; subject: string }[] }>();
async function editsOf(rootArg: string, body: Body): Promise<Edits> {
  const rootDir = dirname(rootFileOf(rootArg));
  const head = (await git(rootDir, ["rev-parse", "HEAD"])).toString().trim();
  // what was blamed is kept in git's own folder as the history is, so a process started again blames nothing unchanged
  const store = await (await repoOf(rootArg)).kept("edits*.json");
  if (!blamed.size)
    try {
      const c = JSON.parse(readFileSync(store, "utf8"));
      if (c.form === HISTORY_FORM) Object.entries(c.files as Record<string, { key: string; lines: [] }>).forEach(([f, v]) => blamed.set(f, v));
    } catch {}
  let changed = false;
  const roots = new Map<string, string>();
  // a file's root is its shallowest brief, where the body placed it, and its sections stand beneath that address
  body.briefs.forEach((b) => {
    const at = roots.get(b.file);
    if (at === undefined || depthOf(b.address) < depthOf(at)) roots.set(b.file, b.address);
  });
  const known = new Set(body.briefs.map((b) => b.address));
  const commits: Edits["commits"] = [];
  const index = new Map<string, number>();
  const at: Edits["at"] = {};
  const blame = async (file: string) => {
    const src = readFileSync(join(rootDir, file), "utf8");
    const key = `${head} ${Bun.hash(src)}`;
    const kept = blamed.get(file);
    if (kept?.key === key) return { src, lines: kept.lines };
    const out = (await git(rootDir, ["blame", "--incremental", "--", file])).toString("utf8").split("\n");
    const info = new Map<string, { author: string; time: number; subject: string }>();
    const lines: { hash: string; author: string; time: number; subject: string }[] = [];
    for (let i = 0; i < out.length; i++) {
      const m = /^([0-9a-f]{40,64}) \d+ (\d+) (\d+)$/.exec(out[i]);
      if (!m) continue;
      const [hash, from, count] = [m[1], Number(m[2]), Number(m[3])];
      const said = info.get(hash) ?? { author: "", time: 0, subject: "" };
      for (i++; i < out.length && !out[i].startsWith("filename "); i++) {
        const [k, ...v] = out[i].split(" ");
        if (k === "author") said.author = v.join(" ");
        else if (k === "author-time") said.time = Number(v[0]);
        else if (k === "summary") said.subject = v.join(" ");
      }
      info.set(hash, said);
      for (let n = 0; n < count; n++) lines[from - 1 + n] = { hash, ...said };
    }
    blamed.set(file, { key, lines });
    changed = true;
    return { src, lines };
  };
  // a few files at once, so a cold read of every file is not one long queue nor every process at once
  const files = [...roots.keys()].filter((f) => /\.md$/i.test(f) && existsSync(join(rootDir, f)));
  const read = new Map<string, Awaited<ReturnType<typeof blame>>>();
  for (let i = 0; i < files.length; i += 8) await Promise.all(files.slice(i, i + 8).map(async (f) => read.set(f, await blame(f).catch(() => ({ src: "", lines: [] })))));
  files.forEach((file) => {
    const { src, lines } = read.get(file)!;
    if (!lines.length) return;
    const starts = briefLines(src);
    const root = roots.get(file)!;
    // an opening's prose begins at its title: the stamp and the graphic above it are the file's dress, swept across every file at once
    const title = src.split(/\r?\n/).findIndex((l: string) => /^ {0,3}# /.test(l));
    if (starts[0] && title >= 0) starts[0].line = title + 1;
    starts.forEach((st, k) => {
      const address = st.path ? (root ? `${root}/${st.path}` : st.path) : root;
      if (!known.has(address)) return;
      const end = (starts[k + 1]?.line ?? lines.length + 1) - 1;
      let newest: (typeof lines)[number] | undefined;
      for (let n = st.line - 1; n < end; n++) if (lines[n] && (!newest || lines[n].time > newest.time)) newest = lines[n];
      if (!newest) return;
      // lines not yet committed are blamed on a hash of noughts, at the time the blame was read
      if (/^0+$/.test(newest.hash)) return void (at[address] = [newest.time, -1]);
      if (!index.has(newest.hash)) (index.set(newest.hash, commits.length), commits.push([newest.hash.slice(0, 7), newest.author, newest.time, newest.subject]));
      at[address] = [newest.time, index.get(newest.hash)!];
    });
  });
  if (changed) keep(store, { form: HISTORY_FORM, files: Object.fromEntries([...blamed].filter(([f]) => roots.has(f))) });
  return { commits, at };
}

// # 3. How it is drawn
//
// The page draws from a small shared state and nothing else: the body and its
// index, the address in focus, the address the pointer rests on, the scope, the
// fold of every brief in the lane, and the settings. Wide, the page is a row of
// programs the reader lays by hand; where the lane stands alone it is one pane, the
// prose or the map, with the shape as a rail beside the prose. The prose is the lane;
// the rest are widgets, plain functions in one table. Everything drawn that names a
// brief carries its address, which is what keeps every widget in step.
// The pure functions come first, the ones that touch the document after them.

// ## 3.1 What the page holds

type Index = {
  by: Map<string, Brief>;
  children: Map<string, Brief[]>;
  own: Map<string, number>;
  branch: Map<string, number>;
  backlinks: Map<string, Set<string>>;
  depth: number;
};

/** A brief in the lane stands at its face or whole; a brief not in the lane has no fold. */
type Fold = "face" | "whole";

/** A program standing in a column, and, where it grows, its share of the height the growing ones have. */
type Item = { k: string; h?: number };
/** A column of the row: its width where the reader pulled it, and the programs it stacks, the top first. */
type Column = { w?: number; items: Item[] };
/** The panes: the prose, the map, and the plate at full size, which wide is the plate's program. */
type PaneName = "lane" | "canvas" | "dish";
/** The least width the canvas stands in beside the lane; narrower, it gives way. */
const CANVAS_MIN = 360;
type Theme = "light" | "dark" | "system";
const THEMES: Theme[] = ["light", "dark", "system"];
/** The three faces a heading or the prose can be set in. */
type Face = "serif" | "sans" | "mono";
const FACES: Face[] = ["serif", "sans", "mono"];
/**
 * Each face by the family it names, its x-height as measured in the browser, and a lift. A face is sized to the
 * serif's x-height, so all three read at one size; the sans is lifted a step past that, since its letters are
 * narrower and lighter than the serif's and read smaller at the same x-height.
 */
const FACE: Record<Face, { family: string; x: number; lift: number }> = {
  serif: { family: "var(--serif)", x: 0.452, lift: 1 },
  sans: { family: "var(--sans)", x: 0.486, lift: 1.04 },
  mono: { family: "var(--mono)", x: 0.486, lift: 1 },
};
/** How much a face is scaled against the serif. */
const sizeOf = (f: Face): number => (FACE.serif.x / FACE[f].x) * FACE[f].lift;
type Settings = {
  zoom: number;
  ratio: number;
  measure: number;
  gap: number;
  /** the step every brief but the highlighted one is dimmed by */
  dim: number;
  /** the run of the fade at the top and the bottom of the lane, in hundredths of its height */
  fade: number;
  /** the spacing of the prose's lines, as a multiple of the serif's size */
  leading: number;
  /** the height of a file's bar where the files a brief holds are drawn, in pixels */
  figure: number;
  /** the most width the canvas takes beside or without the lane, so a wide screen keeps its space */
  canvas: number;
  /** where the reading line stands: always at the middle, or easing onto the opening and the last brief at the ends */
  line: "middle" | "ends";
  /** what a brief weighs in the figures that weigh: the cost of its text alone, or the experience of it, its images counted as the room they take */
  weight: "cost" | "experience";
  flick: number;
  /** light, dark, or whichever the system is set to */
  theme: Theme;
  /** the face of the headings, and of the prose */
  headings: Face;
  prose: Face;
  /** which line draws the nesting within a file: a spine down the left, or one threading from row to row */
  tree: "spine" | "thread";
  /** whether the face of what is selected on the canvas stands beside it */
  face: "shown" | "hidden";
  /** which way each canvas lays its root's level: down, as a file's levels go, or across as a trunk; the body's runs down and the history's across unless turned */
  trunk: { body: "down" | "across"; history: "down" | "across" };
  /** whether each canvas draws a node as a box, or as its name alone on the lines of a file tree; both start in boxes */
  nodes: { body: "boxes" | "text"; history: "boxes" | "text" };
  /** whether each canvas draws from the root of its world, or from the scope as the plate may; both start from the root */
  mapFrom: { body: "whole" | "scope"; history: "whole" | "scope" };
  /** where the lane stands alone: the one pane it shows, and the edge the rail stands at beside the prose, if anywhere */
  alone: { pane: "lane" | "canvas"; rail: "left" | "right" | null };
  /** wide, the page laid by hand: a row of columns, each a stack of programs, the left first */
  layout: Column[];
  /** the adjunct each prose holds in its gutter at the left and at the right, or none */
  gutters: Record<"body" | "history", [string | null, string | null]>;
  /** where the row is narrower than the page, whether the room left over is spread among the spaces or stands at the two edges */
  room: "spread" | "centred";
  /** the edge the dock stands along */
  dock: "foot" | "left";
  /** whether each canvas brings where the reader is into view as they move, or keeps the view they left it at */
  follow: { body: boolean; history: boolean };
  /** whether the plate draws the body whole, or only the reading the reader is scoped to */
  plate: "whole" | "scope";
  /** whether the plate draws a cell per brief where they can be seen, or a cell per file only */
  plateGrain: "brief" | "file";
  /** whether git's programs are offered at all: off until a reader turns them on */
  git: "off" | "on";
  /** whether the page stands fixed as the defaults lay it, or is laid by hand: dragged, sized, and kept as layouts */
  arrange: "fixed" | "hand";
  /** the widths a reader pulled the fixed row's programs to, by program, kept apart from the layout laid by hand */
  fixedWidths: Record<string, number>;
  /** whether a brief's slice of the colour wheel is shared among every brief beneath it, or among the files placed in it */
  colour: "brief" | "file";
  /** where the colour wheel is laid from: the root, or, as a trial, the scope, all outside it grey */
  colourFrom: "root" | "scope";
  /** whether the way down names every brief on the way to the focus, or only the files, the focus told by its number */
  crumb: "brief" | "file";
  /** whether the tree stands dense, a row a line and a long name cut, or open, with room between rows and names whole */
  treeRoom: "dense" | "open";
  /** whether the shape's blocks stand narrow, a scrollbar's width, or wide as they stood while it carried marks */
  shapeRoom: "narrow" | "wide";
  treeSprouts: "shown" | "hidden";
  /** whether every step of the tree's way stands among its level, or only those the reader opened */
  treeWhole: "way" | "whole";
  /** whether the tree lists a level whose briefs all stand folded, or draws it as its figure beneath the brief above */
  treeLevels: "all" | "unfolded";
  /** how many words a minute the reader reads, which a card's reading time is reckoned at */
  speed: number;
  /** how strongly the ground takes the run of the reading open's slice of the wheel: 0 plain, 1 the most it gives */
  tint: number;
  /** how far a heading's title is drawn from ink towards its branch's hue: 0 ink, 1 the hue */
  heads: number;
  /** the layouts kept by number, nine slots, each how the page is laid; the slot of the one in use stands empty, since the page itself holds it */
  layouts: (Held | null)[];
  /** the slot of the layout in use */
  slot: number;
};

const DEFAULTS: Settings = {
  zoom: 1,
  ratio: 1.45,
  measure: 600,
  gap: 32,
  dim: 0.4,
  fade: 12,
  leading: 1.45,
  figure: 4,
  canvas: 720,
  line: "ends",
  weight: "cost",
  flick: 1,
  theme: "system",
  headings: "serif",
  prose: "sans",
  tree: "spine",
  face: "shown",
  trunk: { body: "down", history: "across" },
  nodes: { body: "boxes", history: "boxes" },
  mapFrom: { body: "whole", history: "whole" },
  alone: { pane: "lane", rail: "left" },
  layout: [{ items: [{ k: "prose" }] }, { items: [{ k: "shape" }] }, { items: [{ k: "tree" }] }],
  gutters: { body: [null, null], history: [null, null] },
  room: "centred",
  dock: "foot",
  follow: { body: true, history: true },
  plate: "whole",
  plateGrain: "brief",
  git: "off",
  arrange: "fixed",
  fixedWidths: {},
  colour: "brief",
  colourFrom: "root",
  crumb: "brief",
  treeRoom: "dense",
  shapeRoom: "narrow",
  treeSprouts: "shown",
  treeWhole: "way",
  treeLevels: "all",
  speed: 230,
  tint: 0.15,
  heads: 1,
  layouts: Array.from({ length: 9 }, () => null),
  slot: 0,
};

/** The reader's settings: the page's own, and no reading's. */
let settings: Settings = { ...DEFAULTS };
/** Set while a drag is in progress, so pointing does not fight it. */
let scrubbing = false;
/** The focus a keyed move is scrolling to; held until the scroll settles, so the marks do not follow every brief passed. */
let holding: string | null = null;

/**
 * A world: one reading of one body, the body's or git's history, and the elements it is drawn in. The page holds two,
 * and the state is whichever one something is being drawn or done in now.
 */
type World = {
  name: WorldName;
  body: Body | null;
  index: Index | null;
  /** the brief under the reading line; its address is the page's address */
  focus: string;
  pointed: string | null;
  /** every brief in the lane and its fold; a brief absent here is not drawn */
  folds: Map<string, Fold>;
  /** the brief whose holon the lane shows: "" for the whole body */
  scope: string;
  /** how the reader came here: every move they made, oldest first, each with the lane as it stood before it */
  trail: Hop[];
  /** the lane as it stood before each change the reader made, for escape to undo, and what escape undid, to make again */
  undos: Snapshot[];
  redos: Snapshot[];
  /** the node the reader stands on in the map. It is not the focus, since opening something is not going to it */
  picked: string | null;
  /**
   * Which of a placed file's two rows the selection stands on: one brief is drawn twice, as the card in the prose
   * that placed it and as the head of the reading it opens, and the two are different places to stand.
   */
  onHead: boolean;
  /**
   * Every reading standing open on the map. Opening adds to it and never takes away, so the map spreads as a tree
   * where the reader opens and stays a single path where they close behind them; which of the two it is, is theirs.
   */
  opened: string[];
  // what was measured of the world as it was drawn, kept with the world it measured
  /** the map's pan and zoom */
  view: View;
  /**
   * The body the canvas was last fitted to, and at what width, so it fits when it is first drawn and never moves under a
   * fold, and fits again when its pane is given another width, since a map fitted to a pane that has since halved runs
   * off its edge. A view the reader moved by hand is theirs, and a width does not take it back.
   */
  fitted: string | null;
  fittedWidth: number;
  /** the focus the view was last brought to; null until the first draw, so arriving always brings the reader into view */
  followed: string | null;
  /** whether the reader has moved the view by hand: half of going astray, the other half being a selection off the reading */
  panned: boolean;
  /** the reading the chain was last laid for, so a going lays the path to it and every other draw leaves the map alone */
  waysLaidFor: string | null;
  /** which column each row was drawn in, filled as the canvas is drawn, so an act opens what is selected where it stands */
  colOf: Map<string, number>;
  /** what the reading line rests on at the ends of the lane, measured each time the lane is laid: heights in the scroll box */
  ends: { top: number; bottom: number };
  /** the room the gutters need beneath the lane's end, measured as they are laid and kept by the lane's ends */
  hang: number;
  /** the elements it is drawn in, with the page's own beside them */
  ui: UI;
};

/** A world before its body is read: nothing folded, nothing selected, the map at rest, and its elements given once the page stands. */
const newWorld = (name: WorldName): World => ({
  name, body: null, index: null, focus: "", pointed: null, folds: new Map(), scope: "", trail: [], undos: [], redos: [], picked: null, onHead: false, opened: [],
  view: { x: 24, y: 24, k: 1 }, fitted: null, fittedWidth: 0, followed: null, panned: false, waysLaidFor: null, colOf: new Map(), ends: { top: 0, bottom: 0 }, hang: 0,
  ui: undefined as unknown as UI,
});

/** The body's world, and the history's, whose body is read only once something of it is asked for. */
const bodyWorld = newWorld("body");
const gitWorld = newWorld("history");

/** The world something is drawn or done in now: the body's, unless the history's is set in its place for a while. */
let state: World = bodyWorld;

// A phone takes away the pointer, the keyboard and the room for two panes, and each of those moves a rule rather than
// only a size. One fact carries the first two: touch, what the browser says of the reader's own pointer. With it a key
// names nothing, so a badge carries its word alone; nothing answers for what a pointer rests on, so a figure answers a
// finger instead; and every press wants room a finger can find. The third, the room, is the width, and the areas
// already read it as they give way.

/** Whether the reader has a finger rather than a pointer, which is also to say no keyboard: read from the browser, and again at the first touch, since a machine may be both. */
let touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** Characters to a line of the lane at the default measure, which is the unit the figures size prose in. */
const LINE_CHARS = 72;

/** How many of the lane's lines an image stands as at a measure and a line height: its own width, never past the measure, and its own shape; an image of unknown size is taken as wide as the measure and nine sixteenths as tall. */
const imageLines = (t: Tok, measure: number, leading: number): number => {
  const w = t.width ?? 16;
  const h = t.height ?? 9;
  return ((t.width ? Math.min(w, measure) : measure) * (h / w)) / leading;
};

/** What a brief's own prose weighs: its text, and with the weight set to experience its images too, as the text that would fill their room at the default measure. */
const weightOf = (b: Brief): number =>
  textOf(b.body).length +
  (settings.weight === "experience" ? b.body.reduce((n, t) => n + (t.type === "image" ? imageLines(t, DEFAULTS.measure, 17 * DEFAULTS.leading) * LINE_CHARS : 0), 0) : 0);

/** Everything derived from the body and the weight, computed again when either changes. */
function indexBody(body: Body): Index {
  const by = new Map(body.briefs.map((b) => [b.address, b]));
  const own = new Map(body.briefs.map((b) => [b.address, weightOf(b)]));
  const children = Map.groupBy(
    body.briefs.filter((b) => b.address !== ""),
    (b) => parentOf(b.address),
  );
  const branch = new Map<string, number>();
  const branchOf = (a: string): number => {
    if (!branch.has(a)) branch.set(a, own.get(a)! + (children.get(a) ?? []).reduce((s, k) => s + branchOf(k.address), 0));
    return branch.get(a)!;
  };
  body.briefs.forEach((b) => branchOf(b.address));
  const pointers = body.briefs.flatMap((b) => [
    ...linksIn(b.body).flatMap((l) => (l.to !== undefined && l.to !== b.address ? [{ to: l.to, from: b.address }] : [])),
  ]);
  const backlinks = new Map(Array.from(Map.groupBy(pointers, (p) => p.to), ([to, ps]) => [to, new Set(ps.map((p) => p.from))]));
  const depth = Math.max(0, ...body.briefs.map((b) => depthOf(b.address)));
  return { by, children, own, branch, backlinks, depth };
}

const level = (a: string): Brief[] => state.index?.children.get(a) ?? [];
const brief = (a: string): Brief | undefined => state.index?.by.get(a);
const foldOf = (a: string): Fold | null => state.folds.get(a) ?? null;
const inLane = (a: string): boolean => state.folds.has(a);

/** The briefs the lane lays, in reading order: a brief, then its level, then the next. A card is drawn in its holder's prose rather than laid, so it is never one of them. */
const laneOrder = (parent = ""): Brief[] =>
  level(parent).flatMap((b) => (inLane(b.address) && !isCard(b) ? [b, ...(foldOf(b.address) === "whole" ? laneOrder(b.address) : [])] : []));

/** The nearest address that resolves, for a link or a hash that no longer does. */
const nearest = (a: string): string => prefixesOf(a).findLast((p) => brief(p)) ?? "";

/** The nearest ancestor of an address that stands in the lane. */
const nearestInLane = (a: string): string => prefixesOf(a).findLast((p) => inLane(p)) ?? "";

/** How many briefs stand beneath an address, at any depth. */
const beneathCount = (a: string): number => level(a).reduce((s, k) => s + 1 + beneathCount(k.address), 0);

/** How many briefs a brief unfolds onto: its own, however deep, and a card as the one thing it is, since what a card holds waits past a boundary. */
const beneathIn = (a: string): number => level(a).reduce((n, k) => n + 1 + (isCard(k) ? 0 : beneathIn(k.address)), 0);
/** A brief's level as the lane lays it: its own briefs, never the cards its prose places, which are reached by opening. */
const levelIn = (b: Brief): Brief[] => level(b.address).filter((k) => !isCard(k));

/** Whether a brief unfolds at all: blocks past its face, the cards among them, or a level of its own. */
const unfolds = (b: Brief): boolean => blocksOf(b).length > 1 || levelIn(b).length > 0;

const trim = (s: string, n: number): string => (n <= 0 ? "" : s.length <= n ? s : n < 4 ? "" : s.slice(0, n - 1).trimEnd() + "…");
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Where each of a row of widths starts, laid end to end with a gap between. */
const offsets = (widths: number[], gap: number): number[] => widths.map((_, i) => widths.slice(0, i).reduce((x, w) => x + w + gap, 0));

/** A brief's slice of the colour wheel, in degrees from where it begins to where it ends. */
type Slice = { from: number; to: number };

/**
 * Every brief's slice of the colour wheel, so colour says where in the body a thing sits and nothing else. The root is
 * the whole wheel, and each brief shares its slice equally among the briefs directly beneath it, by the branching and
 * never by the size, so siblings meet edge to edge. Among files, a file's slice is shared among the files placed in it,
 * and a section takes its file's; a wheel whose top places no files, as git's history, is shared among every brief whatever
 * the setting, since among files it would be one hue throughout. The wheel begins with the first part's middle at 30,
 * the hue it has always taken. Laid from the scope, as a trial, the scope's brief is the whole wheel and nothing outside
 * it has a slice.
 */
function wheelOf(index: Index, sharingFiles: boolean, top: string): Map<string, Slice> {
  const slices = new Map<string, Slice>();
  const under = (a: string): Brief[] => index.children.get(a) ?? [];
  const placedIn = (a: string): Brief[] => {
    const own = index.by.get(a)?.file;
    const placed: Brief[] = [];
    const walk = (x: string): void => under(x).forEach((k) => (k.file !== own ? placed.push(k) : walk(k.address)));
    walk(a);
    return placed;
  };
  const files = sharingFiles && placedIn(top).length > 0;
  const sharers = (a: string): Brief[] => (files ? placedIn(a) : under(a));
  const fill = (a: string, s: Slice): void =>
    under(a).forEach((k) => {
      if (slices.has(k.address)) return;
      slices.set(k.address, s);
      fill(k.address, s);
    });
  const lay = (a: string, s: Slice): void => {
    slices.set(a, s);
    const ks = sharers(a);
    const w = (s.to - s.from) / Math.max(1, ks.length);
    ks.forEach((k, i) => lay(k.address, { from: s.from + i * w, to: s.from + (i + 1) * w }));
    if (files) fill(a, s);
  };
  const n = Math.max(1, sharers(top).length);
  lay(top, { from: 30 - 180 / n, to: 390 - 180 / n });
  return slices;
}

/** Each index's wheel, laid once for each way of sharing it and each brief it is laid from. */
const wheels = new WeakMap<Index, { files: boolean; top: string; slices: Map<string, Slice> }>();
/** Where a world's wheel is laid from: the root, or, as a trial the reader turns on, the world's scope. */
const wheelTop = (w: World): string => (settings.colourFrom === "scope" && w.index?.by.has(w.scope) ? w.scope : "");
/** A brief's slice in a world's wheel, or the nearest above it that has one; nothing outside where the wheel is laid from has one. */
const sliceIn = (w: World, address: string): Slice | undefined => {
  const index = w.index;
  if (!index) return undefined;
  const files = settings.colour === "file";
  const top = wheelTop(w);
  let laid = wheels.get(index);
  if (!laid || laid.files !== files || laid.top !== top) wheels.set(index, (laid = { files, top, slices: wheelOf(index, files, top) }));
  for (let a = address; ; a = parentOf(a)) {
    const s = laid.slices.get(a);
    if (s || a === "") return s;
  }
};
/**
 * A brief's colour as the style a drawing sets on it: the middle of its slice, which is its hue wherever it is drawn as
 * ink. The top the wheel is laid from, the root or the scope, is the whole wheel and has no middle, so its ink takes no
 * hue: it is grey, its lightness kept, as everything outside where the wheel is laid from is, the hue taken away by
 * --hk. That is said on every brief, since a brief inherits it from whatever it is drawn inside.
 */
const hueVarsIn = (w: World, address: string): string => {
  const top = wheelTop(w);
  const s = address === top ? undefined : sliceIn(w, address);
  const h = s ? Math.round((((((s.from + s.to) / 2) % 360) + 360) % 360) * 10) / 10 : 0;
  return `--h:${h};--hk:${s ? 1 : 0}`;
};
const hueVars = (address: string): string => hueVarsIn(state, address);
const hued = (address: string): string => `style="${hueVars(address)}"`;
/** A brief's slice whole, as a rim drawn around a card runs it from its left edge to its right; set only where one is drawn. */
const runVars = (address: string): string => {
  const s = sliceIn(state, address);
  return s ? `;--h0:${Math.round(s.from * 10) / 10};--h1:${Math.round(s.to * 10) / 10}` : "";
};
const huedRun = (address: string): string => `style="${hueVars(address)}${runVars(address)}"`;

// ### 3.1.1 The actions
//
// Every act a key fires is one entry in one table: the keys that fire it, what
// it is called, the sentence that helps, the other ways to the same thing, and
// the doing. The keys are wired from it, the badges are drawn from it, and the
// tooltip reads its help from there, so an action is named in one place. Adding
// one is adding an entry, as a widget is.
//
// An action acts on an address: the badge drawn beside a brief passes that
// brief, and a key passes nothing, so the action reads the focus, which is the
// brief the reading line stands on and the one every key acts on.

/** A chord: the key, whether shift is held with it, and whether it acts on being held rather than on the press. */
type Chord = { key: string; shift?: boolean; hold?: boolean };

type Action = {
  /** what it is called on a badge, for the brief it is drawn beside; a word, lower case */
  label: (a?: string) => string;
  /** its glyph, where it stands in a row of round buttons and a word would not fit; only the acts that stand there have one */
  mark?: (a?: string) => string;
  /** the chords that fire it */
  keys: Chord[];
  /** what it does, in a sentence, for the tooltip; it takes the address so it can say which way the act goes */
  help: (a?: string) => string;
  /** the other ways to the same thing, named on the tooltip */
  also?: string;
  /** what the same key with shift does, named where the plain badge stands */
  shifted?: string;
  /** whether it can be taken at all; a badge that cannot is not drawn */
  can: (a?: string) => boolean;
  run: (a?: string) => void;
  /** what it is and does instead where it falls on the map, in the parts that differ there */
  map?: Partial<Pick<Action, "label" | "mark" | "help" | "can" | "run">>;
};

/** The address an action acts on: the one a badge passes, or the focus, which is what a key acts on. */
/** The brief an act falls on when none is named: the one under the pointer while one is pointed at, else the focus, since [pointing overrides the focus](lane.md#43-pointing-overrides-the-focus) for the acts as for the highlight. */
const acts = (a?: string): string =>
  a ?? (state.pointed !== null && brief(state.pointed) ? state.pointed : handOnMap() && state.picked !== null && brief(state.picked) ? state.picked : state.focus);

/** Whether an act falls on the map: a badge in the canvas's own field always does, and a key does while the map stands. */
const onMap = (a?: string): boolean => (a !== undefined ? canvasOn() : handOnMap());

/** Whether a brief stands whole, by its fold in the lane. */
const isWhole = (a: string): boolean => foldOf(a) === "whole";

/** The letter that presses each program's icon: its initial where free, and git's prose and canvas the body's with shift. */
const PROGRAM_KEYS: Record<string, Chord> = {
  prose: { key: "p" },
  canvas: { key: "c" },
  plate: { key: "w" },
  gitProse: { key: "p", shift: true },
  gitCanvas: { key: "c", shift: true },
  gitStatus: { key: "g" },
  shape: { key: "s" },
  tree: { key: "t" },
  settings: { key: "m" },
  keys: { key: "k" },
};

const ACTS: Record<string, Action> = {
  unfold: {
    label: (a) => (isWhole(acts(a)) ? "fold" : "unfold"),
    mark: (a) => (isWhole(acts(a)) ? ICON.fold : ICON.unfold),
    keys: [{ key: " " }],
    help: (a) =>
      isWhole(acts(a))
        ? "Folds the brief back to its face; the same key unfolds it again."
        : "Unfolds the brief: the paragraphs its face hides, and the level beneath it.",
    also: "The line itself, the chevron in the tree, and the room right of a brief's blocks in the shape.",
    shifted: "Shift folds the brief above instead, which takes you up to it.",
    // the root never folds, since it is the whole of what is read
    can: (a) => acts(a) !== "" && !!brief(acts(a)) && unfolds(brief(acts(a))!),
    run: (a) => cycle(acts(a)),
  },
  foldUp: {
    label: () => "fold above",
    mark: () => ICON.fold,
    keys: [{ key: "Backspace" }, { key: " ", shift: true }],
    help: () => "Folds the brief above the one you are on, its parent, which takes you up to it.",
    also: "Shift with the space bar does the same. The left arrow steps up without folding, and shift with return closes a reading the prose stands in.",
    can: (a) => acts(a) !== state.scope && !!brief(parentOf(acts(a))),
    run: (a) => cycle(parentOf(acts(a))),
    map: {
      label: () => (foldsUp() ? "fold above" : "close"),
      mark: () => (foldsUp() ? ICON.fold : ICON.closeRight),
      help: () =>
        foldsUp()
          ? "Folds the brief above the one you are on, its parent, which takes you up to it."
          : "Closes the reading you are in, so the map ends at the card again and you stand on it.",
      can: () => foldsUp() !== null || shuts() !== "",
      run: () => {
        // within a file the brief above folds; at the top of a reading there is none, and the reading itself closes. One
        // act, and the boundary is what decides which of the two the reader gets
        const up = foldsUp();
        if (up) {
          // it folds and never unfolds, since the reader asked for less
          if (foldOf(up.a) !== "face") cycle(up.a);
          return pickNode(up.a, null, up.head);
        }
        const r = shuts();
        if (r) closeReading(r);
      },
    },
  },
  unfoldAll: {
    label: () => "unfold the scope",
    keys: [{ key: " ", hold: true }],
    help: () => "Unfolds every brief in the scope, held a moment.",
    also: "The depth strip, scrubbed to its end.",
    can: () => scopeDepth() > 0,
    run: () => unfoldAll(),
  },
  foldAll: {
    label: () => "fold the scope",
    keys: [{ key: " ", shift: true, hold: true }],
    help: () => "Folds every brief in the scope to its face, held a moment.",
    also: "The depth strip, scrubbed back to its start.",
    can: () => scopeDepth() > 0,
    run: () => foldAll(),
  },
  openNode: {
    label: () => "open",
    mark: () => ICON.openRight,
    keys: [],
    help: () => "Opens the reading this card leads to as a column of its own, and stands you at its head without taking the prose there.",
    also: "The right arrow, and a press on the card.",
    can: (a) => {
      const x = acts(a);
      const b = brief(x);
      return onMap(a) && !!b && isCard(b) && level(x).length > 0 && state.colOf.has(x) && !state.opened.includes(x);
    },
    run: (a) => {
      const x = acts(a);
      pickNode(x, state.colOf.get(x) ?? 0, true);
    },
  },
  read: {
    label: () => "read",
    mark: () => ICON.lane,
    keys: [{ key: "Enter" }],
    help: () => "Takes the reading to what is selected on the canvas: the lane opens that reading and the address becomes it.",
    also: "A press again on what is already selected.",
    // somewhere to go is somewhere the going would take the reader: standing on a card whose reading the prose is not
    // showing is a going, though its address is the very one the reading line carries
    can: (a) => onMap(a) && !!brief(acts(a)) && (scopeFor(acts(a)) !== state.scope || acts(a) !== state.focus),
    run: (a) => readOn(acts(a)),
  },
  nodes: {
    label: () => (nodesAs() === "text" ? "boxes" : "text"),
    mark: () => (nodesAs() === "text" ? ICON.boxes : ICON.text),
    keys: [],
    help: () => (nodesAs() === "text" ? "Draws each node as a box again, its name with the figure of what it hides beneath." : "Draws each node as its name alone on one line, the lines of a file tree joining them, to make the most of the room."),
    also: "Each canvas keeps its own, and both start in boxes.",
    can: () => canvasOn(),
    run: () => {
      const which = inPast() ? "history" : "body";
      settings.nodes = { ...settings.nodes, [which]: nodesAs() === "text" ? "boxes" : "text" };
      saveSettings();
      // the map is laid anew, so it is fitted anew, and the reader's place brought back into it
      state.fitted = null;
      state.followed = null;
      drawCanvas();
    },
  },
  trunk: {
    label: () => (rootRuns() === "across" ? "root down" : "root across"),
    mark: () => (rootRuns() === "across" ? ICON.unfold : ICON.openRight),
    keys: [],
    help: () => (rootRuns() === "across" ? "Lays the root's level down the column, as a file's levels go." : "Lays the root's level across, as a trunk, each of its rows with its own level hanging down beneath it."),
    also: "Each canvas keeps its own: the body's runs down and the history's across unless turned.",
    can: () => canvasOn(),
    run: () => {
      const which = inPast() ? "history" : "body";
      settings.trunk = { ...settings.trunk, [which]: rootRuns() === "across" ? "down" : "across" };
      saveSettings();
      // the map is laid anew, so it is fitted anew, and the reader's place brought back into it
      state.fitted = null;
      state.followed = null;
      drawCanvas();
    },
  },
  face: {
    label: () => (settings.face === "shown" ? "hide the face" : "the face"),
    mark: () => ICON.ahead,
    keys: [],
    help: () => "Shows or hides the face of what is selected, which says what it holds without going there.",
    can: () => canvasOn(),
    run: () => {
      settings.face = settings.face === "shown" ? "hidden" : "shown";
      saveSettings();
      drawCanvas();
    },
  },
  scope: {
    label: () => "scope",
    mark: () => ICON.open,
    keys: [{ key: "Enter" }],
    help: () => "Scopes the lane to the brief: its heading becomes the opening and everything above it leaves.",
    shifted: "Shift goes back out of this reading instead.",
    // a key falls to the first act that will have it, so without this the map's return, once it had nothing left to
    // go to, was answered by the lane scoping instead
    can: (a) => (a === undefined && handOnMap() ? false : level(acts(a)).length > 0),
    run: (a) => scopeTo(acts(a)),
  },
  out: {
    label: () => "out",
    keys: [{ key: "Enter", shift: true }],
    help: () => "Goes out of this reading to the brief that placed it, so what stood around it comes back.",
    also: "The names in the way down, the grey ticks in the shape, and pulling past the top of the lane.",
    can: () => state.scope !== "",
    run: () => popUp(),
    map: {
      help: () =>
        closable() !== ""
          ? "Closes the reading you are in and takes the prose out to the brief that placed it, which is what going in with return undoes."
          : "Goes out of the scope the map is drawn from, so the map is drawn again from the brief above it.",
      // a map drawn from the scope has nothing above its head to close into, so there out goes out of the scope itself
      can: () => closable() !== "" || atScopeHead(),
      run: () => {
        const r = closable();
        if (!r) return void (atScopeHead() && popUp());
        // the prose is taken out first: the map holds the reading the lane holds, so a close made before the going
        // would be laid again by the very next draw
        const holder = parentOf(r);
        if (brief(holder)) readOn(holder);
        closeReading(r);
      },
    },
  },
  deeper: {
    label: () => "a level more",
    keys: [{ key: "ArrowRight", shift: true }],
    help: () => "Unfolds every brief of the scope one level further, and folds what lies beyond it. Holding the space bar unfolds the scope whole.",
    also: "Pressing or scrubbing the depth strip.",
    can: () => unfoldedDepth() < foldDepth(),
    run: () => unfoldTo(Math.min(foldDepth(), unfoldedDepth() + 1)),
  },
  shallower: {
    label: () => "a level less",
    keys: [{ key: "ArrowLeft", shift: true }],
    help: () => "Folds the scope back a level, so one level less stands unfolded. Holding shift and the space bar folds it whole.",
    also: "Pressing or scrubbing the depth strip.",
    can: () => unfoldedDepth() > 1,
    run: () => unfoldTo(Math.max(0, unfoldedDepth() - 1)),
  },
  next: {
    label: () => "next",
    keys: [{ key: "ArrowDown" }],
    help: () => "Moves the reading on to the next brief in the lane, folding nothing.",
    can: () => true,
    run: () => step(1),
    map: { help: () => "Moves to the next node down this column of the map, which within a file is its reading order.", run: () => stepPick(1) },
  },
  previous: {
    label: () => "previous",
    keys: [{ key: "ArrowUp" }],
    help: () => "Moves the reading back to the brief before this one in the lane, folding nothing.",
    can: () => true,
    run: () => step(-1),
    map: { help: () => "Moves back to the node before this one up this column of the map.", run: () => stepPick(-1) },
  },
  nextLevel: {
    label: () => "next of this level",
    keys: [{ key: "ArrowDown", shift: true }],
    help: () => "Moves the reading to the next brief at this level, passing over whatever stands beneath it.",
    can: () => true,
    run: () => stepSibling(1),
    map: { help: () => "Moves to the next node at this level of the map, passing over whatever hangs beneath it.", run: () => stepLevel(1) },
  },
  previousLevel: {
    label: () => "previous of this level",
    keys: [{ key: "ArrowUp", shift: true }],
    help: () => "Moves the reading back to the brief before this one at this level, passing over whatever stands beneath it.",
    can: () => true,
    run: () => stepSibling(-1),
    map: { help: () => "Moves back to the node before this one at this level of the map, passing over whatever hangs beneath it.", run: () => stepLevel(-1) },
  },
  above: {
    label: () => "out",
    keys: [{ key: "ArrowLeft" }],
    help: () => "Moves the reading up to the brief this one stands beneath, folding nothing.",
    can: () => state.focus !== state.scope,
    run: () => up(),
    map: {
      help: () => "Steps back out without closing anything: from the head of a reading onto the card that opened it, and from a row onto the one it hangs beneath.",
      can: () => state.picked !== null && outOf(state.picked, state.onHead) !== null,
      run: () => {
        const out = state.picked === null ? null : outOf(state.picked, state.onHead);
        if (out) pickNode(out.a, null, out.head);
      },
    },
  },
  beneath: {
    label: () => "in",
    keys: [{ key: "ArrowRight" }],
    help: () => "Moves the reading into the first brief beneath this one, when it stands in the lane.",
    can: () => level(state.focus).length > 0,
    run: () => down(),
    map: {
      help: () => "Goes in: stands you at the head of the reading this card leads to, opening it first where it is not open yet.",
      can: () => stepsIn() !== null,
      run: () => {
        const step = stepsIn();
        if (step) pickNode(step.a, step.col, true);
      },
    },
  },
  wayHere: {
    label: () => "the way here",
    mark: () => ICON.unfold,
    keys: [{ key: "." }],
    help: () => "Takes the reader back to where they are: the selection returns to the reading line, the way to it is opened where the map had closed it, and anything folded over it is unfolded.",
    shifted: "Shift folds and closes everything else with it, so only the way here stands.",
    can: () => state.picked !== state.focus || state.onHead !== headFor(state.focus) || hiddenHere().folded.length > 0 || hiddenHere().shut.length > 0,
    run: () => {
      const { folded, shut } = hiddenHere();
      // asking for the way here is asking the map to take up the reading again, view and all
      attach();
      shut.forEach((p) => state.opened.push(p));
      if (folded.length) refold(() => folded.forEach((p) => setFold(p, "whole")));
      if (canvasOn()) pickNode(state.focus, null, headFor(state.focus));
      else if (!folded.length) drawAll();
    },
  },
  onlyHere: {
    label: () => "only the way here",
    mark: () => ICON.fold,
    keys: [{ key: ".", shift: true }],
    help: () => "Leaves only where the reader is: everything off the way to it folded, and every other reading closed on the map.",
    // a map drawn from the scope closes only what it draws, and what stands open outside it is kept for the whole map
    can: () => state.opened.some((p) => within(p, mapRoot()) && !wayHere().includes(p)) || laneOrder(state.scope).some((b) => !onWayHere(b.address) && foldOf(b.address) === "whole"),
    run: () => {
      attach();
      state.opened = [...new Set([...state.opened.filter((p) => !within(p, mapRoot())), ...wayHere()])];
      refold(() =>
        state.body!.briefs.forEach(
          (b) => b.address !== state.scope && within(b.address, state.scope) && unfolds(b) && setFold(b.address, onWayHere(b.address) ? "whole" : "face"),
        ),
      );
      if (canvasOn()) pickNode(state.focus, null, headFor(state.focus));
    },
  },
  // a digit lays the layout kept in its slot, from anywhere and whichever world holds the keys
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i): [string, Action] => [
      `layout${i + 1}`,
      {
        label: () => `layout ${i + 1}`,
        keys: [{ key: String(i + 1) }],
        help: () => (i === settings.slot ? `Layout ${i + 1}, the one in use.` : `Lays the page as layout ${i + 1} holds it: its programs, where each stands and how wide, and the settings in their heads.`),
        also: "Its card, among the layouts the dock raises.",
        can: () => !narrow() && byHand() && (i === settings.slot || !!settings.layouts[i]),
        run: () => (layIn(i), raiseOverview(false)),
      },
    ]),
  ),
  // a letter presses a program's icon in the dock, from anywhere and whichever world holds the keys
  ...Object.fromEntries(
    Object.entries(PROGRAM_KEYS).map(([k, c]): [string, Action] => [
      `program-${k}`,
      {
        label: () => PROGRAMS[k].name.split(":")[0],
        mark: () => ICON[PROGRAMS[k].icon],
        keys: [c],
        help: () => (shownNow(k) ? `Takes ${PROGRAMS[k].name.split(":")[0]} away; pressed again, it comes back where it stood.` : `Adds ${PROGRAMS[k].name.split(":")[0]}, back where it stood.`),
        also: "Its icon in the dock.",
        can: () => (narrow() ? FIXED_PRESSED.has(k) && !touch : pressable(k)),
        run: () => (narrow() ? chooseNarrow(k) : pressProgram(k)),
      },
    ]),
  ),
  undo: {
    label: () => "undo",
    keys: [{ key: "Escape" }],
    help: () => "Lays the lane back as it stood before the last change you made: a fold, a going, a change of scope.",
    also: "A cell of the trail, which goes back to before that move.",
    shifted: "Shift makes the change again.",
    can: () => state.undos.length > 0,
    run: () => undo(),
  },
  redo: {
    label: () => "redo",
    keys: [{ key: "Escape", shift: true }],
    help: () => "Makes the change escape undid again.",
    can: () => state.redos.length > 0,
    run: () => redo(),
  },
};

/**
 * Every act as it is taken: where an act does something else on the map, each part that differs is asked of the map's
 * form wherever the act falls on the map, and of its own everywhere else.
 */
const ACTIONS: Record<string, Action> = Object.fromEntries(
  Object.entries(ACTS).map(([id, act]) => {
    if (!act.map) return [id, act];
    const as = (a?: string): Action => (onMap(a) ? { ...act, ...act.map } : act);
    const mark = act.mark ?? act.map.mark;
    return [id, { ...act, label: (a) => as(a).label(a), mark: mark && ((a) => as(a).mark!(a)), help: (a) => as(a).help(a), can: (a) => as(a).can(a), run: (a) => as(a).run(a) }];
  }),
);

const same = (x: Chord, y: Chord): boolean => x.key === y.key && !!x.shift === !!y.shift && !!x.hold === !!y.hold;

/**
 * The key that was pressed, where what it said is not it. Shift on a printable key changes the character reported: the
 * full stop says `>` on one layout and `:` on another, so a chord named by the character was never met with shift held.
 * A chord is named by the key, so the key is read from the board's own position, which every layout agrees on. It is
 * asked only where the character named no act, so a layout that puts a key somewhere else keeps its own character.
 */
const POSITION: Record<string, string> = { Period: ".", Comma: ",", Slash: "/", Semicolon: ";", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backquote: "`" };
const pressed = (e: KeyboardEvent): string =>
  e.key.length !== 1 ? e.key : e.code.startsWith("Key") ? e.code.slice(3).toLowerCase() : e.code.startsWith("Digit") ? e.code.slice(5) : (POSITION[e.code] ?? e.key);

/** The action a chord fires, if any. */
const actionFor = (c: Chord): Action | undefined => Object.values(ACTIONS).find((x) => x.keys.some((k) => same(k, c)));

// ### 3.1.2 The badge: a key and what it does
//
// An action stands on the page as a badge: the key drawn as a cap, and what it
// does beside it, in a word or, where the room is tight, as a glyph. It stands
// where the action's object stands, so a reader meets the few acts that are at
// hand rather than a bar of every act there is, and the tooltip tells the rest.
//
// The keys are drawn rather than set in type, since a shift, a return and an
// arrow taken from three faces sit at three heights and no two are the same
// weight. Each is one path in a box of sixteen, so a row of caps reads level.

const KEY: Record<string, { glyph: string; name: string }> = {
  " ": { glyph: `<path d="M3.6 6.4v3.1h8.8V6.4"/>`, name: "space" },
  Shift: { glyph: `<path d="M8 3.5 3.6 7.9h2.2v4.5h4.4V7.9h2.2z"/>`, name: "shift" },
  Enter: { glyph: `<path d="M12.3 4.4v4.2H4.9M7.2 6.4 4.9 8.6l2.3 2.3"/>`, name: "return" },
  Escape: { glyph: `<path d="M11.4 11.4 5.7 5.7M5.7 9.8V5.7h4.1"/>`, name: "escape" },
  ArrowUp: { glyph: `<path d="M8 12.2V4.3M5 7.3 8 4.3l3 3"/>`, name: "up" },
  ArrowDown: { glyph: `<path d="M8 3.8v7.9M5 8.7l3 3 3-3"/>`, name: "down" },
  ArrowLeft: { glyph: `<path d="M12.2 8H4.3M7.3 11 4.3 8l3-3"/>`, name: "left" },
  ArrowRight: { glyph: `<path d="M3.8 8h7.9M8.7 11l3-3-3-3"/>`, name: "right" },
  Backspace: { glyph: `<path d="M13.2 4.7H6.7L3.4 8l3.3 3.3h6.5z"/><path d="m8.9 6.7 2.7 2.6M11.6 6.7 8.9 9.3"/>`, name: "backspace" },
  // a digit is the one key whose glyph is its character, so it is set in type, filled as the full stop is
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [String(i + 1), { glyph: `<text x="8" y="11.6" text-anchor="middle" font-size="10.5" font-family="var(--sans)" fill="currentColor" stroke="none">${i + 1}</text>`, name: String(i + 1) }]),
  ),
  // a letter is set in type as a digit is, in capitals as a key's cap is printed
  ...Object.fromEntries(
    [..."abcdefghijklmnopqrstuvwxyz"].map((l) => [l, { glyph: `<text x="8" y="11.6" text-anchor="middle" font-size="10.5" font-weight="600" font-family="var(--sans)" fill="currentColor" stroke="none">${l.toUpperCase()}</text>`, name: l.toUpperCase() }]),
  ),
  // the full stop is a dot, and a dot drawn at its own weight would read as an empty cap, so it is filled
  ".": { glyph: `<circle cx="8" cy="9.8" r="1.9" fill="currentColor" stroke="none"/>`, name: "the full stop" },
};

const cap = (glyph: string, kind = ""): string => `<span class="cap${kind ? " " + kind : ""}"><svg viewBox="0 0 16 16">${glyph}</svg></span>`;

/** The pointer, drawn for a badge beside a brief the keys do not act on, so every line keeps a cap and one edge. */
const MOUSE = `<path d="M5 6.4a3 3 0 0 1 6 0v3.8a3 3 0 0 1-6 0z"/><path d="M8 4.4v2.2"/><path d="M5 7.6h6"/>`;

/** A chord as caps: shift first, then the key, so a row of caps reads as it is pressed. */
const capsOf = (c: Chord, aimed = false): string => (c.shift ? cap(KEY.Shift.glyph, aimed ? "key" : "") : "") + cap(KEY[c.key]?.glyph ?? "", aimed ? "key" : "");

/** A chord in words, for the tooltip: "shift and space, held". */
const chordName = (c: Chord): string => (c.shift ? `shift and ${KEY[c.key]?.name}` : (KEY[c.key]?.name ?? c.key)) + (c.hold ? ", held" : "");

/**
 * One badge: the chord as caps and the action beside it, worded, or as a glyph where the room is tight. It carries the
 * address it acts on, so a press acts on the brief it stands beside rather than on the brief in focus.
 */
function badgeHtml(id: string, a?: string, tight = false, marked = false): string {
  const act = ACTIONS[id];
  if (!act) return "";
  // where a badge stands in a field of acts rather than beside its object, it leads with its glyph, so the row reads
  // as acts rather than as words
  const sign = act.mark ? `<span class="sign"><svg class="icon" viewBox="0 0 16 16">${act.mark(a)}</svg></span>` : "";
  const glyph = marked ? sign : "";
  // a badge keeps its room when it cannot be taken so that no row shifts under the pointer; with no pointer there is
  // nothing to shift under, and the room is wanted for the words, so a phone draws only what can be taken
  if (touch && !act.can(a)) return "";
  // the badge's third grain, beside the worded and the tight: a phone has no key, so the badge carries the word alone
  // and the cap's room goes with the cap. A tight badge falls back to the word, since its keys were all it had to show
  // and an act with no key of its own has no cap to draw, so it carries its word alone, as it does under a finger
  if (touch || !act.keys.length)
    return `<span class="badge worded${act.can(a) ? "" : " off"}" data-act="${esc(id)}"${a !== undefined ? ` data-a="${esc(a)}"` : ""}>${touch ? glyph : sign}<span class="label">${esc(act.label(a))}</span></span>`;
  // tight, the badge is its keys alone, since it stands on the very thing it acts on and its place says what it does
  const said = tight ? "" : `<span class="label">${esc(act.label(a))}</span>`;
  // the caps cannot show that a key is leaned on rather than tapped, so a held chord says the word
  const held = act.keys[0].hold ? `<span class="held">held</span>` : "";
  // a badge beside a brief carries both caps: the key, inked on the brief a key acts on, and the pointer on every other
  // brief, where a press is the only way to it. The two take the same room, so no line shifts as the reading moves
  // a badge in a field of acts is not aimed at one brief on a line of its own, so it draws the key alone: the pointer
  // cap is for a badge standing beside a brief, where it says how that brief is reached
  const aimed = a !== undefined && !marked;
  const chord = `<span class="chord">${capsOf(act.keys[0], aimed)}${aimed ? cap(MOUSE, "pointer") : ""}</span>`;
  // a badge that cannot be taken keeps its room and goes quiet, so a row of badges never shifts under the pointer
  // the address travels with the badge whether or not the caps are aimed, since the act still falls on that brief
  return `<span class="badge${tight ? " tight" : ""}${aimed ? " aimed" : ""}${act.can(a) ? "" : " off"}" data-act="${esc(id)}"${a !== undefined ? ` data-a="${esc(a)}"` : ""}>${glyph}${chord}${said}${held}</span>`;
}

/** Two acts that share a modifier, drawn as one unit: the modifier once, then a key for each, each its own press. */
function badgePair(first: string, second: string): string {
  const [x, y] = [ACTIONS[first], ACTIONS[second]];
  // the pair is a modifier and two keys, so a phone has nothing of it to draw; the strip it stands on is the act's own picture
  if (touch) return "";
  if (!x || !y || !x.keys[0].shift || !y.keys[0].shift) return badgeHtml(first, undefined, true) + badgeHtml(second, undefined, true);
  const one = (id: string, act: Action) =>
    `<span class="badge tight bare${act.can() ? "" : " off"}" data-act="${esc(id)}">${cap(KEY[act.keys[0].key]?.glyph ?? "")}</span>`;
  return `<span class="pair">${cap(KEY.Shift.glyph, "lead")}${one(first, x)}${one(second, y)}</span>`;
}

// ## 3.2 Prose is drawn from tokens
//
// Each kind of token has one renderer, and the two tables are the whole of the
// markdown the page knows: the block kinds and the inline kinds.

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const inline = (toks: Tok[] = []): string => toks.map((t) => (INLINE[t.type] ?? INLINE.text)(t)).join("");
/**
 * A run of blocks drawn. Cards that follow one another with nothing written between them, placed or related, stand as
 * tiles in a grid rather than as a column of cards (lane 1.2); a card alone stands as a card.
 */
const blocks = (toks: Tok[] = []): string => {
  const out: string[] = [];
  let run: Tok[] = [];
  const flush = () => {
    out.push(run.length > 1 ? `<div class="tiles">${run.map((t) => tileHtml(t.to ?? "", t.type === "related")).join("")}</div>` : run.map((t) => BLOCK[t.type](t)).join(""));
    run = [];
  };
  toks.forEach((t) => {
    if (t.type === "card" || t.type === "related") return void run.push(t);
    if (t.type === "space" && run.length) return;
    flush();
    out.push((BLOCK[t.type] ?? BLOCK.other)(t));
  });
  flush();
  return out.join("");
};

const INLINE: Record<string, (t: Tok) => string> = {
  text: (t) => (t.tokens ? inline(t.tokens) : esc(t.text ?? "")),
  escape: (t) => esc(t.text ?? ""),
  em: (t) => `<em>${inline(t.tokens)}</em>`,
  strong: (t) => `<strong>${inline(t.tokens)}</strong>`,
  del: (t) => `<del>${inline(t.tokens)}</del>`,
  codespan: (t) => `<code>${esc(t.text ?? "")}</code>`,
  br: () => "<br>",
  image: (t) => `<span class="image">${esc(t.text ?? "")}</span>`,
  html: (t) => esc(t.text ?? ""),
  link: (t) =>
    t.to !== undefined
      ? `<a href="#/${esc(t.to)}" data-a="${esc(t.to)}" data-link="${esc(t.to)}" ${hued(t.to)}>${inline(t.tokens)}</a>`
      : t.out === "web" && isWeb(t.href ?? "")
        ? `<a href="${esc(t.href!)}" class="web" data-link="web" target="_blank" rel="noopener">${inline(t.tokens)}</a>`
        : t.out === "owed"
          ? `<a class="owed" data-link="owed">${inline(t.tokens)}</a>`
          : `<a class="outside" data-link="outside" data-href="${esc(t.href ?? "")}">${inline(t.tokens)}</a>`,
};

const BLOCK: Record<string, (t: Tok) => string> = {
  space: () => "",
  paragraph: (t) => `<p>${inline(t.tokens)}</p>`,
  // a paragraph that was nothing but a lone link is a placement, and the card stands in its room
  card: (t) => cardHtml(t.to ?? ""),
  // a quote that was nothing but a lone link relates a brief: its card, outside the reading, a door to its own tree
  related: (t) => cardHtml(t.to ?? "", true),
  text: (t) => inline(t.tokens ?? [t]),
  heading: (t) => `<p class="stray">${inline(t.tokens)}</p>`,
  list: (t) => {
    const tag = t.ordered ? "ol" : "ul";
    const start = t.ordered && t.start && t.start !== 1 ? ` start="${t.start}"` : "";
    return `<${tag}${start}>${(t.items ?? []).map((i) => `<li>${blocks(i.tokens)}</li>`).join("")}</${tag}>`;
  },
  code: (t) => `<pre><code>${esc(t.text ?? "")}</code></pre>`,
  // an image stands at its own size, which the trace read, so the lane is laid before it loads, with the text written
  // beneath it as its caption; one the trace could not reach leaves its alt text, and its caption still stands
  image: (t) => {
    const alt = esc(textOf(t.tokens) || t.text || "");
    const sized = t.width && t.height ? ` width="${t.width}" height="${t.height}" loading="lazy"` : "";
    const caption = t.caption?.length ? `<figcaption class="chrome">${inline(t.caption)}</figcaption>` : "";
    // a sketch is set into the page, cleaned by the trace, so it reads the page's palette, theme and type
    if (t.svg) return `<figure class="image sketch">${t.svg.replace(/^<svg\b/i, `<svg role="img" aria-label="${alt}"`)}${caption}</figure>`;
    return t.src
      ? `<figure class="image" data-alt="${alt}"><img src="${esc(t.src)}" alt="${alt}"${sized} decoding="async">${caption}</figure>`
      : `<figure class="image missing"><p class="stray">${alt || "an image"}</p>${caption}</figure>`;
  },
  blockquote: (t) => `<blockquote>${blocks(t.tokens)}</blockquote>`,
  hr: () => "<hr>",
  html: (t) => `<p>${esc(t.text ?? "")}</p>`,
  table: (t) => {
    const cell = (c: Tok, tag: string, i: number) => `<${tag}${t.align?.[i] ? ` style="text-align:${t.align[i]}"` : ""}>${inline(c.tokens)}</${tag}>`;
    const head = `<tr>${(t.header ?? []).map((c, i) => cell(c, "th", i)).join("")}</tr>`;
    const rows = (t.rows ?? []).map((r) => `<tr>${r.map((c, i) => cell(c, "td", i)).join("")}</tr>`).join("");
    return `<div class="table"><table><thead>${head}</thead><tbody>${rows}</tbody></table></div>`;
  },
  other: (t) => `<p>${esc(textOf([t]))}</p>`,
};

// ## 3.3 The lane
//
// The lane holds the body depth first, each brief at its fold. Arriving lays
// the folds afresh; folding changes one brief or one level; scrolling changes
// nothing but the focus.

/**
 * Lays the lane for an address: the reading whole. A file is one reading bounded by its cards, so every brief of it
 * stands unfolded from the start and folding is what a reader does afterwards, to a part they have read or do not
 * want. A card stays at its face, since what it holds waits past a boundary.
 */
function lay(): void {
  const g = state.folds;
  g.clear();
  const S = state.scope;
  g.set(S, "whole");
  const open = (a: string): void =>
    level(a).forEach((c) => {
      g.set(c.address, isCard(c) ? "face" : "whole");
      if (!isCard(c)) open(c.address);
    });
  open(S);
}

/** Whether an address stands in the holon of another: the root itself, or beneath it. */
const within = (a: string, root: string): boolean => root === "" || a === root || a.startsWith(root + "/");

/**
 * The reading an address stands in: the nearest mount at or above it, which is the root of its file, or the body's own
 * root where none. The lane never holds more than one of these, so every arrival scopes to it.
 */
const fileRootOf = (a: string): string => prefixesOf(a).findLast((p) => isCard(brief(p))) ?? "";

/** The scope an address is read in: the reader's, where it stands in the same reading, and that reading otherwise. */
const scopeFor = (a: string): string => (within(a, state.scope) && fileRootOf(state.scope) === fileRootOf(a) ? state.scope : fileRootOf(a));

/** Depth counted from the scope root, which is what the lane's registers and gaps follow. */
const depthIn = (a: string): number => depthOf(a) - depthOf(state.scope);

/** Whether a brief's level stands in this reading: a mount's does not, unless the reader has opened it and it is the scope. */
const opensInLane = (a: string): boolean => !isCard(brief(a)) || a === state.scope;

/** Every whole brief shows its level: children with no fold yet take a face, and a mount's level is not in this reading. */
function closeLay(): void {
  const g = state.folds;
  state.body!.briefs.forEach((b) => {
    if (g.get(b.address) === "whole" && opensInLane(b.address)) level(b.address).forEach((c) => g.has(c.address) || g.set(c.address, "face"));
  });
}

/** Sets one brief's fold; past its face its level leaves the lane, and whole lays its level at faces. */
function setFold(a: string, fold: Fold): void {
  const g = state.folds;
  g.set(a, fold);
  if (fold !== "whole") state.body!.briefs.forEach((b) => b.address.startsWith(a + "/") && g.delete(b.address));
  else closeLay();
}

const nextFold = (fold: Fold | null): Fold => (fold === "whole" ? "face" : "whole");

const CHEVRON = `<svg viewBox="0 0 10 10"><path d="M3.2 1.8 6.6 5 3.2 8.2"/></svg>`;

/** A tree row's fold mark, the one place a mark folds: a chevron that turns down when whole and points right at a face. */
const foldMark = (b: Brief): string =>
  `<button class="mark ${foldOf(b.address) ?? "none"}${b.door ? "" : " leaf"}" data-fold="${esc(b.address)}" data-tip="fold or unfold">${CHEVRON}</button>`;

/** The gap after a brief, by the depth of the level the next brief begins: tighter the deeper, so what lies beneath a brief sits together and its siblings stand apart. */
const gapAfter = (nextDepth: number): number => [56, 56, 40, 28, 20][Math.min(4, nextDepth)] ?? 16;

// The figure on the action line answers two questions, so it compresses in two ways. What the press itself gives, the
// paragraphs beyond the face, is drawn exactly: a mark per block, as long as that block is tall in the lane, so three
// short paragraphs read as three short marks. Where the run is too wide the marks scale together, keeping their lengths
// true against each other. What lies further, the level beneath, is drawn as a bar per brief, as long as that brief's
// branch is heavy, with a tick beneath the ones that hold more; where that is too much it merges into one bar, which
// still says how much waits even when it can no longer say what. So the answer to "only three paragraphs?" is never
// compressed away, and the deeper structure yields first.
const FIG = { h: 13, y: 3, bar: 5, tick: 1.8, gap: 3, split: 16, max: 176, floor: 28, shown: 12, level: 9 };

/**
 * The room the figure on the action line is drawn in. Wide, it is the room the figure asks for; where the lane is
 * narrow, it is what the line has left once the count of what lies beneath and the acts beside it have taken theirs,
 * since a figure that runs past the prose says nothing at all. The words are reckoned from what they are: two acts and
 * a count, worded, in the chrome's own size.
 */
const figRoom = (): number => clamp((ui?.lane?.clientWidth ?? FIG.max + 200) - (touch ? 190 : 150), FIG.floor, FIG.max);

/** A block's mark, as long as the block is tall in the lane: the shape's own reading, laid on its side. */
const markLength = (t: Tok): number => {
  const s = settings;
  const lines = t.type === "image" ? imageLines(t, s.measure, 17 * s.zoom * s.leading) : 0.55 + textOf([t]).length / LINE_CHARS;
  return clamp(lines * 5.5, 5, 58);
};

/** A brief's bar in the level run, as long as its branch is heavy; the root of the scale is the branch in lines of the lane. */
const branchLength = (a: string): number => clamp(Math.sqrt(Math.max(1, (state.index!.branch.get(a) ?? 0) / LINE_CHARS)) * 4.4, 4, 44);

/** The figure beside the action: what the press gives, then what lies further. */
function actFigure(b: Brief, rest: Tok[], kidsGiven?: Brief[]): string {
  // the room is what the line has left once its count and its acts have taken theirs, so the figure yields to the words
  // rather than running past the prose; the marks scale together into it and keep their lengths true against each other
  const MAX = figRoom();
  const kids = kidsGiven ?? levelIn(b);
  const blocks = rest.slice(0, FIG.shown).map((t) => ({ image: t.type === "image", w: markLength(t) }));
  const over = rest.length - blocks.length;
  const wide = (xs: { w: number }[]) => xs.reduce((n, x) => n + x.w + FIG.gap, 0);
  // the level merges into one bar when it holds too many to draw or the room has run out
  const room = Math.max(0, MAX - (blocks.length ? wide(blocks) + FIG.split : 0));
  const bars = kids.map((k) => ({ w: branchLength(k.address), deep: level(k.address).length > 0 }));
  const merged = kids.length > FIG.level || wide(bars) > room;
  // merged, the one bar is as long as the whole level is heavy, never as long as the room happens to be
  const home = b.address;
  const heavy = (state.index!.branch.get(home) ?? 0) - (state.index!.own.get(home) ?? 0);
  const whole = clamp(Math.sqrt(Math.max(1, heavy / LINE_CHARS)) * 4.4, 8, Math.max(8, Math.min(48, room)));
  const cells = !kids.length ? [] : merged ? [{ w: whole, deep: false, all: true }] : bars.map((x) => ({ ...x, all: false }));
  // what the paragraphs ask for, scaled to the room they have, so their lengths stay true against each other
  const asked = wide(blocks);
  const left = Math.max(FIG.floor, MAX - (cells.length ? Math.min(room, wide(cells)) + FIG.split : 0));
  const k = asked > left ? left / asked : 1;
  let x = 0;
  const marks = blocks
    .map((blk) => {
      const w = Math.max(4, blk.w * k);
      const r = blk.image
        ? `<rect class="image" x="${(x + 0.5).toFixed(1)}" y="${FIG.y + 0.5}" width="${(w - 1).toFixed(1)}" height="${FIG.bar - 1}" rx="1.5"/>`
        : `<rect class="para" x="${x.toFixed(1)}" y="${FIG.y}" width="${w.toFixed(1)}" height="${FIG.bar}" rx="1.5"/>`;
      x += w + FIG.gap;
      return r;
    })
    .join("");
  const overMark = over > 0 ? `<text class="more" x="${x.toFixed(1)}" y="${FIG.y + FIG.bar}">+${over}</text>` : "";
  if (over > 0) x += 16;
  if (blocks.length && cells.length) x += FIG.split - FIG.gap;
  const start = x;
  const run = cells
    .map((c) => {
      const bar = `<rect class="head" x="${x.toFixed(1)}" y="${FIG.y}" width="${c.w.toFixed(1)}" height="${FIG.bar}" rx="1.5"/>`;
      // a tick beneath a bar says that brief holds a level of its own; a merged bar carries one along its whole length
      const tick = c.deep || c.all ? `<rect class="hidden" x="${x.toFixed(1)}" y="${FIG.y + FIG.bar + 2}" width="${c.w.toFixed(1)}" height="${FIG.tick}" rx="0.9"/>` : "";
      x += c.w + FIG.gap;
      return bar + tick;
    })
    .join("");
  const w = Math.ceil(Math.max(x - FIG.gap, start));
  return w <= 0 ? "" : `<svg class="fig marks" width="${w}" height="${FIG.h}" viewBox="0 0 ${w} ${FIG.h}">${marks}${overMark}${run}</svg>`;
}

/**
 * The card a placed part raises, where its link stood: the part's own title and face, and the stamp its file carries,
 * since that is what decides whether to enter. Unfolded it gives the whole of that brief, and past that the only act is
 * to open it, which changes the reading.
 */
/** The glyphs a card's tally counts by, on the sixteen grid the icons are drawn on: a brief, a file, and time to read. */
const TALLY = {
  brief: `<path d="M3 4h6"/><path class="t" d="M3 8h10M3 11.5h7.5"/>`,
  file: `<path d="M4 2.5h5l3 3v8H4z"/><path class="t" d="M9 2.5v3h3"/>`,
  time: `<circle cx="8" cy="8" r="5.5"/><path class="t" d="M8 5v3l2 1.5"/>`,
  edit: `<path d="M3 13l.8-3.2L10.6 3l2.4 2.4-6.8 6.8z"/><path class="t" d="M9.2 4.4l2.4 2.4"/>`,
};

/** When each brief was last edited, once it has been read; until then, and where there is no git, nothing is told. */
let edits: Edits | null = null;

/** Reads when each brief was last edited, after the body and apart from it, and draws the lane again with it. */
async function loadEdits(): Promise<void> {
  try {
    const r = await fetch("edits.json", { cache: "no-store" });
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return;
    edits = await r.json();
  } catch {
    return;
  }
  const top = ui.scroll.scrollTop;
  onBody(drawLane);
  ui.scroll.scrollTop = top;
}

/** The last edit of a brief's own prose, or, across everything beneath it too, the newest edit anywhere in it. */
const editOf = (a: string, deep = false): [number, number] | undefined => {
  const own = edits?.at[a];
  if (!deep) return own;
  return level(a).reduce<[number, number] | undefined>((n, k) => {
    const e = editOf(k.address, true);
    return e && (!n || e[0] > n[0]) ? e : n;
  }, own);
};

/** How long ago, said short: today, then days, weeks, months and years. */
const ageText = (t: number): string => {
  const d = (Date.now() / 1000 - t) / 86400;
  return d < 1 ? "today" : d < 14 ? `${Math.floor(d)} d` : d < 56 ? `${Math.floor(d / 7)} w` : d < 730 ? `${Math.floor(d / 30.44)} mo` : `${Math.floor(d / 365)} y`;
};

/**
 * The pencil and how long ago a brief was last edited, in an ink that fades with the age: an edit of today in full ink,
 * one of a year ago nearly quiet, so what changed lately stands out and the rest do not all say a date at one weight.
 * Pointing at it says when, who, and the commit's subject.
 */
function editHtml(a: string, deep = false): string {
  const e = editOf(a, deep);
  if (!e || !edits) return "";
  const [t, i] = e;
  const days = Math.max(0, (Date.now() / 1000 - t) / 86400);
  const ink = clamp(1 - (0.65 * Math.log2(1 + days)) / Math.log2(366), 0.35, 1);
  const c = edits.commits[i];
  const when = new Date(t * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
  const tip = c ? `${deep ? "newest edit within, " : "edited "}${when} by ${c[1]}: ${c[3]}` : `${deep ? "newest edit within " : "edited "}not yet committed`;
  return `<span class="tally-edit" title="${esc(tip)}" style="opacity:${ink.toFixed(2)}">${tallyGlyph("edit")}<span class="n">${c ? ageText(t) : "now"}</span></span>`;
}
const tallyGlyph = (k: keyof typeof TALLY): string => `<svg class="tally-glyph" viewBox="0 0 16 16" aria-hidden="true">${TALLY[k]}</svg>`;

/** The words of a brief's own prose, as a reader reads them. */
const wordsOf = (b: Brief): number => textOf(b.body).split(/\s+/).filter(Boolean).length;

/** A reading time at the reader's speed: whole minutes, never less than one, and past an hour hours and minutes. */
const timeText = (words: number): string => {
  const m = Math.max(1, Math.round(words / settings.speed));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ""}`;
};

/**
 * What a card holds, told by glyphs rather than written out: how many briefs lie beneath it, how many files are placed
 * among them, and how long the whole of it takes to read at the reader's speed. A count of none is left out, since a
 * glyph beside nothing says nothing; the time always stands, as every card has some.
 */
function tallyHtml(a: string): string {
  const b = brief(a);
  if (!b) return "";
  const under: Brief[] = [];
  const gather = (x: string): void => level(x).forEach((k) => (under.push(k), gather(k.address)));
  gather(a);
  const files = under.filter(isCard).length;
  const words = [b, ...under].reduce((n, k) => n + wordsOf(k), 0);
  const one = (k: keyof typeof TALLY, n: string, tip: string, at = "") => `<span class="tally-${k}" title="${esc(tip)}"${at}>${tallyGlyph(k)}<span class="n">${n}</span></span>`;
  return (
    `<span class="tally">` +
    (under.length ? one("brief", `${under.length}`, `${under.length} ${under.length === 1 ? "brief" : "briefs"} beneath`) : "") +
    (files ? one("file", `${files}`, `${files} ${files === 1 ? "file" : "files"} placed beneath`) : "") +
    one("time", timeText(words), `${words} words, read at ${settings.speed} a minute`, ` data-words="${words}"`) +
    editHtml(a, true) +
    `</span>`
  );
}

/** Tells every reading time again at the speed the reader has turned to, in place, as a meter turns. */
function drawTimes(): void {
  all<HTMLElement>(".tally-time[data-words]", ui.areas).forEach((el) => {
    const words = Number(el.dataset.words);
    el.querySelector(".n")!.textContent = timeText(words);
    el.title = `${words} words, read at ${settings.speed} a minute`;
  });
}

/** The line of acts beneath a brief or a card: what unfolding it would show, how much lies beneath, and its badges. A card tells what lies beneath it by its tally. */
const actLine = (kind: string, a: string, o: { fold: boolean; figure: string; beneath: number; unfold: boolean }): string =>
  `<div class="act ${kind} chrome"${o.fold ? ` data-fold="${esc(a)}"` : ""}>` +
  o.figure +
  (kind === "card-act" ? tallyHtml(a) : (o.beneath ? `<span class="beneath">${o.beneath} beneath</span>` : "") + (edits ? `<span class="tally">${editHtml(a)}</span>` : "")) +
  `<span class="acts">${o.unfold ? badgeHtml("unfold", a) : ""}${badgeHtml("scope", a)}</span>` +
  `</div>`;

/** The proportions a file's image stands at whole: from a square to a band two and a half times as wide as it is tall. */
const PICTURE = { tallest: 1, widest: 2.5 };

/**
 * A file's image, as the card and the opening stand it: whole at its own proportion where that lies within the bounds,
 * and otherwise whole in a frame of the nearest bound, on a blurred and enlarged copy of itself, so nothing is cut.
 */
const pictureHtml = (t: Tok, first = false, at = 0): string => {
  if (!t.src) return "";
  const alt = esc(textOf(t.tokens) || t.text || "");
  const own = t.width && t.height ? t.width / t.height : 0;
  // a tile's frame is one proportion for the whole grid, so a row of them keeps one line; the image stands whole in it
  const frame = at < 0 ? 0 : at || (own ? clamp(own, PICTURE.tallest, PICTURE.widest) : 0);
  // a frame of no proportion of its own takes the room it is given, and the image stands whole in it on its copy
  const fitted = at < 0 || (own > 0 && Math.abs(frame - own) > 0.01);
  // the opening's image is the first thing its page shows, so it is fetched at once; a card's waits until it is near
  const load = `${first ? "" : ` loading="lazy"`} decoding="async"`;
  const fill = fitted ? `<img class="fill" src="${esc(t.src)}" alt="" aria-hidden="true"${load}>` : "";
  return `<div class="picture${fitted ? " fitted" : ""}"${frame ? ` style="aspect-ratio:${Math.round(frame * 1000) / 1000}"` : ""}>${fill}<img class="main" src="${esc(t.src)}" alt="${alt}"${load}></div>`;
};

/** A card as a tile in a run of them: its image or graphic, its title and stamp, the start of its face, and its count. */
function tileHtml(a: string, related = false): string {
  const b = brief(a);
  if (!b) return "";
  const at = related ? `data-go="${esc(a)}" data-related="${esc(a)}"` : `data-a="${esc(a)}" data-card="${esc(a)}"`;
  const face = blocksOf(b).find((t) => t.type === "paragraph");
  const stamp = stampOf(b);
  const line = actLine("card-act", a, { fold: false, figure: "", beneath: beneathCount(a), unfold: false });
  // a tile whose file carries an image is drawn as the image card is, small: the image whole at the tile's top, its
  // blurred copy carrying it down to the row's height, and the words over the foot on the veil, the face given up
  if (b.picture?.src)
    return (
      `<div class="card tile pictured${related ? " related" : ""}" ${at} ${huedRun(a)}>` +
      `<div class="card-picture">${pictureHtml(b.picture, false, -1)}<div class="card-blur" aria-hidden="true"></div><div class="card-veil" aria-hidden="true"></div>` +
      `<div class="card-over"><div class="card-top">${iconHtml(b)}<h3 class="card-head">${titleHtml(b, related)}</h3></div>${besideTitle(a, related, stamp)}${line}</div></div>` +
      `</div>`
    );
  const top = b.picture?.src ? `<div class="tile-picture">${pictureHtml(b.picture, false, 1.6)}</div>` : b.drawing ? `<div class="tile-drawing" aria-hidden="true">${b.drawing}</div>` : "";
  return (
    `<div class="card tile${related ? " related" : ""}" ${at} ${huedRun(a)}>` +
    top +
    `<div class="tile-text"><h3 class="card-head">${titleHtml(b, related)}</h3>${besideTitle(a, related, stamp)}${face ? `<p class="tile-face">${inline(face.tokens)}</p>` : ""}</div>` +
    line +
    `</div>`
  );
}

function cardHtml(a: string, related = false): string {
  const b = brief(a);
  if (!b) return `<p class="chrome dim">a part that is not in the body</p>`;
  const g = foldOf(a) ?? "face";
  // what the card shows is the brief's own prose: the parts it places in turn lie past this boundary and are not drawn
  const all = blocksOf(b).filter((t) => t.type !== "card");
  const [first] = all;
  const conf = confidenceOf(all);
  const face = ([first] as (Tok | undefined)[]).filter((t): t is Tok => t !== undefined && t !== conf);
  const foldable = all.length > face.length;
  const shown = g === "whole" ? all : face;
  const hidden = all.filter((t) => !shown.includes(t));
  const beneath = beneathCount(a);
  const stamp = stampOf(b);
  // a related card does not unfold where it stands, since the brief it shows is read in its own tree
  const line = related ? actLine("card-act", a, { fold: false, figure: "", beneath, unfold: false }) : actLine("card-act", a, { fold: foldable, figure: hidden.length ? actFigure(b, hidden, []) : "", beneath, unfold: foldable });
  // a related card stands outside the reading: the line passes over it and a step does not stop on it, so it carries no
  // address of the reading's, and a press goes to it in its own tree
  const at = related ? `data-go="${esc(a)}" data-related="${esc(a)}"` : `data-a="${esc(a)}" data-card="${esc(a)}"`;
  // a card whose file carries an image is the image, whole and at its own proportion; its title, stamp and acts stand over
  // its foot on a veil of the page's own ground, blurred and deepening downward, and its face is given up. Unfolded, its
  // prose stands beneath the image with the acts at its foot, as on any card
  if (b.picture?.src)
    return (
      `<div class="card pictured${related ? " related" : ""} ${g}" ${at} ${huedRun(a)}>` +
      `<div class="card-picture">${pictureHtml(b.picture)}<div class="card-blur" aria-hidden="true"></div><div class="card-veil" aria-hidden="true"></div>` +
      `<div class="card-over"><div class="card-top">${iconHtml(b)}<h3 class="card-head">${titleHtml(b, related)}</h3>${besideTitle(a, related, stamp)}</div>${g === "whole" ? "" : line}</div></div>` +
      (g === "whole" ? `<div class="card-body">${blocks(all)}</div>${line}` : "") +
      `</div>`
    );
  return (
    `<div class="card${related ? " related" : ""} ${g}" ${at} ${huedRun(a)}>` +
    (b.drawing ? `<div class="card-drawing" aria-hidden="true">${b.drawing}</div>` : "") +
    `<div class="card-top"><h3 class="card-head">${titleHtml(b, related)}</h3>${besideTitle(a, related, stamp)}</div>` +
    `<div class="card-body">${blocks(shown)}</div>` +
    line +
    `</div>`
  );
}

/** One brief in the lane at its fold: its face, the heading and the first block, then the rest when whole; `after` is the gap beneath it. */
function articleHtml(b: Brief, g: Fold, after: number): string {
  const c = b.commit ? past.commits.get(b.commit) : undefined;
  if (c) return commitHtml(b, c, after);
  const d = Math.min(4, depthIn(b.address));
  const [first, ...rest] = blocksOf(b);
  const on = prefixesOf(state.focus).includes(b.address);
  const beneath = beneathIn(b.address);
  // a folded brief says beneath its face that it unfolds: the badge for the key, a bar per paragraph it hides, a frame
  // per image, and how many briefs lie beneath; the badge for opening it as the scope stands at the end of the line
  const hasActs = rest.length > 0 || beneath > 0;
  const more = g === "face" && hasActs ? actLine("more", b.address, { fold: true, figure: actFigure(b, rest), beneath, unfold: true }) : "";
  // a whole brief folds from a line at its foot
  const less = g === "whole" && hasActs ? actLine("less", b.address, { fold: true, figure: "", beneath: 0, unfold: true }) : "";
  // a brief with nothing to unfold still ends on its line, which says when it was last edited
  const still = !hasActs && editOf(b.address) ? actLine("still", b.address, { fold: false, figure: "", beneath: 0, unfold: false }) : "";
  return (
    `<article class="brief ${g}${on ? " on" : ""}${b.address === state.focus ? " here" : ""}" data-a="${esc(b.address)}" style="${hueVars(b.address)};--after:${after}px">` +
    `<div class="surface">` +
    `<h2 class="head d${d}"><span class="num">${esc(scopedNumber(b))}</span><span class="title">${glyphHtml(b)}${esc(b.title)}</span></h2>` +
    (first ? blocks([first]) : "") +
    more +
    still +
    `</div>` +
    (g === "whole" ? blocks(rest) + less : "") +
    `</article>`
  );
}

/** The lane as a whole: the root's opening, then every brief in reading order at its fold. */
function laneHtml(): string {
  const S = state.scope;
  const root = brief(S)!;
  const opening = `<header class="opening brief${state.focus === S ? " here" : ""}" data-a="${esc(S)}" ${hued(S)}>${root.drawing ? `<div class="card-drawing" aria-hidden="true">${root.drawing}</div>` : ""}<h1>${esc(root.title)}</h1>${root.picture ? pictureHtml(root.picture, true) + (root.picture.caption?.length ? `<p class="caption chrome">${inline(root.picture.caption)}</p>` : "") : ""}${blocks(root.body)}</header>`;
  const recordNote = (parent: string) => (level(parent)[0]?.kind === "record" ? `<p class="chrome record">A record: its order is when each entry happened, and nothing ranks them.</p>` : "");
  const order = laneOrder(S);
  const opensRecord = (b: Brief) => level(parentOf(b.address))[0] === b && b.kind === "record";
  return (
    opening +
    order
      // commits one after another are entries of one record, so they stand as close as the briefs of a deep level
      .map((b, i) => (opensRecord(b) ? recordNote(parentOf(b.address)) : "") + articleHtml(b, foldOf(b.address)!, b.commit && order[i + 1]?.commit ? gapAfter(4) : gapAfter(order[i + 1] ? depthIn(order[i + 1].address) : 1)))
      .join("")
  );
}

// ## 3.4 The widgets
//
// A widget is one entry in one table: an adjunct stands in a gutter and returns
// what belongs beside a brief; a figure stands in a column of the row, or as the
// rail, and returns a drawing of the body; a pane is what the lane alone shows.

type Adjunct = { kind: "adjunct"; name: string; icon: string; of: (b: Brief, article: HTMLElement) => { at: HTMLElement | null; html: string }[] };
/**
 * A figure draws into the room its column gives it. It declares the width it stands in, which never changes with what it
 * draws, so nothing beside it moves as it redraws; and whether it grows into its column's height or takes only what it needs.
 */
type Figure = { kind: "figure"; name: string; icon: string; draw: (w: number, h: number) => string; width: () => number; grow: boolean; onFocus?: boolean; onPoint?: boolean };
/** A pane stands in the middle: the lane, the canvas, or the dish. It draws itself from the state through its own functions; the history is a mode the lane and the canvas are turned to, not a pane. */
type Pane = { kind: "pane"; name: string; icon: string };
type Widget = Adjunct | Figure | Pane;

const ICON: Record<string, string> = {
  none: `<path d="M5 5l6 6M11 5l-6 6"/>`,
  follow: `<circle cx="8" cy="8" r="4.5"/><circle cx="8" cy="8" r="1"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2"/>`,
  scoped: `<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 6 6H8z"/>`,
  files: `<path d="M4.5 2h4.5l2.5 2.5V14h-7z"/><path d="M9 2v2.5h2.5"/>`,
  nesting: `<path d="M4 3v10M4 6h7M4 10.5h7"/>`,
  line: `<path d="M2.5 8h11"/><path d="M5 4.5h6M5 11.5h6" opacity=".45"/>`,
  flick: `<path d="M4.5 11.5 11 5M7.5 5H11v3.5"/><path d="M3 8.5l1.5-1.5M6 13l1.5-1.5" opacity=".45"/>`,
  side: `<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M2.5 10.5h11" opacity=".5"/>`,
  levels: `<path d="M2.5 3.5h11M2.5 7.5h11"/><path d="M5 11.5h4.5M5 13.8h7" stroke-width="2" opacity=".45"/>`,
  whole: `<path d="M3 3v9.5M3 4h2M3 8h2M3 12.5h2"/><path d="M7 4h6.5M7 12.5h5" opacity=".4"/><path d="M7 8h6.5" stroke-width="1.8"/>`,
  sprout: `<path d="M2.5 3.5h9"/><path d="M4 5.5v6.5M4 8.5h1.5M4 12h1.5" stroke-width="1.1"/><path d="M7.5 8.5h6M7.5 12h3.5" stroke-width="2.4"/>`,
  spaced: `<path d="M7 3.5h6.5M7 8h6.5M7 12.5h6.5"/><path d="M3.5 3v10M2 4.5 3.5 3 5 4.5M2 11.5 3.5 13 5 11.5"/>`,
  shape: `<path d="M3 3h7M3 6h9M6 9h6M6 12h4"/>`,
  tree: `<path d="M3 3h4M6 8h6M8 13h5M4.5 3v5M6.5 8v5"/>`,
  ahead: `<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>`,
  plate: `<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="2"/>`,
  layouts: `<rect x="2" y="2.5" width="5" height="4.5" rx="1"/><rect x="9" y="2.5" width="5" height="4.5" rx="1"/><rect x="2" y="9" width="5" height="4.5" rx="1"/><rect x="9" y="9" width="5" height="4.5" rx="1"/>`,
  settings: `<path d="M4 11.5a5.5 5.5 0 1 1 8 0"/><path d="M8 8v-3"/>`,
  keys: `<rect x="1.5" y="4" width="13" height="8" rx="1.5"/><path d="M4 6.5h1M7.5 6.5h1M11 6.5h1M5 9.5h6"/>`,
  links: `<path d="M6 10 10 6M4.5 8.5 3 10a2.1 2.1 0 0 0 3 3l1.5-1.5M11.5 7.5 13 6a2.1 2.1 0 0 0-3-3L8.5 4.5"/>`,
  lane: `<path d="M4 3.5h8M4 6.5h8M4 9.5h6M4 12.5h7"/>`,
  close: `<path d="M4.6 4.6l6.8 6.8M11.4 4.6l-6.8 6.8"/>`,
  unfold: `<path d="M5.4 6.6 8 4l2.6 2.6M5.4 9.4 8 12l2.6-2.6"/>`,
  fold: `<path d="M5.4 4.4 8 7l2.6-2.6M5.4 11.6 8 9l2.6 2.6"/>`,
  open: `<path d="M9.6 3.5h3v3M6.4 12.5h-3v-3M12.5 3.5 9 7M3.5 12.5 7 9"/>`,
  chooser: `<rect x="1.8" y="3.2" width="12.4" height="9.6" rx="2.2"/><path d="M6.1 3.2v9.6"/><path d="M3.4 6.1h1.4M3.4 8h1.4M3.4 9.9h1.4"/>`,
  text: `<path d="M3.5 2.5v10M3.5 5h2.5M3.5 12.5h2.5M7.5 5h5.5M7.5 12.5h4M3.5 8.75h2.5M7.5 8.75h3.5"/>`,
  boxes: `<rect x="2.5" y="2.5" width="11" height="4.5" rx="1.2"/><rect x="2.5" y="9" width="11" height="4.5" rx="1.2"/>`,
  openRight: `<path d="M3.5 8h6M7 5.5 9.5 8 7 10.5M12.5 3.5v9"/>`,
  closeRight: `<path d="M9.5 8h-6M6 5.5 3.5 8 6 10.5M12.5 3.5v9"/>`,
  dish: `<circle cx="8" cy="8" r="6.5"/><circle cx="8" cy="8" r="3.8"/><circle cx="8" cy="8" r="1.2"/>`,
  status: `<circle cx="5" cy="4" r="1.6"/><path d="M5 5.6v6.8"/><path d="M8.5 6.5h5M8.5 9.5h4"/>`,
  history: `<path d="M5 2v12"/><circle cx="5" cy="4.5" r="1.6"/><circle cx="5" cy="11.5" r="1.6"/><path d="M5 8h3.5a2 2 0 0 0 2-2V4.5"/><circle cx="10.5" cy="3.4" r="1.4"/>`,
  canvas: `<rect x="2.5" y="2.5" width="5" height="3.5" rx="1"/><rect x="8.5" y="7" width="5" height="3.5" rx="1"/><rect x="2.5" y="11" width="5" height="3.5" rx="1"/><path d="M7.5 4.5h2a1.5 1.5 0 0 1 1.5 1.5v1M7.5 12.5h2a1.5 1.5 0 0 0 1.5-1.5v-.5"/>`,
};
const icon = (name: string): string => `<svg class="icon" viewBox="0 0 16 16">${ICON[name] ?? ICON.none}</svg>`;
/** A program's icon: its own, and for one of git's the git glyph as a mark beside it, in the dock and as its grip alike. */
const programIcon = (k: string): string =>
  PROGRAMS[k]?.world === "history" ? `<span class="gicon">${icon(PROGRAMS[k].icon)}<svg class="gmark" viewBox="0 0 16 16">${ICON.history}</svg></span>` : icon(PROGRAMS[k]?.icon ?? "none");

const WIDGETS: Record<string, Widget> = {
  shape: { kind: "figure", name: "the shape: the lane as laid", icon: "shape", draw: (w, h) => shapeSvg(w, h), width: () => shapeWidth(), grow: true },
  tree: { kind: "figure", name: "the tree", icon: "tree", draw: () => treeHtml(), width: () => Math.min(treeNeed, TREE_WIDTH.most), grow: true, onFocus: true },
  // the plate is the body whole, so it stays the body while the history is read
  plate: { kind: "figure", name: "the plate: the body whole", icon: "plate", draw: (w, h) => onBody(() => plateSvg(w, h)), width: () => onBody(plateWidth), grow: false, onFocus: true },
  settings: { kind: "figure", name: "settings", icon: "settings", draw: () => settingsHtml(), width: () => 216, grow: false },
  keys: { kind: "figure", name: "the keys: every act and what fires it", icon: "keys", draw: () => keysHtml(), width: () => 216, grow: false, onFocus: true },
  gitStatus: { kind: "figure", name: "git's status: how far the history is read, and what is selected in it", icon: "status", draw: () => statusHtml(), width: () => 216, grow: false, onFocus: true },
  links: { kind: "adjunct", name: "links: what a brief points at, and what points at it", icon: "links", of: (b, el) => linkAdjuncts(b, el) },
  canvas: { kind: "pane", name: "the canvas: the scope as nodes", icon: "canvas" },
  lane: { kind: "pane", name: "the lane: the prose, read", icon: "lane" },
  dish: { kind: "pane", name: "the dish: the plate at full size", icon: "dish" },
};


// ### 3.4.1 Where the lane stands alone
//
// The foot is not a second design: it is the strip in a second grain. Wide, it
// is the row; narrow, the row folds into one round mark at the foot of the
// page, and pressing it opens the row as a wide pill. One table, one set of
// states, so a choice is never specified twice.
//
// What the pill holds is fewer choices, since there are no sides to stand on:
// the panes, and the figures a reader opens whole over the reading and
// dismisses. The shape is not among them, since it is not a mode a reader picks
// but the rail beside the prose.

/** Whether the lane stands alone: the width holds nothing beside the prose at its measure, not even a gutter. */
const narrow = (): boolean => ui.areas.clientWidth < settings.measure + 3 * settings.gap + GUTTER.least;

/**
 * What the foot's row holds where the lane stands alone, which is always drawn and never opened: the pane the reader is
 * not in, which is one press to the other; the rail, while the prose stands and nothing is open over it; and the
 * settings. Three at most, and the acts of what is chosen stand beside them rather than behind a mark.
 *
 * The outline and the radial are not among them: neither has a touch reading of its own.
 */
const narrowChoices = (): string[] => [
  ...(byHand() ? [fits().lane ? "canvas" : "lane"] : []),
  ...(fits().lane && chooser.sheet === null ? ["shape"] : []),
  "settings",
  ...(touch ? [] : ["keys"]),
];

/** The figure standing open over the reading, which does not outlive a widening. */
const chooser = { sheet: null as string | null };

/** Whether a choice stands now: a pane in the middle, the shape as the rail beside the prose, any other figure opened whole. */
const narrowOn = (k: string): boolean => (WIDGETS[k].kind === "pane" ? fits().panes.includes(k as PaneName) : k === "shape" ? settings.alone.rail !== null : chooser.sheet === k);

/** One choice in the pill: what it is, and whether it stands. No side, since the pill has none. */
function pickNarrowHtml(k: string): string {
  const w = WIDGETS[k];
  const on = narrowOn(k);
  // the pane standing alone cannot be taken away, so its icon says it is in use and offers nothing
  const quiet = w.kind === "pane" && on ? " fixed" : "";
  return `<button class="pick${on ? " on" : ""}${quiet}" data-widget="${esc(k)}" data-tip="${esc(w.name)}">${icon(w.icon)}</button>`;
}

/**
 * The acts the foot offers for a brief chosen on the canvas: the same two [the action line](lane.md#61-the-action-line-is-the-press)
 * draws beside a brief in the lane, since a node on the canvas has no line of its own to carry them.
 */
const FOOT_ACTS = ["unfold", "scope"];

/**
 * An act in the foot's row: its glyph alone, in the round button the choices stand in, since the row is one grain and
 * the card beside it already says what is being acted on.
 */
const footBadge = (id: string, a: string): string => {
  const act = ACTIONS[id];
  if (!act?.mark || !act.can(a)) return "";
  return `<button class="pick" data-act="${esc(id)}" data-a="${esc(a)}" aria-label="${esc(act.label(a))}"><svg class="icon" viewBox="0 0 16 16">${act.mark(a)}</svg></button>`;
};

/** What the reader has chosen on the canvas, and how tall the card telling of it stands. */
const card = { a: null as string | null, h: 0 };

/** The brief the card tells of: what the reader chose, unless that is the scope's own root, which the entry takes no press to be. */
const chosen = (): Brief | undefined => (card.a !== null && card.a !== state.scope ? brief(card.a) : undefined);

/**
 * Whether the foot carries those acts: the canvas is the pane standing, the reader has chosen a brief on it, and that
 * brief has something to act on.
 */
const actingOnCanvas = (): boolean => narrow() && !fits().lane && fits().canvas && !!chosen() && FOOT_ACTS.some((id) => ACTIONS[id].can(card.a!));

/**
 * A press in the pill: a pane takes the middle, since the middle holds one; the shape stands as the rail or leaves it,
 * since it is not a mode but what stands beside the reading; any other figure opens whole, or closes if it stood.
 */
function chooseNarrow(k: string): void {
  if (WIDGETS[k].kind === "pane") {
    const taking = !narrowOn(k);
    if (taking) {
      settings.alone = { ...settings.alone, pane: k as "lane" | "canvas" };
      saveSettings();
    }
    chooser.sheet = null;
    // the lane was laid out of sight while the reader was away, so its scroll says nothing; coming back, it is settled
    // at the brief they stand on, which is what lights it and everything that answers for it
    if (taking && k === "lane") {
      drawAll();
      return void settle(state.focus);
    }
    // taking the canvas, it is fitted again: the view it was left at was measured under a way down that may have said
    // something else then, and the entry would be drawn under it
    if (taking && k === "canvas") {
      drawAll();
      fitCanvas();
      return void applyView(false);
    }
  } else if (k === "shape") {
    // the rail cycles through the sides as the strip does on a desk, since a reader scrubbing with the hand they have
    // wants the rail under that hand and the callout away from it
    const rail = settings.alone.rail;
    settings.alone = { ...settings.alone, rail: rail === "left" ? "right" : rail === "right" ? null : "left" };
    saveSettings();
  } else chooser.sheet = chooser.sheet === k ? null : k;
  drawAll();
}

// ### 3.4.2 The page laid by hand
//
// Wide, the page is a row of columns, each a stack of programs, and the reader
// lays it by hand: a program is dragged by its grip to stand beside another, in
// its stack or in its place, and the gaps between are pulled to size what stands
// either side. A program is what was a pane or a figure; an adjunct is not one,
// but a setting of the prose it stands beside. Where the lane stands alone none
// of this holds: the page is one pane, laid by the section above.

/**
 * A program: what it is called, its icon, whether it stands alone in its column at the page's whole height or is a figure
 * in a stack, which then grows or takes what it needs as the figure itself says, the width it stands at of its own and
 * the least it is pulled to.
 */
type Program = { name: string; icon: string; alone: boolean; own: () => number; least: () => number; world?: WorldName };

/** The least the prose is pulled to: its measure alone, its gutters gone. */
const PROSE_LEAST = 440;
/** The least the plate stands at, below which it has no droplet a reader can find. */
const PLATE_LEAST = 160;
/** The room a program's head takes along its top edge. */
const HEADROOM = 26;
/** How tall a head's things stand, the rest of its row being the room between it and its box. */
const HEAD_ROW = 22;
/** The room the dock takes where it stands down the left edge. */
const DOCK_LEFT = 52;

/** The width a figure declares, which a column of it stands at and is never pulled from. */
const figureWidth = (k: string): number => (WIDGETS[k] as Figure).width();
const figure = (k: string): Program => ({ name: WIDGETS[k].name, icon: WIDGETS[k].icon, alone: false, own: () => figureWidth(k), least: () => figureWidth(k) });

const PROGRAMS: Record<string, Program> = {
  prose: { name: "the prose: the body, read", icon: "lane", alone: true, own: () => proseOwn("body"), least: () => PROSE_LEAST, world: "body" },
  canvas: { name: "the canvas: the body as nodes", icon: "canvas", alone: true, own: () => Math.max(CANVAS_MIN, settings.canvas), least: () => CANVAS_MIN, world: "body" },
  gitProse: { name: "git's prose: the history, read as its stories and commits", icon: "lane", alone: true, own: () => proseOwn("history"), least: () => PROSE_LEAST, world: "history" },
  gitCanvas: { name: "git's canvas: the history as nodes", icon: "canvas", alone: true, own: () => Math.max(CANVAS_MIN, settings.canvas), least: () => CANVAS_MIN, world: "history" },
  gitStatus: { ...figure("gitStatus"), world: "history" },
  // the plate and the dish are one program, and the width of its column says which it is drawn as
  plate: { name: "the plate: the body whole, a cell per brief where it has the room", icon: "plate", alone: true, own: () => PLATE_SIDE, least: () => PLATE_LEAST, world: "body" },
  shape: figure("shape"),
  tree: figure("tree"),
  settings: figure("settings"),
  keys: figure("keys"),
};

/** The dock's groups, set apart by room: git's, then the body's, then the figures. */
const DOCK: string[][] = [
  ["gitStatus", "gitProse", "gitCanvas"],
  ["prose", "canvas", "plate"],
  ["shape", "tree", "settings", "keys"],
];

const isAlone = (k: string): boolean => PROGRAMS[k]?.alone === true;
/**
 * Whether the page is laid by hand, as this section says; fixed, it stands as the defaults lay it, and only the
 * settings and the keys are pressed in and out beside it (handed.md).
 */
const byHand = (): boolean => settings.arrange === "hand";
/** Whether the page was written with git's history beside it, which an export never is. */
const historyHere = (): boolean => PAGE.history;
/** Whether a program is offered: git's only where the reader has turned git's history on in the settings. */
const offered = (k: string): boolean => PROGRAMS[k]?.world !== "history" || (settings.git === "on" && historyHere());
/** The layout without what is not offered, so turning git off takes its programs off the page too. */
const offeredLayout = (L: Column[]): Column[] => keptLayout(L.map((c) => ({ ...c, items: c.items.filter((it) => offered(it.k)) })));
/** What a fixed page lets a reader press in and out beside its row: nothing that moves the reading. */
const FIXED_PRESSED = new Set(["settings", "keys"]);
/** Whether a program has an icon in the dock and a letter: every one offered by hand, and fixed only those pressed. */
const pressable = (k: string): boolean => offered(k) && (byHand() || FIXED_PRESSED.has(k));
/** What a fixed page has pressed open beside its row, in the order pressed; it is not kept across a reload. */
let fixedOpen: string[] = [];
/**
 * The fixed row: the default layout, with what is pressed open each a column at its right end. Where the page is too
 * narrow for what was pressed open, the row's own figures give way for it from its right end, never the prose, since a
 * press that opened nothing would leave a reader at that width no way to the settings.
 */
function fixedLayout(open: string[] = fixedOpen): Column[] {
  const sized = (c: Column): Column => {
    const w = settings.fixedWidths[c.items.length === 1 ? c.items[0].k : ""];
    return w ? { ...c, w } : c;
  };
  const row = structuredClone(DEFAULTS.layout).map(sized);
  const L = () => [...row, ...open.map((k) => sized({ items: [{ k }] }))];
  const pressedGone = () => {
    const gone = layRow(L()).gone;
    return open.some((_, j) => gone.has(row.length + j));
  };
  while (open.length && pressedGone()) {
    const last = row.map((c, i) => (c.items.some((it) => it.k === "prose") ? -1 : i)).filter((i) => i >= 0).pop();
    if (last !== undefined) row.splice(last, 1);
    // with only the prose left, what else was pressed open gives way before the settings, which hold the way back
    else if (open.length > 1) open = [...open.filter((k) => k === "settings"), ...open.filter((k) => k !== "settings")].slice(0, -1);
    else break;
  }
  return L();
}
/** Keeps a row's pulled widths where the page keeps them: in the layout laid by hand, or by program for the fixed row. */
function keepWidths(L: Column[]): void {
  if (byHand()) return void (settings.layout = L);
  // only the programs standing in the row are written, so one closed or given way keeps the width it was pulled to
  const widths = { ...settings.fixedWidths };
  L.forEach((c) => c.items.length === 1 && (c.w ? (widths[c.items[0].k] = c.w) : delete widths[c.items[0].k]));
  settings.fixedWidths = widths;
  fixedNow = null;
}
/** The fixed row as last laid, measured again wherever the row is: it asks the row's width of every lookup otherwise. */
let fixedNow: Column[] | null = null;
/** The row as it stands: the reader's own laid by hand, kept untouched while the page stands fixed. */
const layoutNow = (): Column[] => (byHand() ? settings.layout : (fixedNow ??= fixedLayout()));

/** Where a program stands: its column and its place in the stack, or null where it stands nowhere. */
function whereIs(k: string, L: Column[] = layoutNow()): { c: number; i: number } | null {
  for (let c = 0; c < L.length; c++) {
    const i = L[c].items.findIndex((it) => it.k === k);
    if (i >= 0) return { c, i };
  }
  return null;
}
const standing = (k: string): boolean => whereIs(k) !== null;
/** The program a column stands alone for, where it holds one. */
const aloneIn = (c: Column): string | null => c.items.find((it) => isAlone(it.k))?.k ?? null;
/**
 * Whether a column's width is the reader's to pull: one a lone program stands in, and one the tree stands in, whose
 * rows a reader may rather see cut or wrapped than wide.
 */
const pullable = (c: Column | undefined): boolean => !!c && (aloneIn(c) !== null || c.items.some((it) => it.k === "tree"));
/** A figure's own width in its column: the tree's, pulled, the pull, never past what its rows need on one line. */
const ownIn = (c: Column, k: string): number => (k === "tree" && c.w ? Math.max(TREE_WIDTH.least, Math.min(c.w, treeNeed)) : PROGRAMS[k].own());
/** The width a column stands at of its own: a lone program at its pulled width or its own, a stack of figures at its widest. */
const colOwn = (c: Column): number => {
  const a = aloneIn(c);
  return a ? Math.max(PROGRAMS[a].least(), c.w ?? PROGRAMS[a].own()) : Math.max(0, ...c.items.map((it) => ownIn(c, it.k)));
};
/** The least a column narrows to before it gives way: a figure is never pulled, so its column stands at its own. */
const colLeast = (c: Column): number => {
  const a = aloneIn(c);
  if (a) return PROGRAMS[a].least();
  // a column the tree stands in narrows to the tree's least, or to the widest figure beside it
  return c.items.some((it) => it.k === "tree") ? Math.max(TREE_WIDTH.least, ...c.items.filter((it) => it.k !== "tree").map((it) => PROGRAMS[it.k].own())) : colOwn(c);
};

/** The layout a reader keeps, made whole: every program at most once, a program standing alone in a column of its own, and no column empty. */
function keptLayout(raw: unknown): Column[] {
  const seen = new Set<string>();
  const cols: Column[] = [];
  (Array.isArray(raw) ? raw : []).forEach((c) => {
    const items: Item[] = (Array.isArray(c?.items) ? c.items : [])
      .filter((it: unknown): it is Item => !!it && typeof (it as Item).k === "string" && !!PROGRAMS[(it as Item).k] && !seen.has((it as Item).k))
      .map((it: Item) => (seen.add(it.k), typeof it.h === "number" && it.h > 0 ? { k: it.k, h: it.h } : { k: it.k }));
    const w = typeof c?.w === "number" && c.w > 0 ? c.w : undefined;
    // a program that stands alone never shares its column, so a stack holding one is parted around it
    let run: Item[] = [];
    // a stack keeps its pulled width only where the tree stands in it, the one figure a reader pulls
    const flush = () => void (run.length && cols.push(w && run.some((it) => it.k === "tree") ? { w, items: run } : { items: run }), (run = []));
    items.forEach((it) => (isAlone(it.k) ? (flush(), cols.push(w ? { w, items: [it] } : { items: [it] })) : run.push(it)));
    flush();
  });
  return cols.length ? cols : structuredClone(DEFAULTS.layout);
}

/** The gutters each prose keeps: an adjunct's name or none, at the left and at the right. */
function keptGutters(g: unknown): Settings["gutters"] {
  const adj = (x: unknown): string | null => (typeof x === "string" && WIDGETS[x]?.kind === "adjunct" ? x : null);
  const pair = (x: unknown, d: [string | null, string | null]): [string | null, string | null] => (Array.isArray(x) ? [adj(x[0]), adj(x[1])] : d);
  const kept = (g ?? {}) as Record<string, unknown>;
  return { body: pair(kept.body, DEFAULTS.gutters.body), history: pair(kept.history, DEFAULTS.gutters.history) };
}

/** The gutters a prose holds, at the left and at the right. */
const gutterSides = (w: "body" | "history"): boolean[] => settings.gutters[w].map((x) => x !== null);
/** Each world's gutters that would hold nothing beside the lane as it is laid, so the prose takes their room. */
const gutterEmpty: Record<"body" | "history", [boolean, boolean]> = { body: [false, false], history: [false, false] };

/** Whether each of the world's gutters would hold nothing for every brief the lane lays now, read from the lane itself. */
function gutterBare(w: "body" | "history"): [boolean, boolean] {
  const articles = all<HTMLElement>(".brief", ui.lane);
  return [0, 1].map((i) => {
    const widget = WIDGETS[settings.gutters[w][i] ?? ""];
    if (widget?.kind !== "adjunct") return false;
    return !articles.some((el) => {
      const b = brief(el.dataset.a!);
      return b !== undefined && widget.of(b, el).length > 0;
    });
  }) as [boolean, boolean];
}

/** The prose's own width: its measure, and beside it each gutter it holds at the width an adjunct reads best in. */
const proseOwn = (w: "body" | "history"): number => settings.measure + gutterSides(w).filter(Boolean).length * (GUTTER.want + settings.gap);

/**
 * The prose in a column of a width: the measure takes what the gutters leave, and as the column narrows the gutters
 * narrow first, then go as a pair, before the measure narrows.
 */
function proseIn(W: number, w: "body" | "history"): { measure: number; gutter: number; sides: boolean[] } {
  const s = settings;
  // a gutter with nothing to hold in the whole lane gives the prose its room, the column keeping its own width
  const sides = gutterSides(w).map((x, i) => x && !gutterEmpty[w][i]);
  const n = sides.filter(Boolean).length;
  if (n) {
    const each = Math.min(GUTTER.want, Math.floor((W - s.measure) / n - s.gap));
    if (each >= GUTTER.least) return { measure: W - n * (each + s.gap), gutter: each, sides };
    // the gutters gone, the prose takes the room they left, so it always fills the width its column is given
    return { measure: W, gutter: 0, sides: [false, false] };
  }
  return { measure: W, gutter: 0, sides: [false, false] };
}

/** The room the dock takes at the left edge, where it stands there. */
/** Where the dock stands: where the reader put it by hand, and on a fixed page always at the foot, since its side is laid by hand. */
const dockSide = (): Settings["dock"] => (byHand() ? settings.dock : "foot");
const dockRoom = (): number => (dockSide() === "left" ? DOCK_LEFT : 0);

/** The row as laid at this width: where each column stands and how wide, the spaces between, and the columns given way. */
type Laid = { cols: { c: number; x: number; w: number }[]; spaces: { x: number; w: number; left: number | null; right: number | null }[]; gone: Set<number> };
let laidNow: Laid | null = null;

/**
 * Lays the row. Every column wants its own width. Where the page is too narrow, every column shrinks toward its least,
 * the body's prose with the rest, each by its share of the room it has to give, before any gives way; then they give way one at a time, the one furthest
 * from the body's prose first, and of two as far the one at the right. Once only one is left, it narrows with the page.
 * What the page leaves over is spread among the spaces, the edges among them, or stands at the two edges.
 */
function layRow(L: Column[] = layoutNow()): Laid {
  const s = settings;
  const g = s.gap;
  const x0 = dockRoom();
  const W = Math.max(0, ui.areas.clientWidth - x0);
  const own = L.map(colOwn);
  const least = L.map(colLeast);
  const proseAt = L.findIndex((c) => c.items.some((it) => it.k === "prose"));
  let live = L.map((_, i) => i);
  const widths = new Map<number, number>();
  const need = () => live.reduce((x, i) => x + widths.get(i)!, 0) + g * (live.length + 1);
  const fit = (): boolean => {
    live.forEach((i) => widths.set(i, own[i]));
    if (need() <= W) return true;
    const room = live.reduce((x, i) => x + own[i] - least[i], 0);
    const over = need() - W;
    if (room > 0) live.forEach((i) => widths.set(i, own[i] - (own[i] - least[i]) * Math.min(1, over / room)));
    return need() <= W + 0.5;
  };
  const rank = (i: number): number => (proseAt >= 0 ? Math.abs(i - proseAt) * 2 + (i > proseAt ? 1 : 0) : i);
  const at = (k: string) => L.findIndex((c) => c.items.some((it) => it.k === k));
  const order = (): number[] => {
    const o = live.filter((i) => i !== proseAt).sort((a, b) => rank(b) - rank(a));
    // a world's canvas gives way before its prose, so a prose brought in by going is never the first to go
    const [p, c] = [o.indexOf(at("gitProse")), o.indexOf(at("gitCanvas"))];
    if (p >= 0 && c > p) o.splice(p, 0, ...o.splice(c, 1));
    return o;
  };
  while (!fit() && live.length > 1) {
    const next = order()[0];
    if (next === undefined) break;
    live = live.filter((i) => i !== next);
  }
  // what is left narrows with the page: the body's prose where it stands, else the last column
  if (need() > W && live.length) {
    const i = live.includes(proseAt) ? proseAt : live[live.length - 1];
    widths.set(i, Math.max(0, widths.get(i)! - (need() - W)));
  }
  const n = live.length;
  const left = Math.max(0, W - need());
  const space = (j: number): number => (s.room === "centred" ? (j === 0 || j === n ? g + left / 2 : g) : g + left / (n + 1));
  let x = x0;
  const cols: Laid["cols"] = [];
  const spaces: Laid["spaces"] = [];
  live.forEach((i, j) => {
    spaces.push({ x, w: space(j), left: j ? live[j - 1] : null, right: i });
    x += space(j);
    cols.push({ c: i, x, w: widths.get(i)! });
    x += widths.get(i)!;
  });
  spaces.push({ x, w: space(n), left: n ? live[n - 1] : null, right: null });
  return { cols, spaces, gone: new Set(L.map((_, i) => i).filter((i) => !live.includes(i))) };
}

const laid = (): Laid => (laidNow ??= layRow());
/** The column a program stands in on the page now, or none where it stands nowhere or its column gave way. */
const laidAt = (k: string): { c: number; x: number; w: number } | undefined => {
  const at = whereIs(k);
  return at ? laid().cols.find((col) => col.c === at.c) : undefined;
};

/** A world's prose and canvas, by their names among the programs. */
const proseKey = (w: WorldName): string => (w === "body" ? "prose" : "gitProse");
const canvasKey = (w: WorldName): string => (w === "body" ? "canvas" : "gitCanvas");

/**
 * What the width allows wide, in the terms the rest of the page asks in, for the world the state holds: which of its
 * panes stand, and its prose's gutters. The plate is the body's.
 */
function fitsLaid(): Fit {
  const on: Fit = { lane: false, canvas: false, dish: false, panes: [], gutterL: false, gutterR: false, gutter: 0, rail: 0, railSide: "left" };
  const w = worldNow();
  const pane: Record<string, PaneName> = { [proseKey(w)]: "lane", [canvasKey(w)]: "canvas", ...(w === "body" ? { plate: "dish" as PaneName } : {}) };
  laid().cols.forEach((col) => layoutNow()[col.c].items.forEach((it) => pane[it.k] && on.panes.push(pane[it.k])));
  on.panes.forEach((p) => (on[p] = true));
  const p = laidAt(proseKey(w));
  if (p) {
    const f = proseIn(p.w, w);
    on.gutterL = f.sides[0];
    on.gutterR = f.sides[1];
    on.gutter = f.gutter;
  }
  return on;
}

/** Where a program is dropped: as a column of its own at a place in the row, beside another, in another's stack, in its place, or on the dock. */
type Zone = { kind: "col"; at: number } | { kind: "beside"; target: string; after: boolean } | { kind: "stack"; target: string; after: boolean } | { kind: "dock" };

/** The layout with a program taken out, and any column it leaves empty. */
const without = (L: Column[], k: string): Column[] => L.map((c) => ({ ...c, items: c.items.filter((it) => it.k !== k) })).filter((c) => c.items.length > 0);

/** The layout once a program is dropped in a zone. A program moved alone keeps the width its column was pulled to. */
function dropped(L: Column[], k: string, z: Zone): Column[] {
  const from = whereIs(k, L);
  const item: Item = { k };
  const kept = from && L[from.c].items.length === 1 ? L[from.c].w : undefined;
  const column = (it: Item): Column => (kept ? { w: kept, items: [it] } : { items: [it] });
  const next = without(L, k);
  if (z.kind === "dock") return next;
  if (z.kind === "col") {
    const emptied = from && L[from.c].items.length === 1 ? from.c : -1;
    const at = clamp(emptied >= 0 && emptied < z.at ? z.at - 1 : z.at, 0, next.length);
    next.splice(at, 0, column(item));
    return next;
  }
  const t = whereIs(z.target, next);
  if (!t) return L;
  if (z.kind === "beside") next.splice(t.c + (z.after ? 1 : 0), 0, column(item));
  else if (!isAlone(k) && !isAlone(z.target)) next[t.c] = { ...next[t.c], items: next[t.c].items.toSpliced(t.i + (z.after ? 1 : 0), 0, item) };
  else return L;
  return next;
}

/** Where a program stood when it was taken away, so pressing its icon again puts it back there. */
const leftAt = new Map<string, { zone: Zone; near: string; w?: number }>();

/** Remembers where a program stands before it is taken away: beside or in the stack of the nearest program that stays. */
function remember(k: string, L: Column[] = layoutNow()): void {
  const at = whereIs(k, L);
  if (!at) return;
  const col = L[at.c];
  const near = (z: Zone & { target: string }) => leftAt.set(k, { zone: z, near: z.target, w: col.items.length === 1 ? col.w : undefined });
  if (col.items.length > 1) {
    const up = col.items[at.i - 1] ?? null;
    return void near(up ? { kind: "stack", target: up.k, after: true } : { kind: "stack", target: col.items[at.i + 1].k, after: false });
  }
  const before = L[at.c - 1]?.items[0];
  const after = L[at.c + 1]?.items[0];
  if (before) near({ kind: "beside", target: before.k, after: true });
  else if (after) near({ kind: "beside", target: after.k, after: false });
}

/** Whether a program can be seen: it stands, and its column has not given way at this width. */
const shownNow = (k: string): boolean => {
  const at = whereIs(k);
  return at !== null && !laid().gone.has(at.c);
};

/**
 * The row with a program added where a press would put it: back where it stood, beside the nearest program that still
 * stands there, or where it first comes in. Null where there is no room for it beside everything that can be seen now,
 * since adding is never taking something else away.
 */
function added(k: string): Column[] | null {
  const L = layoutNow();
  const seen = L.flatMap((c, i) => (laid().gone.has(i) ? [] : c.items.map((it) => it.k))).filter((x) => x !== k);
  const base = without(L, k);
  const kept = leftAt.get(k);
  // a figure that never stood comes in after the last column on the page, before any that gave way; a program that
  // stands alone comes in beside the body's prose, at its left, the side that gives way last
  const shown = layRow(base).cols;
  const end = shown.length ? shown[shown.length - 1].c + 1 : base.length;
  const fresh: Zone = isAlone(k) && whereIs("prose", base) ? { kind: "beside", target: "prose", after: false } : { kind: "col", at: end };
  const zone: Zone = kept && whereIs(kept.near, base) ? kept.zone : fresh;
  let next = dropped(base, k, zone);
  if (next === base) next = dropped(base, k, { kind: "col", at: base.length });
  const at = whereIs(k, next);
  if (at && kept?.w && next[at.c].items.length === 1) next[at.c] = { ...next[at.c], w: kept.w };
  const r = layRow(next);
  const visible = (x: string) => !r.gone.has(whereIs(x, next)!.c);
  if (visible(k) && seen.every(visible)) return next;
  // the settings hold the way back from laying by hand, so they always come in: at the prose's left, where they give way
  // last, the columns further out going out of sight as they do when the page narrows
  if (k !== "settings" || !whereIs("prose", base)) return null;
  const beside = dropped(base, k, { kind: "beside", target: "prose", after: false });
  return !layRow(beside).gone.has(whereIs(k, beside)!.c) ? beside : null;
}

/**
 * Closes a program that can be seen, or adds one that cannot, the others that can be resized shrinking to make room.
 * Where there is no room for it, nothing changes: a press is the intent to add, never to swap one program for another.
 */
function pressProgram(k: string): void {
  if (!byHand()) return pressFixed(k);
  const L = layoutNow();
  if (shownNow(k)) {
    if (L.reduce((n, c) => n + c.items.length, 0) <= 1) return;
    remember(k);
    settings.layout = without(L, k);
  } else {
    const next = added(k);
    if (!next) {
      const b = ui.strips.querySelector<HTMLElement>(`.dock [data-program="${cssEsc(k)}"]`);
      b?.classList.remove("refused");
      void b?.offsetWidth;
      b?.classList.add("refused");
      return;
    }
    settings.layout = next;
  }
  saveSettings();
  drawAll();
}

/** Opens or closes the settings or the keys beside the fixed row, and shakes the icon where the row has no room for it. */
function pressFixed(k: string): void {
  if (!FIXED_PRESSED.has(k)) return;
  // a press on what is open but has given way asks for it, as one on what is closed does, and never closes it unseen
  const shown = shownNow(k);
  if (!shown && !roomFor(k)) {
    const b = ui.strips.querySelector<HTMLElement>(`.dock [data-program="${cssEsc(k)}"]`);
    b?.classList.remove("refused");
    void b?.offsetWidth;
    b?.classList.add("refused");
    return;
  }
  fixedOpen = shown ? fixedOpen.filter((x) => x !== k) : [...fixedOpen.filter((x) => x !== k), k];
  fixedNow = null;
  drawAll();
}

/** Whether a program that does not stand has room to come in: beside what stands by hand, or at the fixed row's end. */
const roomFor = (k: string): boolean => {
  if (byHand()) return added(k) !== null;
  const L = fixedLayout([...fixedOpen.filter((x) => x !== k), k]);
  const at = whereIs(k, L);
  return !!at && !layRow(L).gone.has(at.c);
};

/** What the dock says of a program: what it is, and what a press and a drag would do with it. */
function dockTip(k: string): string {
  const at = whereIs(k);
  const c = PROGRAM_KEYS[k];
  const name = PROGRAMS[k].name + (c ? ` (${chordName(c)})` : "");
  const room = !shownNow(k) && roomFor(k);
  if (!byHand()) return at ? `${name} — press to close it` : room ? `${name} — press to open it beside the page` : `${name} — no room for it beside the page at this width`;
  if (!at) return room ? `${name} — press to add it, or drag it where you want it` : `${name} — no room for it beside what stands — take something away, or narrow what stands, to add it`;
  if (laid().gone.has(at.c)) return `${name} — out of sight, with no room for it at this width${room ? " — press to bring it in" : ""}`;
  if (layoutNow().reduce((n, c) => n + c.items.length, 0) <= 1) return `${name} — the last program cannot be taken away`;
  return `${name} — press to take it away, or drag it where you want it`;
}

// ### 3.4.3 Layouts kept by number
//
// A reader keeps up to nine layouts, each how the page is laid and never where
// they stand in it, and lays one by its digit or from the overview the dock
// raises. The one in use is the page's own settings, so it has one home: its
// slot stands empty among the kept, and a layout is written into its slot only
// as the page leaves it. A card draws the page a layout lays, small, each
// program by its own drawing where it has one.

/** What a layout holds: the row, and each program's own settings, those in its head. Where the reader stands is in none. */
const HELD = ["layout", "gutters", "follow", "face", "trunk", "nodes", "mapFrom", "plate", "plateGrain", "shapeRoom", "treeRoom", "treeSprouts", "treeWhole", "treeLevels"] as const;
type Held = Pick<Settings, (typeof HELD)[number]>;
const SLOTS = 9;

const heldNow = (): Held => structuredClone(Object.fromEntries(HELD.map((k) => [k, settings[k]]))) as Held;
/** Only what a layout holds, of whatever was kept as one, so nothing of the page's own rides in with it. */
const heldOf = (h: Partial<Held>): Partial<Held> => structuredClone(Object.fromEntries(HELD.filter((k) => k in h).map((k) => [k, h[k]])));
/** Runs with the page's settings as a layout holds them, made whole, and puts the page's own back after. */
function withHeld<T>(h: Partial<Held>, fn: () => T): T {
  const was = heldNow();
  Object.assign(settings, heldOf(h));
  settleHeld();
  try {
    return fn();
  } finally {
    Object.assign(settings, was);
  }
}
/** Each slot's layout, the one in use as the page holds it now, and null where a slot stands empty. */
const slotsNow = (): (Held | null)[] => Array.from({ length: SLOTS }, (_, i) => (i === settings.slot ? heldNow() : (settings.layouts[i] ?? null)));

/** Lays the page as a slot holds, writing the one in use into the slot it leaves. */
function layIn(i: number): void {
  const next = settings.layouts[i];
  // a drag holds the row it began on, so the page is never laid again beneath one
  if (i === settings.slot || !next || drag) return;
  const layouts = settings.layouts.slice();
  layouts[settings.slot] = heldNow();
  layouts[i] = null;
  const laid = { nodes: settings.nodes, trunk: settings.trunk };
  Object.assign(settings, heldOf(next));
  settleHeld();
  // a map laid another way is another size, so each is fitted anew and the reader's place brought into it, as turning it from its head does
  const moved = (w: "body" | "history") => settings.nodes[w] !== laid.nodes[w] || settings.trunk[w] !== laid.trunk[w];
  if (moved("body")) onBody(() => ((state.fitted = null), (state.followed = null)));
  if (moved("history")) inGit(() => ((state.fitted = null), (state.followed = null)));
  settings.layouts = layouts;
  settings.slot = i;
  // where a program stood before it was taken away was in the layout left
  leftAt.clear();
  saveSettings();
  drawAll();
}

/** Adds a copy of the one in use in the first empty slot, and makes it the one in use. */
function addLayout(): void {
  const i = slotsNow().findIndex((h) => h === null);
  if (i < 0) return;
  const layouts = settings.layouts.slice();
  layouts[settings.slot] = heldNow();
  settings.layouts = layouts;
  settings.slot = i;
  saveSettings();
  drawOverview();
  drawChooser();
}

/** Takes a layout away, its slot left empty; taking the one in use lays the nearest kept, the lower first. The last stays. */
function dropLayout(i: number): void {
  const kept = slotsNow().flatMap((h, j) => (h && j !== i ? [j] : []));
  if (!kept.length) return;
  if (i === settings.slot) layIn(kept.sort((a, b) => Math.abs(a - i) - Math.abs(b - i) || a - b)[0]);
  settings.layouts = settings.layouts.map((h, j) => (j === i ? null : h));
  saveSettings();
  drawOverview();
}

/** Whether the overview of the layouts stands over the page. */
let overview = false;
/** Until when the clicks that follow a press letting the overview go are let go, since they land on the page beneath. */
let overviewQuiet = 0;
const raiseOverview = (on: boolean): void => void ((overview = on && !narrow()), drawOverview(), drawChooser());

/** The room an icon stands in on a card: the program's own, centred in the room it takes. */
const cardIcon = (k: string): string => `<div class="lmark">${programIcon(k)}</div>`;

/**
 * The prose as it stands now, in a box of a width: the briefs the body's lane shows, laid again at that width from where
 * the first of them stands, so the card reads the place the reader is at.
 */
function cardProse(W: number, H: number): string {
  const box = bodyWorld.ui.scroll;
  const top = box.getBoundingClientRect().top + under().top;
  const shown = all<HTMLElement>(":scope > .brief", bodyWorld.ui.lane).filter((el) => {
    const r = el.getBoundingClientRect();
    return r.bottom > top && r.top < top + H;
  });
  if (!shown.length) return "";
  const from = shown[0].getBoundingClientRect().top - top;
  const html = shown.map((el) => el.outerHTML).join("").replace(/\sid="[^"]*"/g, "");
  return `<div class="lane" style="width:${Math.round(W)}px;transform:translateY(${Math.round(from)}px)">${html}</div>`;
}

/** A program's box on a card, with what it is drawn as inside. */
const cardBox = (k: string, x: number, y: number, w: number, h: number, inner: string): string =>
  `<div class="lbox${inner.startsWith('<div class="lmark') ? " bare" : ""}" data-k="${esc(k)}" style="left:${Math.round(x)}px;top:${Math.round(y)}px;width:${Math.round(w)}px;height:${Math.round(h)}px">${inner}</div>`;

/** The page a layout lays, at the page's own size: each program in its box, the figures of a stack drawn once their room is known. */
function cardPage(h: Held, el: HTMLElement): void {
  // what a card draws is drawn as the layout holds it, and leaves the page's own drawing state as it found it
  // the row the page laid is set aside, since a figure asks it of the row the card lays
  const kept = { plate: plateDrawnAt, laid: laidNow };
  laidNow = null;
  fixedNow = null;
  try {
    withHeld(h, () => layCard(el));
  } finally {
    plateDrawnAt = kept.plate;
    laidNow = kept.laid;
  }
}

function layCard(el: HTMLElement): void {
  const H = ui.areas.clientHeight;
  const F = boxFrame(H);
  const s = settings;
  const stacks: { x: number; w: number; items: Item[] }[] = [];
  const html = layRow(settings.layout).cols.flatMap((col) => {
      const items = settings.layout[col.c].items;
      const k = aloneIn(settings.layout[col.c]);
      if (!k) {
        stacks.push({ x: col.x, w: col.w, items });
        return [];
      }
      if (k === "prose") {
        const f = proseIn(col.w, "body");
        return [cardBox(k, col.x + (f.sides[0] ? f.gutter + s.gap : 0), F.top, f.measure, F.height, cardProse(f.measure, F.height))];
      }
      if (k === "plate") return [cardBox(k, col.x, F.top, col.w, F.height, onBody(() => plateSvg(col.w, F.height, Infinity)))];
      return [cardBox(k, col.x, F.top, col.w, F.height, cardIcon(k))];
    });
  el.innerHTML = html.join("");
  // a stack lays as the page's does: those of fixed size take what they need, and the growing share what is left
  stacks.forEach((st) => {
    const W = Math.round(st.w);
    const fixed = (k: string) => (WIDGETS[k] as Figure).grow === false && PROGRAMS[k].world !== "history";
    const need = new Map<string, { html: string; h: number }>();
    st.items.filter((it) => fixed(it.k)).forEach((it) => {
      const probe = document.createElement("div");
      probe.className = "lbox";
      probe.style.width = `${W}px`;
      probe.innerHTML = onBody(() => (WIDGETS[it.k] as Figure).draw(W, F.height));
      el.append(probe);
      need.set(it.k, { html: probe.innerHTML, h: Math.min(F.height, probe.scrollHeight) });
      probe.remove();
    });
    const sized = st.items.map((it) => need.get(it.k)?.h ?? (PROGRAMS[it.k].world === "history" ? 96 : 0));
    const left = Math.max(0, F.height - sized.reduce((n, x) => n + x, 0) - (s.gap + HEADROOM) * (st.items.length - 1));
    const growing = st.items.filter((it, i) => !sized[i]);
    const total = growing.reduce((n, it) => n + (it.h ?? 1), 0);
    let y = F.top;
    st.items.forEach((it, i) => {
      const height = st.items.length === 1 && !need.has(it.k) ? F.height : sized[i] || (total ? (left * (it.h ?? 1)) / total : 0);
      const inner = need.get(it.k)?.html ?? (PROGRAMS[it.k].world === "history" ? cardIcon(it.k) : height >= FIGURE_FLOOR ? onBody(() => (WIDGETS[it.k] as Figure).draw(W, height)) : "");
      el.insertAdjacentHTML("beforeend", cardBox(it.k, st.x, y, st.w, height, inner));
      y += height + s.gap + HEADROOM;
    });
  });
}

/** What a card's cap shows: its slot's digit. */
const slotCap = (i: number): string => cap(KEY[String(i + 1)].glyph);

/**
 * The overview: the layouts as cards on a glass over the page, slot n at place n, three to a row once a third is shown,
 * the plus in the first empty slot. A card stands at the shape of the page, scaled to what the grid has room for.
 */
function drawOverview(): void {
  const el = document.getElementById("layouts")!;
  if (!overview || narrow()) {
    overview = false;
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const slots = slotsNow();
  const plus = slots.findIndex((h) => h === null);
  const last = Math.max(plus, slots.findLastIndex((h) => h !== null));
  const n = Math.min(3, last + 1);
  const rows = Math.ceil((last + 1) / n);
  const Wp = ui.areas.clientWidth;
  const Hp = ui.areas.clientHeight;
  const gap = 32;
  const room = { w: Wp - dockRoom() - 2 * 56, h: Hp - (dockSide() === "foot" ? FOOT + DOCK_FOOT : 0) - 2 * 56 - rows * 28 };
  const cw = Math.floor(Math.max(80, Math.min(360, (room.w - (n - 1) * gap) / n, ((room.h - (rows - 1) * gap) / rows) * (Wp / Hp))));
  const ch = Math.round((cw * Hp) / Wp);
  const many = slots.filter(Boolean).length > 1;
  const cell = (h: Held | null, i: number): string => {
    if (i > last) return "";
    if (i === plus)
      return `<div class="lslot"><button class="lcard lplus" data-addlayout style="width:${cw}px;height:${ch}px" data-tip="a copy of the layout in use, in slot ${i + 1}"><svg class="icon" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9"/></svg></button><span class="lfoot"></span></div>`;
    if (!h) return `<div class="lslot empty"></div>`;
    const on = i === settings.slot;
    const drop = many ? `<button class="ldrop" data-droplayout="${i}" data-tip="take layout ${i + 1} away">${icon("none")}</button>` : "";
    return (
      `<div class="lslot"><button class="lcard${on ? " on" : ""}" data-layin="${i}" style="width:${cw}px;height:${ch}px" data-tip="${on ? `layout ${i + 1}, in use` : `layout ${i + 1} — press, or ${i + 1}, to lay it`}">` +
      `<div class="lpage" data-page="${i}" style="width:${Wp}px;height:${Hp}px;transform:scale(${cw / Wp})"></div></button>${drop}<span class="lfoot">${slotCap(i)}</span></div>`
    );
  };
  el.hidden = false;
  el.innerHTML = `<div class="lgrid" style="grid-template-columns:repeat(${n},${cw}px);column-gap:${gap}px;row-gap:${gap - 8}px;margin-left:${dockRoom()}px">${slots.map(cell).join("")}</div>`;
  slots.forEach((h, i) => {
    const page = el.querySelector<HTMLElement>(`[data-page="${i}"]`);
    if (h && page) cardPage(h, page);
  });
}

// ## 3.5 The tree: the way down, line by line
//
// The way down laid line by line, in the language a canvas drawn as text draws
// in: the way from the root to the reading open, each step saying what stands
// beside it, and beneath the last step the reading open as the lane holds it.
// Folding in the tree is folding in the lane, one state; what is laid open
// beside the way is the tree's own and moves nothing in the lane.

/** The levels of the way laid whole in the tree, around the step that stands in them: the tree's own, and the page's only. */
const besideOpen = new Set<string>();
/**
 * The rows whose sprout was pressed, each standing its level in the tree in place of the figure, a level a press: the
 * tree's own, a look at what a row hides that moves nothing in the lane, closed again once the pointer leaves the tree
 * or the reading scrolls (widgets 2.5).
 */
const sproutOpen = new Set<string>();
/**
 * The way the tree's water ran to before the focus last moved, and when it moved: only the stretch newly reached flows,
 * and a tree drawn again while it flows takes it up where it was rather than starting it over.
 */
let treeFlow: { focus: string | null; before: Set<string>; at: number } = { focus: null, before: new Set(), at: 0 };
/**
 * What the water runs between in each level the way passes through, measured once the tree is laid: the row it
 * passes into and where that row's tick stands, and the row after it and where its tick stands. The water stands
 * between the two as far as the reading line has come through the first row's branch in the lane, so it moves with
 * the scroll as the shape's frame does, and nothing is laid again to move it.
 */
let waterPlan: { el: HTMLElement; a: string; from: number; next: string | null; to: number }[] = [];

function treeHtml(): string {
  const S = state.scope;
  const body = state === bodyWorld;
  const onWay = new Set(prefixesOf(state.focus));
  // the way to the focus fills as water runs through pipes, from the top down, and only what it newly reaches flows:
  // a step down the reading flows one level, and a move across the body flows from where the old way and the new part
  const way0 = prefixesOf(state.focus);
  if (treeFlow.focus !== state.focus) treeFlow = { focus: state.focus, before: new Set(treeFlow.focus === null ? [] : prefixesOf(treeFlow.focus)), at: performance.now() };
  const since = (performance.now() - treeFlow.at) / 1000;
  const fresh = since > 2 ? [] : way0.filter((a) => !treeFlow.before.has(a));
  const first = fresh.length ? depthOf(fresh[0]) : 0;
  const reading = (a: string): boolean => body && (a === "" || isCard(brief(a)));
  // a node is its row and what hangs beneath it; the tick into its row says what reaching it crosses, the hue of the
  // reading entered at a file's boundary, the branch's ink on the way to the focus, and the quiet line otherwise
  const node = (a: string, row: string, kids: string): string => {
    // the level the way runs down carries the water down its line, from its top to the row the way passes into
    const next = onWay.has(a) ? way0[depthOf(a) + 1] : undefined;
    const delay = (x: string): string => `--delay:${((depthOf(x) - first) * 0.16 - since).toFixed(3)}s`;
    const flow = next === undefined ? "" : `<i class="flow" data-of="${esc(a)}"${fresh.includes(next) ? ` style="${delay(next)}"` : ""}></i>`;
    const newly = a !== "" && fresh.includes(a);
    const cls = ["node", reading(a) && a !== "" ? "door" : "", onWay.has(a) ? "on" : "", newly ? "fresh" : ""].filter(Boolean).join(" ");
    return `<div class="${cls}" style="${hueVars(a)}${newly ? `;${delay(a)}` : ""}">${row}${kids ? `<div class="kids">${flow}${kids}</div>` : ""}</div>`;
  };
  // a level's numbers stand right-aligned in one column as wide as its widest, so "10." does not push its name past
  // the names of "9." and those above it
  const widest = new Map<string, number>();
  const num = (b: Brief, root: string): string => {
    const n = reading(b.address) ? "" : numberIn(b, root);
    if (!n) return "";
    const up = parentOf(b.address);
    if (!widest.has(up)) widest.set(up, Math.max(0, ...level(up).map((k) => (reading(k.address) ? 0 : numberIn(k, root).replace(/\./g, "").length))));
    const w = widest.get(up)!;
    const own = n.replace(/\./g, "").length;
    return `<span class="num"${w > own ? ` style="min-width:calc(${w}ch + ${n.length - own} * .32em)"` : ""}>${esc(n)}</span>`;
  };
  const cls = (a: string, ...more: string[]): string =>
    ["row", ...more, reading(a) ? "file" : "", isCard(brief(a)) ? "card" : "", onWay.has(a) ? "on" : "", a === state.focus ? "here" : ""].filter(Boolean).join(" ");
  const spacer = `<span class="mark leaf"></span>`;
  // a file's icon stands in the room a fold mark takes, where its line ends, since a file opens rather than folds:
  // standing after an empty mark, it stood a column clear of its tick, and its name a column further than its siblings'
  const lead = (b: Brief): string => (body && b.icon ? `<span class="ficon lead" aria-hidden="true">${b.icon}</span>` : spacer);
  // a row that hides levels draws beneath it the files it holds, as the cards do, under its name
  const sprout = (b: Brief, beside = false): string => {
    if (settings.treeSprouts !== "shown" || sproutOpen.has(b.address)) return "";
    const hides = beside || isCard(b) || (inLane(b.address) && foldOf(b.address) !== "whole");
    return hides && level(b.address).length ? `<div class="sprout">${filesHtml(b.address)}</div>` : "";
  };
  const stamp = (b: Brief): string => (isCard(b) && stampOf(b) ? `<span class="stamp">${esc(stampOf(b))}</span>` : "");
  // the way: a step above the reading open takes the lane out to it, and the reading open goes to its opening
  const way = prefixesOf(S);
  const stepRow = (a: string, i: number): string => {
    const b = brief(a)!;
    const takes = a === S ? `data-go="${esc(a)}"` : `data-scope="${esc(a)}"`;
    // the root is the body's own icon, or the ring of the whole wheel where it carries none
    const ring = body && a === "" ? `<span class="ring" aria-hidden="true">${b.icon ?? "<i></i>"}</span>` : lead(b);
    // what stands beside a step is counted in the level above it, and laying that level whole is pressed from the step
    const up = i > 0 ? way[i - 1] : null;
    const many = up !== null ? level(up).length - 1 : 0;
    const open = up !== null && besideOpen.has(up);
    const beside =
      up !== null && many > 0 && settings.treeWhole !== "whole"
        ? `<button class="beside${open ? " on" : ""}" data-beside="${esc(up)}" data-tip="${open ? "close the level back to the way" : `${many} more beside it in its level`}">${open ? "−" : `+${many}`}</button>`
        : "";
    return `<div class="${cls(a, "step", a === S ? "open" : "above")}" data-a="${esc(a)}" ${hued(a)}>${ring}${num(b, scopeFor(a))}<span class="name" ${takes}>${glyphHtml(b)}${esc(b.title)}</span>${a === S && body ? bearingHtml(a) : ""}${beside}</div>`;
  };
  // a sibling the way passed by: a row as any row of the outline, and pressing it goes there; a row whose sprout was
  // pressed stands its level beneath it as rows of the same kind, each with its own sprout, a level a press
  const sibling = (b: Brief): string =>
    node(
      b.address,
      `<div class="${cls(b.address, "sib")}" data-a="${esc(b.address)}" ${hued(b.address)}>${lead(b)}${num(b, scopeFor(b.address))}<span class="name" data-go="${esc(b.address)}">${glyphHtml(b)}${esc(b.title)}</span>${stamp(b)}</div>${sprout(b, true)}`,
      sprouted(b),
    );
  const sprouted = (b: Brief): string => (sproutOpen.has(b.address) ? level(b.address).map(sibling).join("") : "");
  // what a brief relates stands after its level as doors, no part of it: a row as any other, its file's icon where a
  // file is related, its name underlined in its own hue, the mark of a relation after it, and no sprout, since its
  // shape is its own tree's
  const doorsOf = (b: Brief): string =>
    relatedOf(b)
      .map((t) => `<div class="row related" data-go="${esc(t)}" data-tip="${esc(prefixesOf(t).slice(1).map((x) => brief(x)?.title ?? "").join(" › "))}" ${hued(t)}>${lead(brief(t)!)}<span class="name" data-go="${esc(t)}">${glyphHtml(brief(t))}${esc(brief(t)!.title)}</span>${RELATED_MARK}</div>`)
      .join("");
  // the reading open as the lane holds it, folds and all
  const outline = (b: Brief): string => {
    if (!inLane(b.address)) return "";
    const whole = foldOf(b.address) === "whole" && !isCard(b);
    // synced to the levels, a level whose briefs all stand folded is drawn as its figure rather than listed, so the
    // levels the lane has unfolded are seen alone
    const listed = whole && (settings.treeLevels !== "unfolded" || level(b.address).some((k) => !isCard(k) && foldOf(k.address) === "whole"));
    // a card opens rather than folds, so it carries no fold mark
    const row = `<div class="${cls(b.address)}" data-a="${esc(b.address)}" ${hued(b.address)}>${isCard(b) ? lead(b) : foldMark(b)}${num(b, S)}<span class="name" data-go="${esc(b.address)}">${glyphHtml(b)}${esc(b.title)}</span>${stamp(b)}</div>`;
    const kids = (listed ? level(b.address).map(outline).join("") : sprouted(b)) + (whole ? doorsOf(b) : "");
    return node(b.address, row + sprout(b, whole && !listed), kids);
  };
  const step = (i: number): string => {
    const a = way[i];
    const kids =
      i === way.length - 1
        ? level(S).map(outline).join("") + doorsOf(brief(S)!)
        : besideOpen.has(a) || settings.treeWhole === "whole"
          ? level(a)
              .map((k) => (k.address === way[i + 1] ? step(i + 1) : sibling(k)))
              .join("")
          : step(i + 1);
    return node(a, stepRow(a, i), kids);
  };
  return `<div class="tree${settings.treeRoom === "open" ? " open" : ""}">${step(0)}</div>`;
}

/** A block as a figure of the lane draws it: its kind, its height in lines of the lane, and its width as a share of the measure. */
type ABlock = { kind: "head" | "para" | "image" | "card"; lines: number; width: number };

// ## 3.7 Links: beside each link, its target; at the foot, what points here

/** What is told of a link's target: its title and the opening words of its face, or that it leads to the web, is owed, or leaves the body. */
function adjHtml(to: string, detail: string): string {
  const target = brief(to);
  if (target) return `<div class="adj" data-a="${esc(to)}" ${hued(to)}>${pathHtml(to)}<span class="name" data-go="${esc(to)}">${esc(target.title)}</span><span class="gloss">${esc(faceOf(target, fits().gutter))}</span></div>`;
  if (to === "web") return `<div class="adj dim"><span class="gloss">${esc(trim(detail || "the web", 40))}</span></div>`;
  if (to === "owed") return `<div class="adj dim"><span class="gloss">a brief not yet written</span></div>`;
  return `<div class="adj dim"><span class="gloss">outside the body: ${esc(trim(detail, 40))}</span></div>`;
}

/** Where a brief stands: the titles above it with a chevron between, whole, the root left out since it is the body. */
/** The briefs a brief relates by a quoted link, in the order they stand in its prose (practice 3.8). */
const relatedOf = (b: Brief): string[] => b.body.flatMap((t) => (t.type === "related" && t.to !== undefined && brief(t.to) ? [t.to] : []));

/** A file's icon, where it carries one, set before its name wherever it is named in a line (practice 8.7). */
const iconHtml = (b: Brief | undefined): string => (b?.icon ? `<span class="ficon" aria-hidden="true">${b.icon}</span>` : "");
/** A brief's icon, where its heading carries one, set at the head of its name wherever it is named, as an emoji would be (practice 8.8). */
const glyphHtml = (b: Brief | undefined): string => (b?.glyph ? `<span class="bicon" aria-hidden="true">${b.glyph}</span>` : "");

/**
 * The mark of a relation, a link out of the reading: an arrow up and away, after the name of what is related wherever it
 * is named, as a link that leaves a page is marked, so the name's own icon keeps its place before it.
 */
const RELATED_MARK = `<svg class="rel" viewBox="0 0 14 14" aria-hidden="true"><path d="M4.5 9.5 9.5 4.5M5.5 4.5h4v4"/></svg>`;

/** A card's title: the brief's icon and its name, and the mark of a relation after it where the card relates it. */
const titleHtml = (b: Brief, related: boolean): string => `${glyphHtml(b)}${esc(b.title)}${related ? RELATED_MARK : ""}`;

/**
 * What a card says beside its title: its file's stamp, or, where it relates a brief within a file, where that brief
 * lives, the file with its icon and the brief's number there, which is as much of the way as a press needs told.
 */
const besideTitle = (a: string, related: boolean, stamp: string): string => {
  const root = fileRootOf(a);
  if (!related || root === a) return stamp ? `<span class="stamp chrome">${esc(stamp)}</span>` : "";
  const file = brief(root);
  return `<span class="stamp card-where chrome">in ${iconHtml(file)}<span class="file">${esc(root === "" ? (state.body?.title ?? "") : (file?.title ?? ""))}</span> <span class="num">${esc(numberIn(brief(a)!, root))}</span></span>`;
};

function pathHtml(to: string): string {
  const titles = prefixesOf(to).slice(1, -1).map((a) => brief(a)?.title ?? "");
  return titles.length ? `<span class="path">${titles.map((t) => `<span>${esc(t)}</span>`).join(CHEVRON)}</span>` : "";
}

/** What a thing says of itself where it is chosen: where it stands, its title, its stamp, and what follows. */
const saidHtml = (path: string, title: string, stamp: string, rest: string): string =>
  `<div class="said">${pathHtml(path)}<h3>${esc(title)}</h3>${stamp ? `<span class="stamp chrome">${esc(stamp)}</span>` : ""}${rest}</div>`;

/** The opening words of a brief's face, cut shorter where the gutter has been given less room to read them in. */
const faceOf = (b: Brief, room = GUTTER.want): string => trim(textOf([blocksOf(b).find((t) => t.type === "paragraph") ?? { type: "space" }]), room < 170 ? 56 : 90);

/** What points at a brief, told at its foot. */
function footHtml(b: Brief): string {
  const refs = Array.from(state.index!.backlinks.get(b.address) ?? [], (r) => brief(r)).filter((x): x is Brief => !!x);
  return refs.length ? `<div class="adj foot"><span class="gloss">pointed at by</span>${refs.map((r) => `<span class="name" data-a="${esc(r.address)}" data-go="${esc(r.address)}" ${hued(r.address)}>${esc(r.title)}</span>`).join("")}</div>` : "";
}

function linkAdjuncts(b: Brief, article: HTMLElement): { at: HTMLElement | null; html: string }[] {
  const beside = all<HTMLElement>("a[data-link]", article).map((a) => ({ at: a, html: adjHtml(a.dataset.link!, a.dataset.link === "web" ? (a as HTMLAnchorElement).hostname : a.dataset.href ?? "") }));
  const foot = footHtml(b);
  return [...beside, ...(foot ? [{ at: null, html: foot }] : [])];
}

// ## 3.8 Settings: a row of meters

type Knob = { key: "zoom" | "ratio" | "leading" | "gap" | "dim" | "fade" | "tint" | "heads" | "figure" | "speed"; name: string; min: number; max: number; step: number; glyph: string };
const KNOBS: Knob[] = [
  { key: "zoom", name: "zoom", min: 0.75, max: 1.6, step: 0.05, glyph: `<path d="M8 4v8M4 8h8"/>` },
  { key: "ratio", name: "heading ratio", min: 1, max: 1.6, step: 0.02, glyph: `<path d="M3 12h10M4.5 8.5h7M6 5h4"/>` },
  { key: "heads", name: "heading hue", min: 0, max: 1, step: 0.05, glyph: `<path d="M4 4h8M8 4v8"/><circle cx="12.5" cy="12" r="1.2" fill="currentColor"/>` },
  { key: "leading", name: "line height", min: 1.2, max: 2.2, step: 0.05, glyph: `<path d="M6 4h7M6 8h7M6 12h7M3 4v8"/>` },
  { key: "gap", name: "gap between areas", min: 8, max: 64, step: 2, glyph: `<path d="M3 4v8M13 4v8M6 8h4"/>` },
  { key: "dim", name: "dim the rest", min: 0, max: 0.8, step: 0.05, glyph: `<circle cx="8" cy="8" r="5"/><path d="M8 3a5 5 0 0 1 0 10z" fill="currentColor"/>` },
  { key: "tint", name: "ground hue", min: 0, max: 1, step: 0.05, glyph: `<rect x="3" y="3" width="10" height="10" rx="2"/><path d="M3 9.5 9.5 3M6.5 13 13 6.5"/>` },
  { key: "figure", name: "file figures", min: 2, max: 9, step: 0.5, glyph: `<path d="M3 5h7M5 8h5M5 11h8M3 5v6"/>` },
  { key: "fade", name: "fade at the edges", min: 0, max: 20, step: 1, glyph: `<path d="M8 3v10M4.5 6a4.5 4.5 0 0 0 0 4M11.5 6a4.5 4.5 0 0 1 0 4"/>` },
  { key: "speed", name: "reading speed, in words a minute", min: 100, max: 500, step: 10, glyph: `<path d="M8 4.5C6.5 3.5 4.5 3.2 2.5 3.5V12c2-.3 4 0 5.5 1 1.5-1 3.5-1.3 5.5-1V3.5c-2-.3-4 0-5.5 1zM8 4.5V13"/>` },
];

/** A knob's value as it reads: the gap in pixels, the fade as a share of the height, the rest to two places. */
const knobText = (k: Knob, v: number): string =>
  k.key === "gap" || k.key === "figure" ? `${k.key === "figure" ? v : Math.round(v)}px` : k.key === "fade" ? `${Math.round(v)}%` : k.key === "speed" ? `${Math.round(v)} wpm` : v.toFixed(2);

/** An arc of a meter: 270 degrees from the lower left, clockwise, a fraction `t` of the way. */
function meterArc(t: number, r: number): string {
  const a0 = (135 * Math.PI) / 180;
  const a1 = a0 + t * 1.5 * Math.PI;
  const P = (a: number) => `${(20 + r * Math.cos(a)).toFixed(2)} ${(20 + r * Math.sin(a)).toFixed(2)}`;
  return `M ${P(a0)} A ${r} ${r} 0 ${t * 270 > 180 ? 1 : 0} 1 ${P(a1)}`;
}

/**
 * What a setting cannot change where the lane stands alone: the measure, which the width already sets; the canvas's
 * greatest width, since it takes the page whole; and the flick, which reads a
 * wheel no finger sends. They are not drawn, rather than drawn and idle.
 */
const IDLE_NARROW = new Set(["flick", "room", "dock"]);
/**
 * What a fixed page offers among the settings: what any reader sets, the size, the lines, the face and the theme, and
 * the switch that brings the rest. Everything else is finer tuning, offered once the page is laid by hand, and
 * holds its value meanwhile (handed.md).
 */
const READER_SETTINGS = new Set(["zoom", "leading", "prose", "theme", "arrange"]);
const shownHere = (key: string): boolean =>
  !(narrow() && IDLE_NARROW.has(key)) && (key !== "git" || (byHand() && historyHere())) && (byHand() || READER_SETTINGS.has(key));

/**
 * The settings that are the whole page's, in groups by what they change, each group its meters first and its switches
 * after: the type, the colour, the page and the body. What one program or one part of the page holds is pressed where
 * it stands, in its head, on the way down or on the dock, and is not among these.
 */
const GROUPS: { name: string; knobs: Knob["key"][]; switches: Switch["key"][] }[] = [
  // what turns on the page laid by hand stands first, since it is what a reader looks for once the fixed page is too little
  { name: "more", knobs: [], switches: ["arrange", "git"] },
  { name: "type", knobs: ["zoom", "ratio", "leading"], switches: ["headings", "prose"] },
  { name: "colour", knobs: ["heads", "tint"], switches: ["theme", "colour", "colourFrom"] },
  { name: "page", knobs: ["gap", "dim", "fade", "figure"], switches: ["room"] },
  { name: "the body", knobs: ["speed"], switches: ["weight"] },
];

/** A meter's word beneath it, one word that fits its column; its full name is its tip. */
const KNOB_WORD: Record<Knob["key"], string> = { zoom: "zoom", ratio: "ratio", leading: "lines", heads: "headings", tint: "ground", gap: "gap", dim: "dim", fade: "fade", figure: "figures", speed: "reading" };

function settingsHtml(): string {
  const s = settings;
  // a meter names itself beneath, and while it is pointed at or turned its value stands there in its name's place
  const knob = (k: Knob) => {
    const t = clamp((s[k.key] - k.min) / (k.max - k.min), 0, 1);
    return (
      `<div class="knob" data-knob="${k.key}" title="${k.name}" tabindex="0" role="slider" aria-label="${k.name}" aria-valuemin="${k.min}" aria-valuemax="${k.max}" aria-valuenow="${s[k.key]}">` +
      `<svg viewBox="0 0 40 40"><path class="track" d="${meterArc(1, 15)}"/><path class="value" d="${meterArc(Math.max(t, 0.002), 15)}"/><g class="glyph" transform="translate(12 12)">${k.glyph}</g></svg>` +
      `<span class="said"><span class="n">${KNOB_WORD[k.key]}</span><span class="v">${knobText(k, s[k.key])}</span></span></div>`
    );
  };
  // a switch's name stands over its values, which keep each whole, so a narrow wing wraps a value and never a word of it
  const row = (w: Switch) =>
    `<div class="switch"><span class="name">${w.name}</span><span class="values">${w.values
      .map((v, i) => `<button class="pick${s[w.key] === v ? " on" : ""}" data-set="${w.key}" data-value="${v}">${w.labels?.[i] ?? v}</button>`)
      .join("")}</span></div>`;
  const groups = GROUPS.map((g) => {
    const ks = g.knobs.map((key) => KNOBS.find((k) => k.key === key)!).filter((k) => shownHere(k.key));
    const ws = g.switches.map((key) => SWITCHES.find((w) => w.key === key)!).filter((w) => shownHere(w.key));
    if (!ks.length && !ws.length) return "";
    return `<section class="group"><h4 class="chrome">${g.name}</h4>${ks.length ? `<div class="knobs">${ks.map(knob).join("")}</div>` : ""}${ws.length ? `<div class="switches chrome">${ws.map(row).join("")}</div>` : ""}</section>`;
  });
  return `<div class="settings">${groups.join("")}</div>`;
}

/** The switches beneath the meters: a setting with a few named values, a row apiece. */
type Switch = { key: "flick" | "theme" | "headings" | "prose" | "line" | "weight" | "tree" | "room" | "dock" | "git" | "arrange" | "colour" | "colourFrom" | "crumb"; name: string; values: (string | number)[]; labels?: string[] };
const SWITCHES: Switch[] = [
  { key: "theme", name: "theme", values: THEMES },
  { key: "headings", name: "headings", values: FACES },
  { key: "prose", name: "prose", values: FACES },
  { key: "line", name: "reading line", values: ["middle", "ends"] },
  { key: "weight", name: "weight", values: ["cost", "experience"] },
  { key: "colour", name: "colour", values: ["brief", "file"], labels: ["every brief", "files"] },
  { key: "colourFrom", name: "colour from", values: ["root", "scope"], labels: ["the root", "the scope, a trial"] },
  { key: "crumb", name: "the way down", values: ["brief", "file"], labels: ["every brief", "files"] },
  { key: "tree", name: "nesting", values: ["spine", "thread"] },
  { key: "flick", name: "flick", values: [1, 0], labels: ["on", "off"] },
  { key: "room", name: "room left over", values: ["spread", "centred"] },
  { key: "dock", name: "the dock", values: ["foot", "left"] },
  { key: "git", name: "git's history", values: ["off", "on"] },
  { key: "arrange", name: "the canvas, the plate, layouts and moving programs", values: ["fixed", "hand"], labels: ["off", "on"] },
];

/** Turns one meter to its setting's value in place, so a drag never redraws the figure under the pointer. */
function drawMeter(el: HTMLElement): void {
  const k = KNOBS.find((k) => k.key === el.dataset.knob)!;
  const v = settings[k.key];
  const t = clamp((v - k.min) / (k.max - k.min), 0, 1);
  const shown = knobText(k, v);
  el.querySelector(".value")?.setAttribute("d", meterArc(Math.max(t, 0.002), 15));
  el.setAttribute("aria-valuenow", String(v));
  const told = el.querySelector(".said .v");
  if (told) told.textContent = shown;
}

/**
 * Where the settings are kept. Every page opened from disk shares one store, so an export keeps its own under its
 * place on disk, and opens on its own defaults rather than on whatever another page was set to (handed.md).
 */
const settingsKey = (): string => (PAGE.history ? "surface.settings" : `surface.settings:${location.pathname}`);
function loadSettings(): void {
  let saved: Record<string, unknown> | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(settingsKey()) ?? "null");
    // only what a setting is now is kept, so a name the page no longer knows is let go
    if (saved) settings = { ...DEFAULTS, ...Object.fromEntries(Object.entries(saved).filter(([k]) => k in DEFAULTS)) } as Settings;
  } catch {}
  // the page may have set its own default after the settings were first copied, so a reader who set none follows it
  if (!saved || !("arrange" in saved)) settings.arrange = DEFAULTS.arrange;
  else arrangeChosen = true;
  const widths = (settings.fixedWidths ?? {}) as Record<string, unknown>;
  settings.fixedWidths = Object.fromEntries(Object.entries(widths).filter((e): e is [string, number] => typeof e[1] === "number" && e[1] > 0));
  if (settings.git !== "on") settings.git = "off";
  const alone = (settings.alone ?? {}) as Partial<Settings["alone"]>;
  settings.alone = {
    pane: alone.pane === "canvas" ? "canvas" : "lane",
    rail: alone.rail === "left" || alone.rail === "right" || alone.rail === null ? alone.rail : DEFAULTS.alone.rail,
  };
  // a setting a switch turns holds one of the values the switch offers, and anything else is its default
  SWITCHES.forEach((w) => w.values.includes(settings[w.key]) || ((settings as Record<string, unknown>)[w.key] = DEFAULTS[w.key]));
  settleHeld();
  settings.slot = Number.isInteger(settings.slot) && settings.slot >= 0 && settings.slot < SLOTS ? settings.slot : 0;
  const kept = Array.isArray(settings.layouts) ? settings.layouts : [];
  settings.layouts = Array.from({ length: SLOTS }, (_, i) => (i !== settings.slot && kept[i] && typeof kept[i] === "object" ? withHeld(kept[i]!, heldNow) : null));
}

/** Makes what a layout holds whole, each value one its setting offers and anything else its default. */
function settleHeld(): void {
  settings.layout = offeredLayout(keptLayout(settings.layout));
  settings.gutters = keptGutters(settings.gutters);
  if (settings.face !== "hidden") settings.face = "shown";
  const runs = (x: unknown, d: "down" | "across") => (x === "down" || x === "across" ? x : d);
  const trunk = (settings.trunk ?? {}) as Partial<Settings["trunk"]>;
  settings.trunk = { body: runs(trunk.body, DEFAULTS.trunk.body), history: runs(trunk.history, DEFAULTS.trunk.history) };
  const as = (x: unknown) => (x === "text" ? "text" : "boxes");
  const nodes = (settings.nodes ?? {}) as Partial<Settings["nodes"]>;
  settings.nodes = { body: as(nodes.body), history: as(nodes.history) };
  const from = (x: unknown) => (x === "scope" ? "scope" : "whole");
  const mapFrom = (settings.mapFrom ?? {}) as Partial<Settings["mapFrom"]>;
  settings.mapFrom = { body: from(mapFrom.body), history: from(mapFrom.history) };
  const follow = (settings.follow ?? {}) as Partial<Settings["follow"]>;
  settings.follow = { body: follow.body !== false, history: follow.history !== false };
  if (settings.plate !== "scope") settings.plate = "whole";
  if (settings.plateGrain !== "file") settings.plateGrain = "brief";
  if (settings.treeRoom !== "open") settings.treeRoom = "dense";
  if (settings.shapeRoom !== "wide") settings.shapeRoom = "narrow";
  if (settings.treeSprouts !== "hidden") settings.treeSprouts = "shown";
  if (settings.treeWhole !== "whole") settings.treeWhole = "way";
  if (settings.treeLevels !== "unfolded") settings.treeLevels = "all";
}
/**
 * Only what the reader has actually set is kept, which is what they differ from the defaults in. A reader who never
 * turned a meter then follows the default when it changes, rather than being pinned for good to the value it had the
 * first time they pressed anything at all.
 */
const saveSettings = (): void =>
  void localStorage.setItem(
    settingsKey(),
    JSON.stringify(
      Object.fromEntries(Object.entries(settings).filter(([k, v]) => (k === "arrange" && arrangeChosen) || JSON.stringify(v) !== JSON.stringify(DEFAULTS[k as keyof Settings]))),
    ),
  );
/**
 * Whether the reader has chosen how the page is laid. Their choice is kept even where it is the page's own default,
 * since an export sets that default, and a reader who turned arranging off must find it off in the next one too.
 */
let arrangeChosen = false;

// ### 3.8.1 The keys: every act and what fires it
//
// Most acts stand as a badge where their object stands, and a few have no
// object on the page: the arrows that move the reading are the keys of a
// cursor. So one figure holds the whole table, grouped by what each act works
// on, drawn from the same entries, and every badge there is pressable and tells
// the rest on hover. It answers for the focus, so what the space bar would do
// now is what it says.

const KEY_GROUPS: { of: string; acts: string[]; tight?: boolean; marked?: boolean }[] = [
  { of: "the brief", acts: ["unfold", "foldUp", "scope"] },
  { of: "the scope", acts: ["deeper", "shallower", "unfoldAll", "foldAll", "out"] },
  { of: "the reading", acts: ["previous", "next", "previousLevel", "nextLevel", "above", "beneath"] },
  { of: "the map", acts: ["wayHere", "onlyHere"] },
  { of: "the lane", acts: ["undo", "redo"] },
  { of: "the programs", acts: DOCK.flat().map((k) => `program-${k}`), marked: true },
  { of: "the layouts", acts: Array.from({ length: 9 }, (_, i) => `layout${i + 1}`), tight: true },
];

// a fixed page lists only what acts on it: the letters it presses, and no layouts at all
const keysHtml = (): string =>
  `<div class="keys">${KEY_GROUPS.filter((g) => g.of !== "the layouts" || (byHand() && !narrow())).map((g) => `<div class="group"><span class="of chrome dim">${esc(g.of)}</span>${g.tight ? `<span class="row">${g.acts.map((id) => badgeHtml(id, undefined, true)).join("")}</span>` : g.acts.filter((id) => !id.startsWith("program-") || (narrow() ? FIXED_PRESSED.has(id.slice(8)) : pressable(id.slice(8)))).map((id) => badgeHtml(id, undefined, false, g.marked)).join("")}</div>`).join("")}</div>`;

// ## 3.9 The shape: the lane as laid
//
// Each brief in the lane as its blocks, a paragraph a block as tall as it is
// drawn, shifted right by the brief's depth, with the viewport drawn over it.
// Dragging scrubs; pressing goes.

const SHAPE = { indent: 9, bar: 46, pad: 6, tail: 30, inset: 4, railIndent: 5, railBar: 28 };

/** How wide a block of the shape stands: half what it stood at while it carried marks beside it, or that wide again where its head says so. */
const shapeBar = (): number => (settings.shapeRoom === "wide" ? SHAPE.bar : Math.round(SHAPE.bar / 2));

/**
 * The width the shape stands in: as far right as it draws, its rows at their depths and a block's width, so it takes no
 * room it leaves bare. Before the lane is laid, its deepest possible row.
 */
function shapeWidth(): number {
  const rows = all<HTMLElement>(".brief", ui.lane);
  const deepest = rows.length && state.index ? Math.max(0, ...rows.map((el) => depthIn(el.dataset.a!))) : (state.index?.depth ?? 0);
  return Math.ceil(SHAPE.pad * 2 + deepest * SHAPE.indent + shapeBar());
}
/**
 * The rail: where the lane stands alone the shape keeps standing beside it, narrow, since it does not need much width
 * to make itself clear. What it gives up at that width is the room for its marks and its tail, so it is its rows and
 * nothing else; and the lane gives it its room, taking the edge's space for it.
 */
const RAIL = { least: 72, most: 110, lane: 200 };
const railWidth = (): number => clamp(SHAPE.pad * 2 + 4 + (state.index?.depth ?? 0) * SHAPE.railIndent + SHAPE.railBar, RAIL.least, RAIL.most);
/** Whether the shape stands as the rail now, which is what takes its marks away. */
const onRail = (): boolean => fits().rail > 0;

/** One block drawn small: a heading a short bar, a paragraph a filled block, an image a frame, so no figure passes an image off as prose. */
const blockRect = (kind: ABlock["kind"], x: number, y: number, w: number, h: number, attrs = ""): string =>
  kind === "image" || kind === "card"
    ? `<rect class="${kind}"${attrs ? ` ${attrs}` : ""} x="${(x + 0.5).toFixed(1)}" y="${(y + 0.5).toFixed(1)}" width="${Math.max(1, w - 1)}" height="${Math.max(1, h - 1).toFixed(1)}" rx="1.5"/>`
    : `<rect class="${kind}" x="${x}" y="${y.toFixed(1)}" width="${w}" height="${h.toFixed(1)}" rx="1"/>`;

/** The lane's briefs and their blocks as laid, in the scroll box's own coordinates; an image's width is its share of the lane's. */
function laidBlocks(): { a: string; top: number; height: number; blocks: { top: number; height: number; kind: ABlock["kind"]; width: number; left?: number; card?: string }[] }[] {
  const c = ui.content.getBoundingClientRect().top;
  return all<HTMLElement>(".brief", ui.lane).map((el) => {
    const r = el.getBoundingClientRect();
    // a figure is two blocks, the image as a frame at its own width and the caption beneath it as text
    const blocks = all<HTMLElement>(":scope > *:not(.surface):not(.act), :scope > .surface > *:not(.act)", el).flatMap((b) => {
      const at = (x: Element, kind: ABlock["kind"], width = 1) => {
        const xr = x.getBoundingClientRect();
        return { top: xr.top - c, height: xr.height, kind, width };
      };
      // a card is the reading on the other side, so it is drawn in that reading's hue and not the brief's that raises it
      if (b.classList.contains("card")) return [{ ...at(b, "card"), card: (b as HTMLElement).dataset.card }];
      // a run of tiles is each of its cards, those of a row standing side by side at one height
      // a run of tiles is drawn as the grid it is: each tile at its place across the row and its share of the width
      if (b.classList.contains("tiles")) {
        const g = b.getBoundingClientRect();
        return all<HTMLElement>(":scope > .card", b).map((t) => {
          const tr = t.getBoundingClientRect();
          return { ...at(t, "card"), left: (tr.left - g.left) / g.width, width: tr.width / g.width, card: t.dataset.card ?? t.dataset.related };
        });
      }
      if (b.tagName !== "FIGURE") return [at(b, b.tagName === "H1" || b.tagName === "H2" ? "head" : "para")];
      const img = b.querySelector("img, svg");
      const caption = b.querySelector("figcaption");
      return [img ? at(img, "image", Math.min(1, img.getBoundingClientRect().width / r.width) || 1) : at(b.firstElementChild ?? b, "para"), ...(caption ? [at(caption, "para")] : [])];
    });
    return { a: el.dataset.a!, top: r.top - c, height: r.height, blocks };
  });
}

function shapeSvg(W: number, H: number): string {
  const box = ui.scroll;
  const laid = laidBlocks();
  const total = Math.max(1, box.scrollHeight);
  const k = (H - 8) / total;
  // a finger cannot find a row six pixels tall, so the rail takes no presses under one and answers a scrub instead
  const rail = onRail();
  const bar = rail ? SHAPE.railBar : shapeBar();
  // the shape stands in its own width, never a wider figure's beside it in the same column
  const w = Math.min(W, shapeWidth());
  const cells = laid.map((l) => {
    // the rail nests a step tighter than a column does, so a level six deep still leaves a row room
    const depth = depthIn(l.a);
    const x = SHAPE.pad + depth * (rail ? SHAPE.railIndent : SHAPE.indent);
    const bars = l.blocks
      .map((b) => blockRect(b.kind, x + Math.round(bar * (b.left ?? 0)), 4 + b.top * k, b.kind === "head" ? Math.round(bar * 0.6) : Math.max(b.left === undefined ? 4 : 2, Math.round(bar * b.width) - (b.left === undefined ? 0 : 1)), Math.max(1.2, b.height * k - 1), b.card ? `data-a="${esc(b.card)}" ${hued(b.card)}` : ""))
      .join("");
    const top = (4 + l.top * k).toFixed(1);
    const height = Math.max(1, l.height * k).toFixed(1);
    return (
      `<g class="cell${l.a === state.focus ? " here" : ""}" data-a="${esc(l.a)}" ${hued(l.a)}>` +
      (rail && touch ? "" : `<rect class="hit" data-press="go" x="${x - 3}" y="${top}" width="${bar + 5}" height="${height}"/>`) +
      `${bars}</g>`
    );
  });
  // the band stands half the rail's own inset clear of its rows, and the same clear of its edge, so it is not pressed
  // against the side of the page on one side and floating on the other
  const bx = rail ? SHAPE.pad / 2 : 0;
  return `<svg class="fig shape" data-k="${k}" width="${w}" height="${H}" viewBox="0 0 ${w} ${H}">${cells.join("")}<rect class="cursor" x="${bx}" y="${(4 + box.scrollTop * k).toFixed(1)}" width="${w - 2 * bx}" height="${(box.clientHeight * k).toFixed(1)}" rx="4"/></svg>`;
}

function drawShapeCursor(): void {
  all<SVGSVGElement>("svg.shape", ui.areas).forEach((svg) => {
    const k = Number(svg.dataset.k);
    svg.querySelector<SVGRectElement>(".cursor")!.setAttribute("y", (4 + ui.scroll.scrollTop * k).toFixed(1));
  });
}

// ## 3.10 The plate: the body, as droplets
//
// The plate is an agar plate, and the holarchy comes first on it: the root at the
// centre and every other cell standing on its parent's outer edge, so the way from
// the root to any cell is a run of cells edge to edge. A cell is given its share
// of its parent's edge by how many cells stand beneath it, and reaches out to the
// next ring, or to the rim where nothing stands beneath it, so the plate is filled
// and a cell stretches rather than shrinks. Each ring is as thick as its cells are
// wide, so they stand as droplets rather than slivers, and the room between two
// cells is their kinship's: a hairline within a file, more between files, most
// between branches. Where a cell per brief would be drawn too thin to see, the
// plate is drawn a cell per file. It is laid once for each body, still, with
// nothing random in it.

/**
 * kin, file and apart: px between cells of one file, of two files, and of two branches; hub: the root's radius, as a
 * share of the plate's; least: how many px across the middling cell must be for the plate to stand a cell per brief;
 * reach: how many rings past its own a cell with nothing beneath it may stretch; share: how far a ring's area follows
 * how many cells it holds, from rings of even area at none to an even area per cell at one
 */
const PLATE = { kin: 0.8, file: 2.2, apart: 3.5, hub: 0.12, least: 3, reach: 0, share: 1 };

/** The largest extent the plate is drawn at, across or down. */
const PLATE_SIDE = 260;

/** What a cell of the plate is: a brief, or a file. */
type Grain = "brief" | "file";

/**
 * A cell, in the plate's own measure with the rim at one: an annular sector, and the px kept clear at each of its
 * sides, before its first angle, after its last, inside toward its parent and outside toward its level.
 */
type Cell = { a: string; r0: number; r1: number; a0: number; a1: number; before: number; after: number; inside: number; outside: number; label: string };

/** Whether a brief is a cell at a grain: every brief, or the root and each file's own brief. */
const isCell = (b: Brief, grain: Grain): boolean => grain === "brief" || b.address === "" || isCard(b);

/** The brief the plate stands on: the body's root, or where the reader is scoped where the plate is set to the scope. */
const plateRoot = (): string => (settings.plate === "scope" && brief(state.scope) ? state.scope : "");

/** The cells standing directly on a cell: its level, or at the grain of files the nearest files beneath it. */
const cellsOn = (a: string, grain: Grain): Brief[] => level(a).flatMap((k) => (isCell(k, grain) ? [k] : cellsOn(k.address, grain)));

/** The middle of a row of numbers. */
const middling = (xs: number[]): number => [...xs].sort((x, y) => x - y)[xs.length >> 1] ?? 0;

/** Lays the cells beneath a root at a grain: each parent's edge shared by how many stand beneath, and each ring's area by how many it holds. */
function layPlate(grain: Grain, top: string): Cell[] {
  const count = new Map<string, number>();
  const many = (a: string): number => {
    if (!count.has(a)) count.set(a, 1 + cellsOn(a, grain).reduce((n, k) => n + many(k.address), 0));
    return count.get(a)!;
  };
  const spans: { b: Brief; d: number; a0: number; a1: number; leaf: boolean; before: number; after: number; inside: number }[] = [];
  const share = (up: Brief, a0: number, a1: number, d: number, before: number, after: number): void => {
    const kids = cellsOn(up.address, grain);
    const total = kids.reduce((n, k) => n + many(k.address), 0);
    // the room between two cells is their kinship's, and at the ends of a level it is whatever bounds the parent
    const between = (x: Brief, y: Brief) => (up.address === top ? PLATE.apart : x.file !== y.file ? PLATE.file : PLATE.kin);
    const starts = offsets(
      kids.map((k) => ((a1 - a0) * many(k.address)) / total),
      0,
    );
    kids.forEach((k, i) => {
      const s0 = a0 + starts[i];
      const s1 = i === kids.length - 1 ? a1 : a0 + starts[i + 1];
      const b0 = i > 0 ? between(kids[i - 1], k) : up.address === top ? PLATE.apart : before;
      const b1 = i < kids.length - 1 ? between(k, kids[i + 1]) : up.address === top ? PLATE.apart : after;
      spans.push({ b: k, d, a0: s0, a1: s1, leaf: cellsOn(k.address, grain).length === 0, before: b0, after: b1, inside: k.file !== up.file ? PLATE.file : PLATE.kin });
      share(k, s0, s1, d + 1, b0, b1);
    });
  };
  share(brief(top)!, -Math.PI / 2, 1.5 * Math.PI, 1, 0, 0);
  const D = Math.max(1, ...spans.map((s) => s.d));
  // each ring's area follows how many cells it holds, so a level of many is given the room it needs and a level of few
  // is not drawn as a band of wide slabs
  const held = Array.from({ length: D }, (_, i) => spans.filter((s) => s.d === i + 1).length ** PLATE.share);
  const all = held.reduce((x, y) => x + y, 0);
  const edges = [PLATE.hub, ...held.map((_, i) => Math.sqrt(PLATE.hub ** 2 + ((1 - PLATE.hub ** 2) * held.slice(0, i + 1).reduce((x, y) => x + y, 0)) / all))];
  const root: Cell = { a: top, r0: 0, r1: PLATE.hub, a0: 0, a1: 2 * Math.PI, before: 0, after: 0, inside: 0, outside: PLATE.kin, label: top === "" ? state.body!.title : brief(top)!.title };
  return [
    root,
    ...spans.map((s) => ({ a: s.b.address, r0: edges[s.d - 1], r1: edges[s.leaf ? Math.min(D, s.d + PLATE.reach) : s.d], a0: s.a0, a1: s.a1, before: s.before, after: s.after, inside: s.inside, outside: s.leaf && s.d + PLATE.reach >= D ? 0 : PLATE.kin, label: s.b.title })),
  ];
}

/** The cells of the plate at each grain, laid once for each index and root. */
let plateLaid: { index: Index; top: string; cells: Map<Grain, Cell[]> } | null = null;
const plateCells = (grain: Grain): Cell[] => {
  const top = plateRoot();
  if (plateLaid?.index !== state.index || plateLaid.top !== top) plateLaid = { index: state.index!, top, cells: new Map() };
  if (!plateLaid.cells.has(grain)) plateLaid.cells.set(grain, layPlate(grain, top));
  return plateLaid.cells.get(grain)!;
};

/** The measure that turns the plate's own into px on a plate of side `S`. */
const plateK = (S: number): number => (S / 2) * 0.98;

/** How many px across a cell is at its narrowest, on a plate of side `S`. */
const across = (c: Cell, S: number): number => plateK(S) * Math.min(c.r1 - c.r0, ((c.a1 - c.a0) * (c.r0 + c.r1)) / 2);

/** Whether a cell per brief can be seen on a plate of side `S`: the middling one is wide enough. */
const briefsFit = (S: number): boolean => middling(plateCells("brief").map((c) => across(c, S))) >= PLATE.least;
/** The grain a plate of side `S` is drawn at: a cell per file where the reader set it so or a cell per brief cannot be seen, else a cell per brief. */
const grainAt = (S: number): Grain => (settings.plateGrain === "file" || !briefsFit(S) ? "file" : "brief");
/** The side the plate was last drawn at, which says whether its head offers a cell per brief. */
let plateDrawnAt = 0;

/**
 * A cell as drawn: its sector with the room its kinship keeps cut from each side, then drawn a stroke smaller and given
 * the stroke back in its own colour, so its corners come out round. Where the room would leave nothing, it narrows, so
 * the least of cells is a sliver and never nothing.
 */
function cellPath(c: Cell, S: number): { d: string; round: number } {
  const k = plateK(S);
  const m = S / 2;
  const P = (r: number, a: number) => `${(m + r * Math.cos(a)).toFixed(2)} ${(m + r * Math.sin(a)).toFixed(2)}`;
  if (c.r0 === 0) return { d: `M ${P(c.r1 * k - c.outside / 2 - 1, 0)} A ${c.r1 * k - c.outside / 2 - 1} ${c.r1 * k - c.outside / 2 - 1} 0 1 1 ${P(c.r1 * k - c.outside / 2 - 1, Math.PI)} A ${c.r1 * k - c.outside / 2 - 1} ${c.r1 * k - c.outside / 2 - 1} 0 1 1 ${P(c.r1 * k - c.outside / 2 - 1, 0)} Z`, round: 1 };
  const R0 = c.r0 * k + c.inside / 2;
  const R1 = c.r1 * k - c.outside / 2;
  const mid = (R0 + R1) / 2;
  const wide = (c.a1 - c.a0) * mid;
  const fit = Math.min(1, Math.max(0, wide - 0.6) / Math.max(1e-6, (c.before + c.after) / 2));
  const before = (c.before / 2) * fit;
  const after = (c.after / 2) * fit;
  const round = Math.max(0.3, Math.min(2, (R1 - R0) / 2 - 0.2, (wide - before - after) / 2 - 0.2));
  const ri = R0 + round;
  const ro = R1 - round;
  const from = (r: number) => c.a0 + (before + round) / r;
  const to = (r: number) => Math.max(from(r), c.a1 - (after + round) / r);
  const large = (r: number) => (to(r) - from(r) > Math.PI ? 1 : 0);
  return {
    d: `M ${P(ri, from(ri))} A ${ri.toFixed(2)} ${ri.toFixed(2)} 0 ${large(ri)} 1 ${P(ri, to(ri))} L ${P(ro, to(ro))} A ${ro.toFixed(2)} ${ro.toFixed(2)} 0 ${large(ro)} 0 ${P(ro, from(ro))} Z`,
    round,
  };
}

/** How wide a slice and a cell must be for a cell to show its slice as a run: degrees of the wheel, and px along the cell. */
const RUN = { slice: 3, wide: 12, step: 2 };
let runs = 0;

/**
 * A cell wide enough shows its slice whole, as a run of colour across it: thin wedges from the middle, each a step of
 * the slice in its own hue, seen only through the cell's own outline, its round corners included.
 */
function runOf(c: Cell, d: string, round: number, S: number): string {
  const s = c.r0 === 0 ? undefined : sliceIn(state, c.a);
  if (!s || s.to - s.from < RUN.slice || (c.a1 - c.a0) * c.r1 * plateK(S) < RUN.wide) return "";
  const m = S / 2;
  const R = c.r1 * plateK(S) + 2;
  const P = (a: number) => `${(m + R * Math.cos(a)).toFixed(2)} ${(m + R * Math.sin(a)).toFixed(2)}`;
  const n = Math.max(2, Math.ceil((s.to - s.from) / RUN.step));
  const step = (c.a1 - c.a0) / n;
  // each wedge reaches a little into the next, so no seam of the ground shows between them
  const wedges = Array.from({ length: n }, (_, i) => {
    const h = (((s.from + ((s.to - s.from) * (i + 0.5)) / n) % 360) + 360) % 360;
    return `<path style="--h:${h.toFixed(1)}" d="M ${m} ${m} L ${P(c.a0 + i * step)} A ${R.toFixed(2)} ${R.toFixed(2)} 0 ${step * 1.1 > Math.PI ? 1 : 0} 1 ${P(c.a0 + (i + 1) * step + step * 0.1)} Z"/>`;
  }).join("");
  const id = `run${runs++}`;
  return `<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${S}" height="${S}"><path d="${d}" stroke-width="${(2 * round).toFixed(2)}" fill="#fff" stroke="#fff" stroke-linejoin="round"/></mask><g class="run" mask="url(#${id})">${wedges}</g>`;
}

/** The side of the square a plate is laid in for a room, no larger than `most`: a column's side, or in the dish the room itself. */
const plateScale = (W: number, H: number, most = PLATE_SIDE): number => Math.floor(Math.min(W, H, most));

/** The width the plate stands in. */
const plateWidth = (): number => PLATE_SIDE;

function plateSvg(W: number, H: number, most = PLATE_SIDE): string {
  const S = plateScale(W, H, most);
  plateDrawnAt = S;
  if (S < 80) return "";
  const k = plateK(S);
  const m = S / 2;
  const cells = plateCells(grainAt(S));
  const drawn = new Set(cells.map((c) => c.a));
  const onPath = new Set(prefixesOf(state.focus).filter((a) => drawn.has(a)));
  const top = plateRoot();
  const here = prefixesOf(state.focus).findLast((a) => drawn.has(a)) ?? top;
  // the way to what is pointed at is drawn as well as lit, so a plate drawn again while the pointer rests keeps it
  const trail = new Set(state.pointed === null ? [] : prefixesOf(state.pointed));
  const cls = (c: Cell) => `${c.a === top ? " centre" : ""}${onPath.has(c.a) ? " on" : ""}${c.a === here ? " here" : ""}${trail.has(c.a) ? " trail" : ""}${c.a === top || inLane(c.a) ? "" : " away"}`;
  const shapes = cells.map((c) => {
    const { d, round } = cellPath(c, S);
    const mid = ((c.r0 + c.r1) / 2) * k;
    const angle = (c.a0 + c.a1) / 2;
    const wide = c.r0 === 0 ? 2 * c.r1 * k : Math.min((c.a1 - c.a0) * mid, 2 * mid);
    const label = wide >= 40 && (c.r1 - c.r0) * k >= 14 ? `<text class="label" x="${(m + (c.r0 === 0 ? 0 : mid * Math.cos(angle))).toFixed(1)}" y="${(m + (c.r0 === 0 ? 0 : mid * Math.sin(angle))).toFixed(1)}" text-anchor="middle" dominant-baseline="middle">${esc(trim(c.label, Math.floor((wide - 8) / 5.6)))}</text>` : "";
    return `<g class="cell${cls(c)}" data-a="${esc(c.a)}" ${hued(c.a)}><path d="${d}" stroke-width="${(2 * round).toFixed(2)}"/>${runOf(c, d, round, S)}${label}</g>`;
  });
  return `<svg class="fig plate" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">${shapes.join("")}</svg>`;
}

/**
 * The dish: the plate at full size, as a program of its own, so a body too large for a column's plate is seen a cell
 * per brief. It stands clear of the way down at the top and the strip at the foot.
 */
function drawDish(): void {
  if (ui.dish.hidden || !state.body) return;
  if (inPast()) return void onBody(drawDish);
  // the plate fills its box: the way down stands above every head
  ui.dish.style.paddingTop = "0px";
  ui.dish.style.paddingBottom = "0px";
  setPlate(ui.dish, plateSvg(ui.dish.clientWidth, ui.dish.clientHeight, Infinity));
}

/**
 * Sets a plate drawn again where one stands. Where it lays the same cells as the one standing, only their marks are
 * taken over, so what changes with the focus, as a scroll moves it, changes in place and eases as a light does.
 */
function setPlate(el: HTMLElement, html: string): void {
  const was = el.querySelector<SVGSVGElement>(":scope > svg.plate");
  const t = document.createElement("template");
  t.innerHTML = html;
  const now = t.content.firstElementChild?.matches("svg.plate") ? (t.content.firstElementChild as SVGSVGElement) : null;
  const laid = (svg: SVGSVGElement): string => `${svg.getAttribute("viewBox")}\n${Array.from(svg.children, (g) => `${g.getAttribute("data-a")} ${g.firstElementChild?.getAttribute("d")}`).join("\n")}`;
  if (!was || !now || t.content.childNodes.length !== 1 || laid(was) !== laid(now)) return void (el.innerHTML = html);
  Array.from(now.children).forEach((g, i) => {
    const old = was.children[i];
    if (old.getAttribute("class") !== g.getAttribute("class")) old.setAttribute("class", g.getAttribute("class") ?? "");
    if (old.getAttribute("style") !== g.getAttribute("style")) old.setAttribute("style", g.getAttribute("style") ?? "");
  });
}

/** Pointing at a cell lights the way to it from the root, cell by cell, where the other figures light the one alone. */
function lightPlate(a: string | null): void {
  const way = new Set(a === null ? [] : prefixesOf(a));
  all<HTMLElement>("svg.plate .cell").forEach((el) => el.classList.toggle("trail", way.has(el.dataset.a!)));
}

// ## 3.11 The canvas: the path the reader has opened
//
// The canvas draws where the reader is and not the whole body: the root's
// column, and beside it the reading each opening led to. Down is the reading,
// one column per file, its own brief at the head and its headings beneath it as
// a tree; across is each opening, an edge from the row pressed to the head of
// what it names. A press selects a node and opens it, a press again reads it in
// the lane, and opening a sibling replaces the state.opened that stood to the right.
// The nodes are HTML laid out by the browser, one SVG behind them draws the
// nesting and the openings once the nodes are measured, and pan and zoom are one
// transform on the stage, kept in the browser like the lane.

type View = { x: number; y: number; k: number };

/**
 * Whether the reader has taken the map off the reading: the selection stands somewhere the prose is not, or they have
 * moved the view themselves. While the map is on the reading it follows it, so scrolling the prose moves the selection
 * and brings it into view; gone astray it stays exactly where they left it, and a scroll in the lane no longer pulls
 * them back from where they went looking. The way back is an act, the full stop, and so is the way forward, return.
 *
 * Nothing else is remembered for it: standing where the prose stands is what being on the reading means.
 */
const astray = (): boolean => state.panned || state.picked === null || state.picked !== state.focus || state.onHead !== headFor(state.focus);

/** The map takes up the reading again: what a going, an arrival or the act of asking for the way here all mean. */
function attach(): void {
  state.panned = false;
}

/** Which way the root's level runs on the canvas being drawn: the history's and the body's are each their own. */
const rootRuns = (): "down" | "across" => settings.trunk[inPast() ? "history" : "body"];
/** Whether the canvas at hand draws its nodes as boxes or as text, each canvas its own. */
const nodesAs = (): "boxes" | "text" => settings.nodes[inPast() ? "history" : "body"];
/** Where the canvas at hand is drawn from: the root of its world, or its scope where the reader has set it so, as the plate may be. */
const mapRoot = (): string => (settings.mapFrom[inPast() ? "history" : "body"] === "scope" && brief(state.scope) ? state.scope : "");
/** What the canvas at hand was fitted for: its body and where it is drawn from, so a change of either fits it again. */
const fitKey = (): string => `${state.body?.root ?? ""}\n${mapRoot()}`;


const canvasOn = (): boolean => !ui.canvas.hidden;

/** The pane the pointer rests on, which is what hands the canvas the keys. */
let pointerOn: PaneName | null = null;

/**
 * The pane the keys belong to: the pane at the left, and the pane at the right while the pointer rests on it. The dish
 * has no act a key could fire, so it never holds them and they stay with the pane beside it.
 */
function keyPane(): PaneName {
  const on = fits();
  // wide, the canvas holds the keys while the pointer rests on it, and the prose otherwise
  if (!narrow()) return pointerOn === "canvas" && on.canvas ? "canvas" : on.lane ? "lane" : on.canvas ? "canvas" : "lane";
  return on.panes.find((p) => p !== "dish") ?? on.panes[0] ?? "lane";
}

/** Whether a key acts on a map: it does when the pane holding the keys is the canvas; the dish has no act a key could fire. */
const handOnMap = (): boolean => keyPane() === "canvas";
const stage = (): HTMLElement | null => ui.canvas.querySelector<HTMLElement>(".stage");

/**
 * The brief of the reading a line stands on. A card is drawn in its holder's prose, so the holder is the brief the
 * reader is in — but the scope's own root is a card too, and there it is the reading's opening rather than a
 * placement inside one, so the climb stops at the scope.
 */
const lineBrief = (a: string): string => (a !== state.scope && isCard(brief(a)) ? parentOf(a) : a);

/** The way to the reading the prose stands in: what must stand open on the map for the reader to see where they are. */
const wayHere = (): string[] => cardPathOf(fileRootOf(state.scope));

/** Whether an address is on the way to where the reader is: the focus itself, or a brief it stands beneath. */
const onWayHere = (a: string): boolean => prefixesOf(state.focus).includes(a);

/** What hides where the reader is: the briefs on the way to it that stand folded, and the readings on that way the map has closed. */
const hiddenHere = (): { folded: string[]; shut: string[] } => ({
  folded: prefixesOf(state.focus).filter((p) => p !== state.focus && foldOf(p) === "face"),
  shut: wayHere().filter((p) => !state.opened.includes(p)),
});

/** The readings on the way to an address: every card at or above it, the outermost first. */
const cardPathOf = (a: string): string[] => prefixesOf(a).filter((p) => isCard(brief(p)));


/**
 * A brief's number counted from a root: in the lane from the scope, on the canvas from the head of its column. A card
 * carries none and is not counted, since it is a placement in prose and not a heading of this file.
 */
function numberIn(b: Brief, root: string): string {
  // a commit is an entry of the history's record and not a heading, so it neither carries a number nor counts
  if (isCard(b) || b.commit) return "";
  const parts = prefixesOf(b.address)
    .filter((a) => a !== "" && within(a, root) && a !== root)
    .map((a) => {
      const parent = brief(parentOf(a));
      const i = level(parentOf(a))
        .filter((k) => !isCard(k) && !k.commit)
        .findIndex((k) => k.address === a);
      return parent?.set ? letterOf(i) : `${i + 1}`;
    });
  return parts.length === 1 ? `${parts[0]}.` : parts.join(".");
}

/** A brief's number as the lane shows it: counted from the scope, since a reader stands in the substrate and not in a file. */
const scopedNumber = (b: Brief): string => numberIn(b, state.scope);

/** Whether a brief's level stands beneath it in its column: a card's never does, and a folded brief's is folded away. */
const showsKids = (b: Brief): boolean => !isCard(b) && foldOf(b.address) !== "face" && level(b.address).length > 0;

/**
 * Which of a placed file's two rows an address stands on: the head where the prose is reading that very reading, and
 * the card where it is not. Going into a placed file scopes the lane to it, so the reader lands at its head; coming
 * back out leaves them on its card, beside the reading rather than in it. The root is only ever drawn as a head.
 */
const headFor = (a: string): boolean => a === mapRoot() || fileRootOf(state.scope) === a;

/** The root of the column a node stands in: its own address at a head, else the nearest reading opened above it beneath where the map is drawn from. */
const colRootOf = (a: string, head: boolean): string => {
  const M = mapRoot();
  return head ? a : (prefixesOf(a).filter((p) => p !== a && p !== M && within(p, M)).findLast((p) => isCard(brief(p))) ?? M);
};

/** The rows a column draws beneath its head, in the order they are drawn: one file read top to bottom, less what a text map's zoom has folded away. */
const columnRows = (root: string, col = root): Brief[] =>
  level(root).flatMap((b) => [b, ...(showsKids(b) && !zoomFolds(b.address, col, zoomDepth()) ? columnRows(b.address, col) : [])]);

/** What each world's text map was last laid with: the depth its zoom folds past, and the places whose way it keeps whole. */
const textKept = new Map<World, { depth: number; ways: string[] }>();
/** The depth the text map standing is laid to, past which its zoom folds levels away; boxes fold nothing for the zoom. */
const zoomDepth = (): number => (stage()?.classList.contains("text") ? (textKept.get(state)?.depth ?? Infinity) : Infinity);
/** The places a text map is to keep the way to now: every reading that stands open, where the reader stands and what is selected. */
const waysNow = (): string[] => [...state.opened, state.focus, ...(state.picked === null ? [] : [state.picked])];
/**
 * Whether a text map's zoom folds away the level beneath a row. It never folds the way to a reading that stands open,
 * to where the reader stands or to what is selected, so none of them leaves the map as it shrinks: on that way the
 * level stays whole, and the folding is taken everywhere else.
 */
const zoomFolds = (a: string, col: string, depth: number): boolean =>
  depthBeneath(a, col) >= depth && !(textKept.get(state)?.ways ?? []).some((x) => x.startsWith(a + "/"));

/** The column a node stands in, head first, as the map lays it: the order down and up walk. */
const columnOf = (a: string, head: boolean): { a: string; head: boolean }[] => {
  const root = colRootOf(a, head);
  return [{ a: root, head: true }, ...columnRows(root).map((b) => ({ a: b.address, head: false }))];
};

/** Where a step out lands: the head steps out to its card, a row at the top of a column onto that head, any other row onto the row it hangs beneath. */
const outOf = (a: string, head: boolean): { a: string; head: boolean } | null => {
  if (head) return a === mapRoot() ? null : { a, head: false };
  const root = colRootOf(a, false);
  const p = parentOf(a);
  return p === root ? { a: root, head: true } : { a: p, head: false };
};

/**
 * The reading an act would close. A card that stands open closes the reading it opened, which is what a reader
 * standing beside one means by closing; anywhere else the reading the reader stands in closes, and they step back
 * onto the card that opened it. The two are one act seen from either side of the boundary.
 */
const closable = (): string => {
  if (state.picked === null) return "";
  if (!state.onHead && state.opened.includes(state.picked)) return state.picked;
  const r = colRootOf(state.picked, state.onHead);
  return r !== mapRoot() && state.opened.includes(r) ? r : "";
};

/**
 * Whether the prose stands inside a reading. The map holds the reading the lane holds, so closing one the lane is
 * reading would be undone by the next draw; that reading is closed by taking the prose out of it first.
 */
const laneIsIn = (r: string): boolean => r !== "" && cardPathOf(fileRootOf(state.scope)).includes(r);

/**
 * The reading the act closes where the selection stands: the one at hand where a card stands open, else the one the
 * reader is in. Never a reading the prose is standing in, since that one is closed by taking the prose out of it first.
 */
const shuts = (): string => (closable() !== "" && !laneIsIn(closable()) ? closable() : "");

/**
 * The brief the act would fold where nothing stands open to close: the one above the selection, which is the node the
 * reader is left on. At a head there is none, since the brief above a head lies past the boundary, in the file that
 * placed this one, and folding a brief of a reading the reader is not in is not what the act means.
 */
const foldsUp = (): { a: string; head: boolean } | null => {
  if (state.picked === null || state.onHead) return null;
  const at = outOf(state.picked, false);
  // a row at the top of a column has no brief above it within this reading: the head is the reading itself, and
  // folding it there would change the lane while the map went on drawing the column whole. That step is the close
  if (!at || at.head) return null;
  const b = brief(at.a);
  return b && unfolds(b) ? at : null;
};

/**
 * Where the right arrow goes in from: the card the selection stands on, with the column to open it in where its
 * reading is not open yet, and none where it already stands open. Going in is the same move either way, since what the
 * reader asked for is to be at the head; whether the reading had to be opened to get there is the map's business.
 */
const stepsIn = (): { a: string; col: number | null } | null => {
  if (state.picked === null || state.onHead) return null;
  const b = brief(state.picked);
  const col = state.colOf.get(state.picked);
  if (!b || !isCard(b) || level(state.picked).length === 0 || col === undefined) return null;
  return { a: state.picked, col: state.opened.includes(state.picked) ? null : col };
};

/** Closes a reading: the map ends at the card that opened it, and the selection steps back onto that card. */
function closeReading(r: string): void {
  if (!r) return;
  // what stood open inside it goes with it, since nothing there can be reached once its way is shut
  state.opened = state.opened.filter((a) => a !== r && !a.startsWith(r + "/"));
  pickNode(r, null, false);
}

/**
 * The files a brief holds, as the outline lays them: its own row first, a bar as long as its text and everything beneath
 * it short of a file, then each file placed beneath it, a step right per file placed in a file, on the tree's spine and
 * ticks. A file is one bar, not its briefs, since a tree of every brief grows past any room; the bar parts at its three
 * heaviest sections where each holds a share worth telling, and the rest of it runs as one quiet stretch. The bars'
 * height is the reader's, a meter, and the outline and the cards draw the same figure.
 */
function filesHtml(a: string, large?: { w: number }): string {
  const own = (x: string): number => state.index!.own.get(x) ?? 0;
  const within = (x: string): number => own(x) + level(x).reduce((n, k) => n + (isCard(k) ? 0 : within(k.address)), 0);
  const placed = (x: string): Brief[] => level(x).flatMap((k) => (isCard(k) ? [k] : placed(k.address)));
  // large, the heaviest file runs the room's width and the rest by the same log, each named
  const STEP = large ? 14 : 9;
  const deep = (x: string, d: number): number => Math.max(d, ...placed(x).map((k) => deep(k.address, d + 1)));
  const heaviest = (x: string): number => Math.max(within(x), ...placed(x).map((k) => heaviest(k.address)));
  const logOf = (w: number): number => Math.log2(1 + w / 300);
  const span = large ? large.w - deep(a, 0) * STEP - 4 : 0;
  const top = large ? logOf(heaviest(a)) : 1;
  const bar = (x: string): string => {
    const sections = level(x).filter((k) => !isCard(k)).map((k) => ({ t: k.title, w: within(k.address) }));
    const total = Math.max(1, own(x) + sections.reduce((n, c) => n + c.w, 0));
    const L = large ? Math.max(6, (span * logOf(total)) / top) : clamp(logOf(total) * 11, 3, 90);
    // small, it parts at its three heaviest sections; large, at its five heaviest, since there is room to tell them
    const [many, share] = large ? [5, 0.05] : [3, 0.08];
    const heavy = new Set([...sections].sort((p, q) => q.w - p.w).slice(0, many).filter((c) => c.w / total > share));
    const runs: { w: number; big: boolean; names: string[] }[] = own(x) > 0 ? [{ w: own(x), big: false, names: [brief(x)!.title] }] : [];
    for (const c of sections) {
      const r = runs[runs.length - 1];
      if (r && !r.big && !heavy.has(c)) (r.w += c.w), r.names.push(c.t);
      else runs.push({ w: c.w, big: heavy.has(c), names: [c.t] });
    }
    return runs.map((r) => `<i${r.big ? "" : ` class="q"`} style="width:${Math.max(1, (L * r.w) / total - 1).toFixed(1)}px" title="${esc(r.names.join(" · "))}"></i>`).join("");
  };
  const node = (x: string): string => {
    const kids = placed(x);
    // the first row is the brief the figure is drawn for, named already wherever the figure stands
    const name = large && x !== a ? `<span class="fname" data-go="${esc(x)}">${esc(brief(x)!.title)}</span>` : "";
    return `<div class="fnode" ${hued(x)}>${name}<div class="frow">${bar(x)}</div>${kids.length ? `<div class="fkids">${kids.map((k) => node(k.address)).join("")}</div>` : ""}</div>`;
  };
  return `<div class="files${large ? " large" : ""}">${node(a)}</div>`;
}

/**
 * The figure a node carries for what it does not show, in one language: a bar per paragraph of its own prose, then a
 * bar per brief of the level it hides, each as long as that brief's branch is heavy. Both are the branch's own hue,
 * the level a step stronger than the prose, since they are two kinds of the same thing and not two kinds of thing.
 */
function marksHtml(b: Brief, hides: boolean): string {
  // a commit's figure says what it touched, where a folded brief's says what it hides: a bar for every reading it
  // touched, each in the hue that reading takes in the body, and a quiet one for everything else it changed
  const c = b.commit ? past.commits.get(b.commit) : undefined;
  if (c) {
    const { readings, other } = touchedBy(c);
    const bars = readings.slice(0, 7).map((r) => `<b class="brief" style="${bodyHueVars(r.address)};--w:10px"></b>`).join("");
    const more = readings.length > 7 ? `<b class="more">+${readings.length - 7}</b>` : "";
    return `<span class="marks">${bars}${more}${other ? `${bars ? `<i class="sep"></i>` : ""}<i class="other"></i>` : ""}</span>`;
  }
  const rest = blocksOf(b).slice(1);
  const kids = hides ? level(b.address) : [];
  const bars = rest.slice(0, 6).map((t) => (t.type === "image" ? `<i class="image"></i>` : `<i></i>`)).join("");
  const shown = kids.slice(0, kids.length > 6 ? 5 : 6);
  const heavy = (a: string) => Math.round(clamp(6 + Math.log2(1 + (state.index!.branch.get(a) ?? 0) / 300) * 7, 6, 30));
  const beneath = shown.map((k) => `<b class="brief" style="--w:${heavy(k.address)}px"></b>`).join("");
  const more = kids.length - shown.length;
  if (!bars && !beneath) return "";
  return `<span class="marks">${bars}${bars && beneath ? `<i class="sep"></i>` : ""}${beneath}${more > 0 ? `<b class="more">+${more}</b>` : ""}</span>`;
}

/** One row: its number counted from its column's head, its title, and the marks of what it does not show. */
function rowHtml(b: Brief, root: string, col: number, o: { head: boolean; opens: boolean; hides: boolean }): string {
  const a = b.address;
  // the head of a column draws the same brief a second time; the column it can be opened from is the one that named it
  if (!o.head) state.colOf.set(a, col);
  const cls = ["crow", o.head ? "head" : "", o.opens ? "opens" : "", a === state.picked && o.head === state.onHead ? "picked" : "", a === state.focus && o.head === headFor(a) ? "here" : "", prefixesOf(state.focus).includes(a) ? "on" : ""]
    .filter(Boolean)
    .join(" ");
  // in a box the number keeps its room in the foot whether or not the row has one, so every title of a level begins at
  // one edge; in text it stands before the name, and a row without one gives it no room
  const n = o.head ? "" : numberIn(b, root);
  const num = o.head ? "" : `<span class="num">${esc(n)}</span>`;
  // a node carries its name and what waits beneath it, and nothing else: the width is set so that a name fills it
  // rather than trailing off in one long line, and the figure stands on the line beneath
  const say = `<span class="say"><span class="title">${glyphHtml(b)}${esc(b.title)}</span></span>`;
  // the number stands on the line the figure is on rather than before the name, so the name keeps the node's whole
  // width and a name that wraps needs no hanging indent
  const attrs = `class="${cls}" data-a="${esc(a)}"${o.head ? ` data-head="1"` : ""} ${huedRun(a)}`;
  // in text a row is one line: the number before the name, as a heading carries it, and the figure after it
  if (nodesAs() === "text") return `<div ${attrs}>${n ? num : ""}${say}${marksHtml(b, o.hides)}</div>`;
  return `<div ${attrs}>${say}<span class="foot">${num}${marksHtml(b, o.hides)}</span></div>`;
}

/** One node: its row, then its level beneath it, or, where it is the opening that stands open, the reading beside it. */
function nodeHtml(b: Brief, root: string, col: number, head = false): string {
  const a = b.address;
  // a placement leads to a reading of its own and says so with a chevron; a level of this file goes down, and stands
  // out to the right only where the reader has asked for it by the act
  const opens = isCard(b) && !head;
  const open = !head && state.opened.includes(a);
  // in text, a map zoomed past where its names read shows less rather than shrinking through them: the deepest levels
  // fold into the figure of the row that holds them, which already says what waits there
  const cut = nodesAs() === "text" && zoomFolds(a, root, textLaid.depth);
  const kids = open || opens || cut ? [] : head || showsKids(b) ? level(a) : [];
  const row = rowHtml(b, root, col, { head, opens, hides: kids.length === 0 && (opens || level(a).length > 0) });
  if (open) return `<div class="cnode open">${row}<div class="cbeside">${columnHtml(a, col + 1)}</div></div>`;
  // the root's level may run across as a trunk, each of its rows with its own level hanging down beneath it
  const across = head && a === mapRoot() && rootRuns() === "across" ? " across" : "";
  const beneath = kids.length ? `<div class="ckids${across}">${kids.map((k) => nodeHtml(k, root, col)).join("")}</div>` : "";
  return `<div class="cnode">${row}${beneath}</div>`;
}

/** One column: one file read top to bottom, its own brief at the head and its headings beneath it. */
function columnHtml(root: string, col: number): string {
  const b = brief(root);
  return b ? `<div class="ccol" data-col="${col}">${nodeHtml(b, root, col, true)}</div>` : "";
}

/** How the nesting within a file is drawn: a spine down the left with the rows hanging into it, or one line threading from row to row. */
/** The map's measures, all on one grid of four: the width of a row, the room between rows, how far a level steps in, and how far a reading stands from the row that named it. */
const NODE = { w: 192, gap: 12, indent: 24, across: 48 };
/** The least the type on the map is drawn at while it can be held: past this the nodes go on shrinking and the names are cut instead. */
const TYPE_FLOOR = 10.5;
/**
 * How far the type may resist the view before it yields. Held at twice its size the name is cut to one line, which is
 * the room two lines had, so the node never grows; resisting further would grow every node and with it the whole map,
 * and zooming out would give back what it took. Past this the map shrinks whole, which is what an overview is.
 */
const TYPE_HOLD = 2;
/**
 * In text the nesting is a file tree's whatever the setting, a line dropping from beneath the first letter of the name
 * that holds the level, with a tick into each row: a thread runs through the rows, hidden by a box's ground, and a name has none.
 */
const TREE = { spine: { indent: NODE.indent, x: 12, tick: true }, thread: { indent: 16, x: 24, tick: false }, text: { indent: 16, x: 6, tick: true } };
const treeForm = () => (nodesAs() === "text" ? TREE.text : (TREE[settings.tree] ?? TREE.spine));

// ### 3.11.1 Text is laid at its zoom
//
// Boxes are laid once and the view scales the picture. Text is laid again at every zoom: the type, the room between
// rows, the step in, the figures and the cut of a long name are reckoned from the zoom, and the lines are drawn at the
// screen's own pixels, so nothing is a picture blown up or shrunk. The type follows the zoom down to the floor where a
// name still reads, and holds there; past that the map shows less rather than shrinking through it, each halving of
// the zoom folding the deepest level shown into the figure of the row that holds it, as every figure does.

/** How far a text map may be zoomed out, where three levels have folded away, and in. */
const TEXT_ZOOM = { least: 0.125, most: 2 };
/** The depth the text map being drawn is laid to: levels deeper fold into their parent's figure. Each stage keeps its own as it was laid. */
const textLaid = { depth: Infinity };
/** How deep an address stands beneath the head of the column it is drawn in. */
const depthBeneath = (a: string, root: string): number => (a === root ? 0 : a.split("/").length - (root === "" ? 0 : root.split("/").length));
/** A row's type at life size, which the floor is reckoned against. */
const textBase = (): number => (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--body")) || 16) * 0.78;
/** The zoom at which a name stands at the floor of what reads. */
const textFloor = (): number => Math.min(1, TYPE_FLOOR / textBase());

/** The deepest level the map draws, each column counted from its own head, as it stands with nothing folded away for the zoom. */
function deepestDrawn(root: string): number {
  const walk = (b: Brief, d: number, head: boolean): number => {
    const a = b.address;
    if (!head && state.opened.includes(a)) return Math.max(d, deepestDrawn(a));
    if (!head && isCard(b)) return d;
    return (head || showsKids(b) ? level(a) : []).reduce((m, k) => Math.max(m, walk(k, d + 1, false)), d);
  };
  const b = brief(root);
  return b ? walk(b, 0, true) : 0;
}

/**
 * What a text map is laid at for a zoom. Above the floor everything follows the zoom alike. Past it the type holds, and
 * each halving folds away the deepest level shown, though a column always keeps the level beneath its head; once
 * nothing is left to fold, the map shrinks whole, names and all, and what it gives then is its shape. The room the
 * rows take follows the zoom with the type, never less than what keeps the tree's lines apart at the type drawn.
 */
function textAt(k: number): { tz: number; cut: number; depth: number; gap: number; indent: number; across: number; branch: number } {
  const floor = textFloor();
  const past = k < floor ? Math.log2(floor / k) : 0;
  const folds = Math.min(Math.max(0, deepestDrawn(mapRoot()) - 1), Math.ceil(past - 1e-9));
  const tz = k >= floor ? Math.min(k, TEXT_ZOOM.most) : floor * 2 ** -Math.max(0, past - folds);
  // the room the type holds against the zoom is taken from a long name's length, though never below what still names it
  const cut = clamp(k / tz, 0.55, 1);
  const shrunk = tz / Math.min(1, Math.max(floor, tz));
  const room = (life: number, least: number) => Math.max(least * shrunk, life * k);
  return { tz, cut, depth: folds ? Math.max(1, deepestDrawn(mapRoot()) - folds) : Infinity, gap: room(4, 1), indent: room(16, 9), across: room(32, 16), branch: room(12, 5) };
}

/** The scale the stage is drawn under: text is laid at its zoom and drawn under none, boxes are drawn under the view's. */
const drawnScale = (): number => (stage()?.classList.contains("text") ? 1 : state.view.k);

/** The acts that stand in the canvas's own field, on whatever is selected there. */
const FIELD_ACTS = ["openNode", "foldUp", "read", "unfold", "wayHere", "onlyHere"];

/**
 * The field: the acts of what is selected, standing within the canvas at its foot rather than at the foot of the page,
 * each with its glyph, its word and the key that fires it. Every act it has appears; none stands behind an opener.
 */
function fieldHtml(): string {
  const a = state.picked;
  const b = a === null ? undefined : brief(a);
  // the root's address is the empty string, so a field that tested it for truth left the root with no acts at all,
  // and the eye that brings a hidden face back stands only in this field
  if (narrow() || a === null || !b) return "";
  // a card has no fold of its own on the canvas: its own reading is a column, and what folds is a level within one
  const acts = FIELD_ACTS.filter((id) => !(id === "unfold" && isCard(b)) && ACTIONS[id].can(a));
  return acts.length ? `<div class="field">${acts.map((id) => badgeHtml(id, a, false, true)).join("")}</div>` : "";
}

/**
 * The face of what is selected: its placement, its title, its stamp and its first paragraph, which is the least that
 * says whether to read it. It stands in one fixed place and never over the nodes, since a card that follows the
 * pointer covers the very thing being looked at.
 */
function faceHtml(): string {
  const b = state.picked === null ? undefined : brief(state.picked);
  if (narrow() || !b || settings.face === "hidden") return "";
  // a commit's face says its subject, who made it and when, and the readings it touched, each in its own hue
  const c = b.commit ? past.commits.get(b.commit) : undefined;
  if (c) {
    const touched = touchedHtml(c);
    return `<div class="pickface" ${hued(b.address)}>${saidHtml(parentOf(b.address), c.subject, bylineOf(c), touched ? `<div class="touched">${touched}</div>` : "")}</div>`;
  }
  return `<div class="pickface" ${hued(b.address)}>${saidHtml(b.address, b.title, stampOf(b), blocks(blocksOf(b).slice(0, 1)))}</div>`;
}

/**
 * What the map settles before it draws, and only while it stands, since what it leaves open is kept for the reader's
 * next visit: the way to the reading the prose went into lies open, something is selected, and the selection stands on
 * a row the map draws.
 */
function settleMap(): void {
  // going into another reading lays the path to it, and only going: laid on every draw, it would undo whatever an act
  // opened outside the reading the lane stands in
  const held = fileRootOf(state.scope);
  if (state.waysLaidFor !== held) {
    state.waysLaidFor = held;
    cardPathOf(held).forEach((p) => state.opened.includes(p) || state.opened.push(p));
  }
  // what is selected stands on the map, and a map drawn from the scope draws nothing outside it
  if (state.picked === null || !brief(state.picked) || !within(state.picked, mapRoot())) ((state.picked = state.focus), (state.onHead = headFor(state.focus)));
  // where the map is drawn from is only ever drawn as a head, and a head whose reading has been closed is a card again
  if (state.picked === mapRoot()) state.onHead = true;
  else if (state.onHead && !state.opened.includes(state.picked)) state.onHead = false;
}

/** The stage: the root's column with what stands open opened through it, and the lines behind; text is laid to the depth its zoom keeps. */
function stageHtml(): string {
  if (nodesAs() !== "text") return `<div class="stage" style="--node:${NODE.w}px;--ngap:${NODE.gap}px;--across:${NODE.across}px;--indent:${treeForm().indent}px"><svg class="edges"></svg>${columnHtml(mapRoot(), 0)}</div>`;
  textLaid.depth = textAt(state.view.k).depth;
  textKept.set(state, { depth: textLaid.depth, ways: waysNow() });
  return `<div class="stage text" data-depth="${textLaid.depth}"><svg class="edges"></svg>${columnHtml(mapRoot(), 0)}</div>`;
}

/** Draws the canvas whole from the state: the root's column with what stands open opened through it, then the lines between. */
function drawCanvas(): void {
  if (!canvasOn() || !state.body) return;
  settleMap();
  // which column each row stands in is a measure of what is drawn, so it is taken again as the map is drawn
  state.colOf.clear();
  // a text map laid again may fold a branch back or open one above what was selected, so the row that was selected is
  // held where it stood on the screen, and nothing the reader is looking at moves
  const held = stage()?.classList.contains("text") ? stage()!.querySelector<HTMLElement>(".crow.picked") : null;
  const heldAt = held ? `.crow[data-a="${cssEsc(held.dataset.a ?? "")}"]${held.dataset.head ? "[data-head]" : ":not([data-head])"}` : null;
  // measured where the view means it to stand rather than where an ease still running has painted it, so a redraw in
  // the middle of an ease neither freezes it nor undoes it
  const was = held
    ? (() => {
        const r = held.getBoundingClientRect();
        const m = new DOMMatrixReadOnly(getComputedStyle(stage()!).transform);
        return { left: r.left - m.e + state.view.x, top: r.top - m.f + state.view.y };
      })()
    : undefined;
  ui.canvas.innerHTML = `${stageHtml()}${faceHtml()}${fieldHtml()}`;
  // the field stands within the frame, so where the frame is too narrow for the words the badges fall back to their
  // keys alone, as a badge does anywhere the room is tight. Cut at both ends instead, it named acts a reader could
  // neither read nor reach
  const field = ui.canvas.querySelector<HTMLElement>(".field");
  if (field) field.classList.toggle("tight", field.offsetWidth > ui.canvas.clientWidth - 2 * CANVAS_INSET);
  const refit = state.fitted !== fitKey() || (!state.panned && state.fittedWidth !== ui.canvas.clientWidth);
  if (refit) {
    fitCanvas();
    state.fitted = fitKey();
    state.fittedWidth = ui.canvas.clientWidth;
    // a map fitted again stands at its top, so the reader's place is brought back into view once the width has
    // settled, rather than left behind, and rather than eased back between every step of a resize or a turned knob
    refollow();
  }
  applyView(false);
  const now = was && heldAt && !refit ? stage()?.querySelector<HTMLElement>(heldAt)?.getBoundingClientRect() : undefined;
  if (was && now && (was.left !== now.left || was.top !== now.top)) {
    state.view.x += was.left - now.left;
    state.view.y += was.top - now.top;
    applyView(false);
  }
  // the map is wider than the pane, so the reading's own place is brought into view when it moves; a draw that only
  // opened something leaves the view to the opening, which brings its own column in
  followFocus();
  drawEdges();
}

/** The timers that bring each map's reader back to their place once its width has settled, one per world. */
const refollowing = new Map<World, ReturnType<typeof setTimeout>>();
function refollow(): void {
  const w = state;
  clearTimeout(refollowing.get(w));
  refollowing.set(w, setTimeout(() => inWorld(w, () => ((state.followed = null), followFocus())), 200));
}

/** The lines: the nesting within each file, and the opening from a row to the head of the reading it named. */
function drawEdges(): void {
  const st = stage();
  const svg = st?.querySelector<SVGSVGElement>(".edges");
  if (!st || !svg) return;
  const k = drawnScale();
  const s0 = st.getBoundingClientRect();
  const at = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { left: (r.left - s0.left) / k, top: (r.top - s0.top) / k, right: (r.right - s0.left) / k, bottom: (r.bottom - s0.top) / k };
  };
  const mid = (q: { top: number; bottom: number }) => (q.top + q.bottom) / 2;
  /** The rows a level holds, its own and none of theirs. */
  const rowsOf = (kids: HTMLElement): HTMLElement[] => Array.from(kids.children).flatMap((n) => n.querySelector<HTMLElement>(":scope > .crow") ?? []);
  const form = treeForm();
  // in text the line drops from beneath the first letter of the name, wherever the zoom has laid it
  const text = st.classList.contains("text");
  const inset = (row: Element): number => (text ? parseFloat(getComputedStyle(row).paddingLeft) || form.x : form.x);
  const paths: string[] = [];
  // the way from the root down to where the reader stands, drawn over the rest in the branch's own ink: a line a reader
  // can follow back is what says where they are, where a map of one grey weight leaves them to work it out
  const way = new Set(prefixesOf(state.focus));
  const lit: string[] = [];
  // a trunk: one line along beneath the root's row, from the root's own drop to the last of its rows, and a short drop
  // from it into the head of each; the way to where the reader stands is lit along it and down into the one row on it
  all<HTMLElement>(".ckids.across", st).forEach((kids) => {
    const row = kids.previousElementSibling as HTMLElement | null;
    const rows = rowsOf(kids);
    if (!row || !rows.length) return;
    const p = at(row);
    const x0 = p.left + inset(row);
    const y = (p.bottom + at(rows[0]).top) / 2;
    const xOf = (r: HTMLElement) => at(r).left + inset(r);
    paths.push(`<path class="nest" d="M${x0.toFixed(1)} ${p.bottom.toFixed(1)}L${x0.toFixed(1)} ${y.toFixed(1)}L${xOf(rows[rows.length - 1]).toFixed(1)} ${y.toFixed(1)}"/>`);
    rows.forEach((r) => paths.push(`<path class="nest" d="M${xOf(r).toFixed(1)} ${y.toFixed(1)}L${xOf(r).toFixed(1)} ${at(r).top.toFixed(1)}"/>`));
    const on = rows.find((r) => way.has(r.dataset.a ?? "\u0000"));
    if (on && way.has(row.dataset.a ?? "\u0000"))
      lit.push(`<path class="nest on" ${hued(on.dataset.a ?? "")} d="M${x0.toFixed(1)} ${p.bottom.toFixed(1)}L${x0.toFixed(1)} ${y.toFixed(1)}L${xOf(on).toFixed(1)} ${y.toFixed(1)}L${xOf(on).toFixed(1)} ${at(on).top.toFixed(1)}"/>`);
  });
  // the nesting of a file: one line dropping from the brief that holds them, as a file tree draws it
  all<HTMLElement>(".ckids:not(.across)", st).forEach((kids) => {
    const row = kids.previousElementSibling;
    const rows = rowsOf(kids);
    if (!row || !rows.length) return;
    const p = at(row);
    const x = p.left + inset(row);
    const last = mid(at(rows[rows.length - 1]));
    paths.push(`<path class="nest" d="M${x.toFixed(1)} ${p.bottom.toFixed(1)}L${x.toFixed(1)} ${last.toFixed(1)}"/>`);
    if (form.tick)
      rows.forEach((r) => {
        const q = at(r);
        paths.push(`<path class="nest" d="M${x.toFixed(1)} ${mid(q).toFixed(1)}L${q.left.toFixed(1)} ${mid(q).toFixed(1)}"/>`);
      });
    // only one row of a level can lie on the way, so the lit line stops at it rather than running the level's whole drop
    const on = rows.find((r) => way.has(r.dataset.a ?? "\u0000"));
    if (on && way.has((row as HTMLElement).dataset.a ?? "\u0000")) {
      const q = at(on);
      lit.push(`<path class="nest on" ${hued(on.dataset.a ?? "")} d="M${x.toFixed(1)} ${p.bottom.toFixed(1)}L${x.toFixed(1)} ${mid(q).toFixed(1)}L${q.left.toFixed(1)} ${mid(q).toFixed(1)}"/>`);
    }
  });
  // an opening: the edge from the row the reader pressed to the head of the reading it named
  all<HTMLElement>(".cbeside", st).forEach((be) => {
    const row = be.previousElementSibling;
    const head = be.querySelector<HTMLElement>(".ccol > .cnode > .crow");
    if (!row || !head) return;
    const p = at(row);
    const q = at(head);
    // the two stand with their tops level, so the line is drawn on the first line of each rather than on their
    // middles: a row that wrapped to two lines would otherwise tilt the line it leaves by half a line
    const y = p.top + Math.min(p.bottom - p.top, q.bottom - q.top) / 2;
    const a = head.dataset.a ?? "";
    const d = `M${p.right.toFixed(1)} ${y.toFixed(1)}L${q.left.toFixed(1)} ${y.toFixed(1)}`;
    (way.has(a) ? lit : paths).push(`<path class="open${way.has(a) ? " on" : ""}" ${hued(a)} d="${d}"/>`);
  });
  svg.setAttribute("width", `${Math.ceil(st.scrollWidth)}`);
  svg.setAttribute("height", `${Math.ceil(st.scrollHeight)}`);
  svg.innerHTML = paths.join("") + lit.join("");
}

/**
 * Moves the selection down or up the column it stands in, row by row as the map draws them, which within a file is its
 * reading order, as the lane moves brief by brief. It never crosses into a reading opened beside it: that is entered.
 */
function stepPick(by: number): void {
  if (state.picked === null) return void (brief("") && pickNode("", null, true));
  const rows = columnOf(state.picked, state.onHead);
  const i = rows.findIndex((r) => r.a === state.picked && r.head === state.onHead);
  const next = rows[i + by];
  if (next) pickNode(next.a, null, next.head);
}

/** Moves the selection to the node before or after it at its own level, passing over whatever hangs beneath them. */
function stepLevel(by: number): void {
  if (state.picked === null || state.onHead) return;
  const sibs = level(parentOf(state.picked));
  const i = sibs.findIndex((b) => b.address === state.picked);
  const next = sibs[i + by];
  if (next) pickNode(next.address, null, false);
}

/** The same move in the lane: the brief before or after the focus at its own level, never one nested inside them. */
function stepSibling(by: number): void {
  const sibs = level(parentOf(state.focus)).filter((b) => inLane(b.address) && !isCard(b));
  const i = sibs.findIndex((b) => b.address === state.focus);
  const next = sibs[i + by];
  if (next) moveTo(next.address);
}

/**
 * A press on a node: it is selected, and where it is an opening the reading it names opens beside it, replacing
 * whatever stood to the right of its column. The prose does not move; a press again on what is selected reads it.
 */
function pickNode(a: string, col: number | null, head = false): void {
  state.picked = a;
  state.onHead = head;
  if (col !== null && !state.opened.includes(a)) state.opened.push(a);
  drawCanvas();
  // what is selected in the history stands in git's status
  if (inPast() && laidAt("gitStatus")) drawHosted("gitStatus");
  // an opening brings the reading it opened into the pane, since that is what the press was for
  // the row that was pressed and the reading it opened are brought in together, so the reader keeps the place they
  // pressed from and meets what it led to beside it. It waits a frame, since the browser has not finished laying the
  // column out when the draw returns and a measure taken then is of where the map was, not where it is
  frame(() => {
    const pair = col === null ? null : (stage()?.querySelector<HTMLElement>(`.cnode.open > .crow[data-a="${cssEsc(a)}"]`)?.parentElement ?? null);
    if (pair) bringInto(pair, 0.06);
    else bringIntoView(a, head);
  });
}

// ### 3.11.1 The depth: every brief in the scope unfolded to a depth, and folded beyond it

/**
 * The briefs of the reading the lane holds: within the scope and on this side of every boundary. A card is not one of
 * them and neither is anything beneath it, since no unfolding reaches there and the depth must promise only what it gives.
 */
const ofReading = (b: Brief): boolean => within(b.address, state.scope) && !isCard(b) && fileRootOf(b.address) === fileRootOf(state.scope);

/** The deepest level of the reading, counted from the scope root. */
/** What is reckoned of a body and its scope alone, kept until either changes, since it is asked each time the focus moves. */
const byScope = new WeakMap<Body, Map<string, number>>();
const ofScope = (name: string, reckon: () => number): number => {
  const kept = byScope.get(state.body!) ?? byScope.set(state.body!, new Map()).get(state.body!)!;
  const key = `${name}\u0000${state.scope}`;
  if (!kept.has(key)) kept.set(key, reckon());
  return kept.get(key)!;
};
const scopeDepth = (): number => ofScope("scope", () => Math.max(0, ...state.body!.briefs.filter(ofReading).map((b) => depthIn(b.address))));

/**
 * How many levels the scope unfolds through before nothing is left folded: one past the deepest brief that has anything
 * to unfold, a level of its own or prose past its face. A leaf is counted as a parent is, so the last step lays the
 * deepest prose whole rather than stopping with the leaves still at their faces.
 */
const foldDepth = (): number =>
  ofScope("fold", () => Math.max(0, ...state.body!.briefs.filter((b) => ofReading(b) && b.address !== state.scope && unfolds(b)).map((b) => depthIn(b.address) + 1)));

/** The depth the scope stands unfolded to: the largest such that every brief above it that unfolds at all is whole. */
function unfoldedDepth(): number {
  // the shallowest level holding a brief that unfolds and stands folded, read in one pass rather than one per level,
  // since it is asked each time the focus moves
  let d = foldDepth();
  for (const b of state.body!.briefs) {
    const at = depthIn(b.address);
    if (at >= 0 && at < d && unfolds(b) && foldOf(b.address) !== "whole" && ofReading(b)) d = at;
  }
  return d;
}

/** The depth strip, in the way down: a cell per level beneath the scope, the unfolded depth marked; pressing or scrubbing across sets it, in the lane as on the canvas. */
function depthHtml(): string {
  const n = foldDepth();
  if (n === 0) return "";
  const unfolded = unfoldedDepth();
  const cells = Array.from({ length: n }, (_, i) => `<span class="dc${i + 1 <= unfolded ? " on" : ""}" data-depth="${i + 1}">${i + 1}</span>`).join("");
  return `<div class="depth" data-tip="how far the scope is unfolded">${cells}${badgePair("shallower", "deeper")}</div>`;
}

/** Unfolds every brief of the scope to a depth and folds everything beyond, as one change the reader can undo. */
function unfoldTo(n: number): void {
  const inScope = state.body!.briefs.filter((b) => b.address !== state.scope && ofReading(b));
  refold(() => {
    inScope.filter((b) => depthIn(b.address) === n && inLane(b.address)).forEach((b) => setFold(b.address, "face"));
    inScope
      .filter((b) => depthIn(b.address) < n && unfolds(b))
      .sort((x, y) => depthOf(x.address) - depthOf(y.address))
      .forEach((b) => setFold(b.address, "whole"));
  });
}

/** Applies the view to the stage, easing when asked. */
function applyView(ease: boolean): void {
  const st = stage();
  if (!st) return;
  if (st.classList.contains("text")) return layText(st, ease);
  st.classList.toggle("easing", ease);
  st.style.transform = `translate(${state.view.x.toFixed(1)}px, ${state.view.y.toFixed(1)}px) scale(${state.view.k.toFixed(3)})`;
  // every line on the map keeps one weight, whatever the view: a rim divided by the scale is drawn at the width it was
  // written at, so zooming out thins nothing and zooming in fattens nothing
  st.style.setProperty("--k", state.view.k.toFixed(3));
  // the type has a floor. Zooming out shrinks the nodes and not the names, so an overview reads rather than merely
  // being small, and a name that no longer fits its node is cut. It steps rather than sliding, since every change of
  // the type lays the rows again, and sliding it laid them at every notch of the wheel
  const row = st.querySelector<HTMLElement>(".crow");
  if (row) {
    const kzNow = Number(st.style.getPropertyValue("--kz") || 1);
    const base = parseFloat(getComputedStyle(row).fontSize) / (kzNow || 1);
    // in text a row is its type, so a type held against the view would grow every row and with them the map, and zooming
    // out would give back what it took: the map shrinks whole instead
    const want = st.classList.contains("text") ? 1 : clamp(TYPE_FLOOR / (base * state.view.k), 1, TYPE_HOLD);
    const kz = (Math.round(want * 20) / 20).toFixed(2);
    if (st.style.getPropertyValue("--kz") !== kz) {
      st.style.setProperty("--kz", kz);
      // the node keeps the room it had, so a name held at a larger type is cut to one line rather than wrapping into a
      // taller node, which would grow the whole map back as it was zoomed out
      st.style.setProperty("--lines", Number(kz) > 1 ? "1" : "2");
      frame(drawEdges);
    }
  }
  rememberView();
}

/**
 * Lays a text map at the view's zoom and moves it to the view's place. What the zoom sets is handed to the style as a
 * few values, so the browser lays the rows again; a zoom that folds a level away or brings one back draws the stage
 * anew, and the lines are drawn again over whatever was laid.
 */
function layText(st: HTMLElement, ease: boolean): void {
  const t = textAt(state.view.k);
  if (String(t.depth) !== st.dataset.depth) {
    state.colOf.clear();
    st.outerHTML = stageHtml();
    st = stage()!;
  }
  st.classList.toggle("easing", ease);
  st.style.transform = `translate(${Math.round(state.view.x)}px, ${Math.round(state.view.y)}px)`;
  st.style.setProperty("--z", state.view.k.toFixed(4));
  st.style.setProperty("--tz", t.tz.toFixed(4));
  st.style.setProperty("--cut", t.cut.toFixed(4));
  st.style.setProperty("--ngap", `${t.gap.toFixed(2)}px`);
  st.style.setProperty("--indent", `${t.indent.toFixed(2)}px`);
  st.style.setProperty("--across", `${t.across.toFixed(2)}px`);
  st.style.setProperty("--branch", `${t.branch.toFixed(2)}px`);
  // the lines are drawn again only where the rows have moved, not for a pan
  if (st.dataset.k !== String(state.view.k)) {
    st.dataset.k = String(state.view.k);
    drawEdges();
  }
  rememberView();
}

/** Fits the scope to the canvas's width, never larger than life and never smaller than reads, and stands it at the top. */
function fitCanvas(): void {
  const st = stage();
  if (!st) return;
  const W = ui.canvas.clientWidth;
  // text is laid at its zoom, so it is measured at life size, where everything above the floor grows with the zoom alike
  if (st.classList.contains("text")) {
    state.view.k = 1;
    layText(st, false);
  }
  const w = stage()!.scrollWidth || 1;
  // a body laid across is wider than any pane, and shrinking it until it fits would make a picture nobody can read. So
  // the canvas fits only while what that costs is still legible, and past that it stays at its own size and lets the
  // reader move in it, which is what a map is for. Where it does not fit, the focus is what brings the view to place.
  const fit = (W - 2 * CANVAS_INSET) / w;
  // a name in text is not held against the view, so the least a fit may shrink it to is what its type can bear
  const row = st.querySelector<HTMLElement>(".crow");
  const least = st.classList.contains("text") && row ? Math.max(0.6, textFloor()) : 0.6;
  const fits = fit >= least;
  state.view.k = fits ? Math.min(fit, 1) : 1;
  state.view.x = fits ? Math.max(CANVAS_INSET, (W - w * state.view.k) / 2) : CANVAS_INSET;
  state.view.y = canvasTop();
}

/** Brings the brief in focus into view when it is not, easing there; a focus already in view moves nothing. */
function followFocus(): void {
  // a canvas set to keep its view never moves for the reading; one set to follow always does, even after the reader
  // went looking elsewhere on it
  if (!settings.follow[inPast() ? "history" : "body"] || state.followed === state.focus) return;
  state.followed = state.focus;
  bringIntoView(state.focus, headFor(state.focus));
}

/**
 * Brings an address into view where the map has taken it out of sight. A placed file draws two rows, so which one is
 * named matters: the selection says whether it stands on the card or on the head, and stepping between them moved the
 * reader to a row the view never brought in. Where nothing is said, the last row is taken, which is the head of a
 * reading just opened.
 */
function bringIntoView(a: string, head?: boolean): void {
  const st = stage();
  if (!st) return;
  const rows = all<HTMLElement>(`.crow[data-a="${cssEsc(a)}"]`, st);
  const want = head === undefined ? rows[rows.length - 1] : (rows.find((r) => (r.dataset.head === "1") === head) ?? rows[rows.length - 1]);
  if (want) bringInto(want, 0.5);
}

/**
 * Eases the view until a part of the map stands in the pane, and leaves one already in view where it is. Where the
 * element stands is read from the transform as it is painted, since an ease may still be running, and where it should
 * stand is reckoned against the view as it is meant to be, so two openings in quick succession do not fight.
 */
function bringInto(el: HTMLElement, leftAt: number): void {
  const st = stage();
  if (!st) return;
  const c = ui.canvas.getBoundingClientRect();
  const m = new DOMMatrixReadOnly(getComputedStyle(st).transform);
  const r = el.getBoundingClientRect();
  const kx = m.a || 1;
  const ky = m.d || 1;
  // where it stands on the stage itself, free of whatever the transform is doing at this moment
  const lx = (r.left - c.left - m.e) / kx;
  const ly = (r.top - c.top - m.f) / ky;
  const sk = drawnScale();
  const w = (r.width / kx) * sk;
  const h = (r.height / ky) * sk;
  // the face and the acts stand over the map, so what is brought in is brought into what is left clear of them
  const right = CANVAS_INSET + (ui.canvas.querySelector<HTMLElement>(".pickface")?.offsetWidth ?? 0);
  const foot = CANVAS_INSET + (ui.canvas.querySelector<HTMLElement>(".field") ? 44 : 0);
  const top = canvasTop();
  const x = state.view.x + lx * sk;
  const y = state.view.y + ly * sk;
  const fitsX = x >= CANVAS_INSET && x + w <= c.width - right;
  const fitsY = y >= top && y + h <= c.height - foot;
  if (fitsX && fitsY) return;
  if (!fitsX) state.view.x = Math.round(clamp(c.width * leftAt, CANVAS_INSET, Math.max(CANVAS_INSET, c.width - w - right)) - lx * sk);
  if (!fitsY) state.view.y = Math.round(clamp(c.height / 3, top, Math.max(top, c.height - h - foot)) - ly * sk);
  applyView(true);
}

/** Zooms about a point of the canvas, so what is under the pointer stays under it. */
function zoomAt(px: number, py: number, factor: number): void {
  if (stage()?.classList.contains("text")) return zoomTextAt(px, py, factor);
  const k = clamp(state.view.k * factor, 0.25, 2);
  const c = ui.canvas.getBoundingClientRect();
  const x = px - c.left;
  const y = py - c.top;
  state.view.x = x - (x - state.view.x) * (k / state.view.k);
  state.view.y = y - (y - state.view.y) * (k / state.view.k);
  state.view.k = k;
  applyView(false);
}

/**
 * Zooms a text map about a point. The map is laid again at the new zoom, so what is under the pointer is not where a
 * scale would put it: the row nearest the pointer is held instead, its place under the pointer kept in proportion to
 * how its type grew or shrank. Where the zoom folds that row away, the row that holds it now is held in its place.
 */
function zoomTextAt(px: number, py: number, factor: number): void {
  // a wheel sends many steps a frame, and each lays the map again, so they are gathered and laid once a frame
  const w = state;
  const held = zooming.get(w);
  if (held) return void ((held.factor *= factor), (held.px = px), (held.py = py));
  zooming.set(w, { px, py, factor });
  requestAnimationFrame(() => {
    const z = zooming.get(w)!;
    zooming.delete(w);
    inWorld(w, () => layZoom(z.px, z.py, z.factor));
  });
}
/** The zoom gathered for each world's text map, waiting for the next frame. */
const zooming = new Map<World, { px: number; py: number; factor: number }>();

function layZoom(px: number, py: number, factor: number): void {
  const st = stage();
  if (!st) return;
  const k = clamp(state.view.k * factor, TEXT_ZOOM.least, TEXT_ZOOM.most);
  if (k === state.view.k) return;
  const dist = (r: DOMRect) => Math.hypot(Math.max(r.left - px, 0, px - r.right), Math.max(r.top - py, 0, py - r.bottom));
  const rows = all<HTMLElement>(".crow", st);
  const near = rows.reduce<HTMLElement | null>((m, r) => (!m || dist(r.getBoundingClientRect()) < dist(m.getBoundingClientRect()) ? r : m), null);
  if (!near) return void ((state.view.k = k), applyView(false));
  const key = (r: HTMLElement) => `${r.dataset.a}|${r.dataset.head ?? ""}`;
  // the row and every row it hangs beneath, as they stand now, so whichever of them is still drawn can be held
  const before = new Map(rows.filter((r) => r === near || prefixesOf(near.dataset.a ?? "").includes(r.dataset.a ?? "\u0000")).map((r) => [key(r), r.getBoundingClientRect()]));
  state.view.k = k;
  applyView(false);
  const now = stage()!;
  const held = [key(near), ...[...before.keys()].reverse()].map((kk) => ({ kk, el: all<HTMLElement>(".crow", now).find((r) => key(r) === kk) })).find((h) => h.el);
  if (!held?.el) return;
  const r0 = before.get(held.kk)!;
  const r1 = held.el.getBoundingClientRect();
  const s = r1.height / (r0.height || 1);
  state.view.x += px - (px - r0.left) * s - r1.left;
  state.view.y += py - (py - r0.top) * s - r1.top;
  applyView(false);
}

/** The writes waiting, one of each kind, so a run of changes writes to the browser's storage once, a moment after the last. */
const keeping: Record<string, ReturnType<typeof setTimeout>> = {};
function keepLater(kind: string, key: string, value: string): void {
  clearTimeout(keeping[kind]);
  keeping[kind] = setTimeout(() => {
    try {
      localStorage.setItem(key, value);
    } catch {}
  }, 150);
}

const viewKey = (): string => `surface.view:${laneKey()}`;
function rememberView(): void {
  // a view is kept only for the body's canvas, since the history is opened afresh on a reload; and what is kept is
  // reckoned now, since by the time the write comes the state may hold the other world
  if (worldNow() !== "body") return;
  const key = viewKey();
  keepLater("view", key, JSON.stringify({ ...state.view, opened: state.opened, w: state.fittedWidth }));
}
/** The view as the reader left it for this scope, if any, so a reload keeps the canvas where it stood. */
function recallView(): void {
  try {
    const kept = JSON.parse(localStorage.getItem(viewKey()) ?? "null");
    if (kept && typeof kept.k === "number") {
      Object.assign(state.view, { x: kept.x, y: kept.y, k: kept.k });
      state.fitted = fitKey();
      // the view was kept at a width, and a pane given another since is fitted again
      state.fittedWidth = typeof kept.w === "number" ? kept.w : 0;
      if (Array.isArray(kept.opened)) state.opened = kept.opened.filter((a: string) => brief(a));
    }
  } catch {}
}

// ### 3.11.2 The history: the same lane and map, over a second body
//
// The body and git's history are two worlds, and each is read in a prose and
// on a canvas of its own, which stand beside each other as programs. Both are
// drawn by the lane's and the canvas's own code, since a second path would keep
// every rule twice. That code reads the shared state, so each world holds a
// state of its own, with the elements it is drawn in, and the history's is set
// in the state's place while something is drawn or done in it. The plate stays
// the body, so it draws inside the body's world.

type WorldName = "body" | "history";
/** Which world the state holds now. */
const worldNow = (): WorldName => state.name;

/**
 * Runs something with a world set as the state, and sets the one that stood back after. Both are the worlds
 * themselves, so nothing is copied, and what is done in one is done in it.
 */
function inWorld<T>(w: World, fn: () => T): T {
  if (state === w) return fn();
  const was = state;
  state = w;
  ui = w.ui;
  try {
    return fn();
  } finally {
    state = was;
    ui = was.ui;
  }
}

/** A frame later, in the world that asked for it: the browser lays a pane out after a draw returns, not during it. */
const frame = (fn: () => void): void => {
  const w = state;
  requestAnimationFrame(() => inWorld(w, fn));
};

/** The light tier the history's leaves are told from, and how far it has been read. */
const past = { status: "none" as "none" | "loading" | "ready" | "failed", said: "", stale: false, pending: null as Promise<void> | null, commits: new Map<string, Commit>() };

/** Whether the state holds the history now. */
const inPast = (): boolean => worldNow() === "history";
/** Whether the history has been read, so its world has a body to draw. */
const gitReady = (): boolean => !!gitWorld.body;

/** Runs something in the body's world: what the plate draws, whichever world the state holds. */
const onBody = <T,>(fn: () => T): T => inWorld(bodyWorld, fn);

/** Runs something in the history's world, where it has been read; otherwise nothing is run. */
const inGit = <T,>(fn: () => T): T | undefined => (gitWorld.body ? inWorld(gitWorld, fn) : undefined);

/** Runs something in a world by its name. */
const inNamed = <T,>(w: WorldName, fn: () => T): T | undefined => (w === "body" ? onBody(fn) : inGit(fn));

/** Where the lane stands alone, which world its one pane reads: a switch at its foot turns it, as the mode did. */
let narrowWorld: WorldName = "body";
/** The world the one pane shows: the history once it has been read, the body until then. */
const narrowShown = (): WorldName => (narrowWorld === "history" && gitReady() ? "history" : "body");

/** The world the pointer last rested in: what it is set to by resting on a world's own prose or canvas, and kept while it rests on anything else. */
let pointerWorld: WorldName = "body";

/**
 * The world the keys act in and the figures draw: wide, the history's while the pointer rests on its prose or its
 * canvas, given back once it rests on the body's; where the lane stands alone, the world its one pane reads.
 */
const keysWorld = (): WorldName => (narrow() ? narrowShown() : pointerWorld === "history" && gitReady() && gitShown() ? "history" : "body");

/** Whether anything of the history stands, so it is read and drawn. */
const gitWanted = (): boolean => (narrow() ? narrowWorld === "history" : ["gitProse", "gitCanvas", "gitStatus"].some(standing));

/** Whether the history's prose or canvas stands on the page now, not given way, so its lane is laid. */
const gitShown = (): boolean => (narrow() ? narrowWorld === "history" : !!(laidAt("gitProse") || laidAt("gitCanvas")));

/** The world an element belongs to: the history's own elements and programs, a figure the world it draws, and the rest the body's. */
function worldOfEl(el: Element | null): WorldName {
  if (!el) return "body";
  const d = gitWorld.ui;
  if (d && [d.scroll, d.canvas, d.crumb, d.pull].some((x) => x.contains(el))) return "history";
  const host = el.closest<HTMLElement>(".host, .phead");
  const k = host?.dataset.slot ?? host?.dataset.head;
  if (k && PROGRAMS[k]?.world) return PROGRAMS[k].world!;
  if (el.closest("#dish, svg.plate")) return "body";
  // the figures, and a phone's foot and the card above it, act in the world the keys belong to
  if (host || el.closest("#sheet, #strips, #card")) return keysWorld();
  return "body";
}

/**
 * Settles the world the state now holds against its body, which may have changed while it was held aside: what no
 * longer stands is let go, what stands whole shows its level, new briefs among them, and the focus falls back to the
 * nearest brief still in the lane.
 */
function settleWorld(): void {
  state.folds = new Map(Array.from(state.folds).filter(([a]) => brief(a)));
  if (!brief(state.scope)) state.scope = "";
  if (!state.folds.has(state.scope)) state.folds.set(state.scope, "whole");
  closeLay();
  if (!inLane(state.focus)) state.focus = nearestInLane(state.focus);
  if (state.picked !== null && !brief(state.picked)) state.picked = null;
  state.opened = state.opened.filter((a) => brief(a));
  state.pointed = null;
}

/**
 * Reads the history: the stories, traced, and the light tier, at the paths the live process answers and the build
 * writes beside the page. A leaf carries only its hash, so its subject is joined from the light tier here, once. The
 * first reading lays the history whole from its root; one read again keeps what the reader had folded and selected
 * where it still stands.
 */
function loadPast(): Promise<void> {
  return (past.pending ??= readPast().finally(() => {
    past.pending = null;
    // a change that came while this reading was under way is read again, since the fetch may have begun before it
    if (past.stale && past.status === "ready" && gitWanted()) void loadPast();
  }));
}

async function readPast(): Promise<void> {
  past.status = "loading";
  past.stale = false;
  drawChooser();
  drawGitWaiting();
  const get = async (path: string) => {
    const r = await fetch(path, { cache: "no-store" });
    // the live process says in a word why there is none; a static host answers with a page of its own, which says nothing
    const said = r.headers.get("content-type") ?? "";
    if (!r.ok) throw new Error(said.startsWith("text/plain") ? await r.text() : "no history was published with this page");
    // a host that answers every path with a page of its own answers this one too, and that is no history
    if (!said.includes("json")) throw new Error("no history was published with this page");
    return r.json();
  };
  try {
    const [stories, light] = (await Promise.all([get("stories.json"), get("history.json")])) as [Body, History];
    past.commits = new Map(light.commits.map((c) => [c.hash, c]));
    stories.briefs.forEach((b) => b.commit && (b.title = past.commits.get(b.commit)?.subject ?? b.commit.slice(0, 7)));
    stories.warnings.forEach((w) => console.warn(w));
    const index = indexBody(stories);
    past.status = "ready";
    const first = !gitWorld.body;
    onBody(() => {
      Object.assign(gitWorld, { body: stories, index });
      // the first reading lays the history whole from its root; one read again stands as the reader left it
      if (first) inWorld(gitWorld, () => arrive(""));
      else {
        inWorld(gitWorld, settleWorld);
        drawAll();
      }
    });
  } catch (e) {
    // a history read before and failing only when read again still stands as it was read
    past.status = gitWorld?.body ? "ready" : "failed";
    past.said = (e as Error).message;
    console.warn(`no history: ${past.said}`);
    // a phone that turned its pane to the history is told why it still shows the body; a history read before and
    // failing only when read again stays as it was read
    if (narrow() && narrowWorld === "history" && !gitWorld?.body) (notice(`No history: ${past.said}`), (narrowWorld = "body"));
    drawGitWaiting();
  } finally {
    drawChooser();
    // git's status tells how far the history has been read, so it is drawn again once the reading ends
    if (standing("gitStatus")) drawWings();
  }
}

/** Reads the history ahead of its being asked for, as the reader reaches for it, so it stands read when it is placed. */
const readAhead = (): void => void ((past.status === "none" || (past.stale && past.status !== "loading")) && loadPast());

/** Where the history stands but has not been read, its prose says so, or why there is none. */
function drawGitWaiting(): void {
  if (!gitWorld.ui || gitWorld.body) return;
  const said = past.status === "failed" ? `No history: ${past.said}` : "Reading the history…";
  gitWorld.ui.lane.innerHTML = gitWanted() ? `<p class="waiting chrome">${esc(said)}</p>` : "";
  gitWorld.ui.crumb.hidden = true;
}

/**
 * The switch at the foot of a phone: where the lane stands alone its one pane reads the body or the history, and the
 * switch turns it. It breathes while the history is being read.
 */
function switchHtml(): string {
  // it stands for what the pane shows, or is about to: the history once read, or while it is being read for the pane
  const on = narrowShown() === "history" || (narrowWorld === "history" && past.status === "loading");
  const busy = past.status === "loading" && on ? " busy" : "";
  const tip = on ? "the history — reading it; press to read the body" : past.status === "failed" ? `the history — none: ${past.said}` : "the history — press to read it";
  return `<span class="switch"><button class="pick mode${on ? " on" : ""}${busy}" data-mode="history" data-tip="${esc(tip)}">${icon("history")}</button></span>`;
}

/** Turns the one pane of a phone to the history or back to the body, reading the history the first time it is asked for. */
function turnNarrow(): void {
  narrowWorld = narrowWorld === "history" ? "body" : "history";
  pointerWorld = narrowWorld;
  // what was chosen and what stood open over the reading were the other world's, so they go
  card.a = null;
  chooser.sheet = null;
  if (narrowWorld === "history" && !gitWorld.body) void loadPast();
  drawAll();
}

/**
 * What git's status tells: how far the history has been read, how much it holds, and what is selected in it, which
 * is where a selection that reaches the body will be shown and let go once it does.
 */
function statusHtml(): string {
  const read = past.status === "loading" ? "reading the history…" : past.status === "failed" ? `no history: ${past.said}` : past.status === "ready" ? "" : "not read yet";
  const held = inGit(() => {
    const commits = state.body!.briefs.filter((b) => b.commit).length;
    const stories = state.body!.briefs.filter((b) => !b.commit && b.address !== "").length;
    const a = standing("gitCanvas") && state.picked !== null ? state.picked : state.focus;
    const b = brief(a);
    const c = b?.commit ? past.commits.get(b.commit) : undefined;
    const sel = b && a !== "" ? `<div class="sel" data-a="${esc(a)}" data-go="${esc(a)}" ${hued(a)}><span class="of dim">selected</span><span class="name">${esc(c?.subject ?? b.title)}</span>${c ? `<span class="said dim">${esc(c.hash.slice(0, 7))} · ${esc(whenOf(c))}</span>` : ""}</div>` : "";
    return `<div class="count">${stories} stories · ${commits} commits</div>${sel}`;
  });
  return `<div class="gstatus chrome">${read ? `<div class="read${past.status === "loading" ? " busy" : ""}">${esc(read)}</div>` : ""}${held ?? ""}</div>`;
}

/**
 * The readings a commit touched, by the body: each file it changed that the body places, as that reading's brief, and
 * a count of what else it changed. Read from the body's world, whichever the state holds.
 */
const touchedKept = { body: null as Body | null, by: new Map<string, { readings: Brief[]; other: number }>() };
function touchedBy(c: Commit): { readings: Brief[]; other: number } {
  const w = bodyWorld;
  // a commit never changes, so what it touched is kept for as long as the body it is read against
  if (touchedKept.body !== w.body) Object.assign(touchedKept, { body: w.body, by: new Map() });
  const kept = touchedKept.by.get(c.hash);
  if (kept) return kept;
  const readings: Brief[] = [];
  let other = 0;
  c.files.forEach((f) => {
    const at = w.body?.briefs.find((b) => b.file === f.path && (b.card || b.address === ""));
    if (at && !readings.includes(at)) readings.push(at);
    else if (!at) other++;
  });
  touchedKept.by.set(c.hash, { readings, other });
  return { readings, other };
}

/** The hue a reading takes in the body, the middle of its slice of the body's wheel, whichever world the state holds. */
const bodyHueVars = (a: string): string => hueVarsIn(bodyWorld, a);

/** When a commit was made, as the page writes it. */
const whenOf = (c: Commit): string => new Date(c.date).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** Who made a commit, when, and its hash, as one line. */
const bylineOf = (c: Commit): string => `${c.author} · ${whenOf(c)} · ${c.hash.slice(0, 7)}`;

/** The readings a commit touched, each in its hue in the body, and a word for what else it changed; nothing where neither. */
function touchedHtml(c: Commit): string {
  const { readings, other } = touchedBy(c);
  const touched = readings.map((r) => `<span class="reading" style="${bodyHueVars(r.address)}">${esc(r.title)}</span>`).join("");
  return touched + (other ? `<span class="also">and ${other} other file${other === 1 ? "" : "s"}</span>` : "");
}

/** A commit in the history's lane: its subject, who made it and when, and the readings it touched, each in its hue. */
function commitHtml(b: Brief, c: Commit, after: number): string {
  const touched = touchedHtml(c);
  return (
    `<article class="brief commit whole${prefixesOf(state.focus).includes(b.address) ? " on" : ""}${b.address === state.focus ? " here" : ""}" data-a="${esc(b.address)}" style="${hueVars(b.address)};--after:${after}px">` +
    `<div class="surface"><h2 class="head"><span class="title">${esc(c.subject)}</span></h2>` +
    `<p class="said chrome">${esc(bylineOf(c))}</p>` +
    (touched ? `<div class="touched chrome">${touched}</div>` : "") +
    `</div></article>`
  );
}

// ## 3.12 Drawing, and drawing again
//
// From here on the functions touch the document. Each draws one thing from the
// state, and drawAll draws them all in order.

type UI = { header: HTMLElement; crumb: HTMLElement; pull: HTMLElement; tip: HTMLElement; areas: HTMLElement; canvas: HTMLElement; dish: HTMLElement; scroll: HTMLElement; content: HTMLElement; lane: HTMLElement; notice: HTMLElement; parts: { gutterL: HTMLElement; gutterR: HTMLElement }; sheet: HTMLElement; card: HTMLElement; strips: HTMLElement; seams: HTMLElement; heads: HTMLElement };
let ui: UI;

const all = <T extends Element>(sel: string, root: ParentNode = document): T[] => Array.from(root.querySelectorAll<T>(sel));
const cssEsc = (s: string): string => s.replace(/["\\]/g, "\\$&");

/** A gutter's width: what an adjunct reads best in, and the least it still reads in. */
const GUTTER = { want: 210, least: 132 };
/** The room beneath the figures that the dock at the foot stands in, above the gap. */
const STRIP = 34;
/** The room the foot keeps clear: the strip's icons with as much above them as below. */
const FOOT = STRIP + 10;
/** How far the dock stands from the foot wide; the boxes end a little above it, so their fades go under the icons. */
const DOCK_FOOT = 14;
/**
 * The room the foot keeps clear of the prose. Wide, it is the strip's own room, since the row of icons spans the page
 * and would otherwise sit on the text. Narrow, it is one gap: the mark is a single round thing over the middle of the
 * prose, and standing over the reading is the whole of what it is for, so the fade is what keeps it readable and the
 * prose keeps the room it would otherwise have lost.
 */
const footRoom = (): number => (narrow() || dockSide() === "left" ? settings.gap : FOOT);
/** Where the prose's fade lies at each edge of the lane: clear from the edge to here, then fading in over the fade setting. */
const RIM = { top: 3, foot: 6 };

/**
 * The band the figures stand in, as tall as the prose reads: from the middle of the fade at the top to the middle
 * of the fade at the foot, where the prose stands half seen, so no figure reaches further up or down than the prose
 * does. It keeps at least one gap at the top, and the strip's room and a gap at the foot.
 */
/**
 * The frame every program stands in wide, the prose as much as a figure: the way down's row across the top, half a gap in
 * from the page's edge, a head's row beneath it, and the box beneath that down to the foot's room, the dock's where it stands at the foot and half a gap
 * where it stands down the left. This is the box's top and height.
 */
function boxFrame(h: number): { top: number; height: number } {
  const t = Math.round(settings.gap / 2);
  const top = WAY.top + WAY.height + WAY.below + HEADROOM;
  return { top, height: Math.max(0, h - top - (dockSide() === "left" ? t : DOCK_FOOT + 24 + 10)) };
}

/**
 * How far the prose's element reaches past its box wide, so its fades run on under the heads' icons above and the dock's
 * below, rather than stopping at the box with a band of bare ground beside the icons that reads as a bar of its own.
 * At the top it reaches a little past its lit space too, into the clear under the way down, as it does past the dock.
 * Its content is padded by the same, so the reading at rest stands in the box as before.
 */
const under = (): { top: number; foot: number } =>
  narrow() ? { top: 0, foot: 0 } : { top: HEADROOM + 6 + 8, foot: dockSide() === "left" ? 0 : 10 + 12 };

/**
 * The way down's row wide: near the page's top edge, since nothing stands above it, with the heads just beneath, and
 * as much clear under it, to the top of a program's lit space, as above it.
 */
const WAY = { top: 17, height: 18, below: 17 + 6 };

/** Where the prose is clear of the top edge: a share of the height, or below the way down to the scope when it stands. */
const rimTop = (h: number): number => Math.max((h * RIM.top) / 100, ui.crumb.hidden ? 0 : ui.crumb.offsetTop + ui.crumb.offsetHeight + 8);

function band(h: number): { top: number; height: number } {
  const s = settings;
  if (!narrow()) return boxFrame(h);
  const top = Math.max(s.gap, rimTop(h) + (h * s.fade) / 2 / 100);
  // the figures clear the dock wide; narrow, the rail stands at the edge and the foot at the middle, so they
  // never meet and the rail reaches as far down as the prose does
  const foot = Math.max(narrow() || dockSide() === "left" ? s.gap : s.gap + STRIP, footRoom() + (h * s.fade) / 2 / 100);
  return { top: Math.round(top), height: Math.max(0, Math.round(h - top - foot)) };
}

/** What stands on the page now: which panes, the gutters beside the prose and how wide, and the rail where the lane stands alone. */
type Fit = Record<PaneName, boolean> & {
  /** the panes that stand, the left first */
  panes: PaneName[];
  gutterL: boolean;
  gutterR: boolean;
  /** the width each gutter stands in */
  gutter: number;
  /** the width the shape stands in as the rail, where the lane stands alone and the reader put it beside the prose */
  rail: number;
  /** the edge the rail stands at */
  railSide: "left" | "right";
};

/**
 * Where the lane stands alone: the one pane the reader chose, and beside the prose the shape as a narrow rail at the
 * edge they put it at, if they asked for it and the lane is left room enough to read in.
 */
function fitsAlone(): Fit {
  const s = settings;
  const pane = byHand() ? s.alone.pane : "lane";
  const w = railWidth();
  const rail = pane === "lane" && s.alone.rail !== null && ui.areas.clientWidth - w - 2 * s.gap >= RAIL.lane ? w : 0;
  return { lane: pane === "lane", canvas: pane === "canvas", dish: false, panes: [pane], gutterL: false, gutterR: false, gutter: 0, rail, railSide: s.alone.rail ?? "left" };
}
/** What stands: where the lane stands alone, its one pane; wide, the row laid by hand. */
const fits = (): Fit => (narrow() ? fitsAlone() : fitsLaid());

/** Places an element at a left and a width in the page's own measure, in whole pixels. */
const put = (el: HTMLElement, x: number, w: number): void => {
  el.style.left = `${Math.round(x)}px`;
  el.style.width = `${Math.round(w)}px`;
};

/** Applies the settings: type registers from zoom and ratio, and where each program stands, wide or alone. */
function drawLayout(): void {
  const s = settings;
  const root = document.documentElement.style;
  const base = 17 * s.zoom;
  // each face is sized to the serif's x-height, so changing the face never changes how large the text reads
  const body = base * sizeOf(s.prose);
  const head = base * sizeOf(s.headings);
  // the lines are spaced from the serif's size, so changing the face never changes the spacing of the lines
  root.setProperty("--leading", `${(base * s.leading).toFixed(2)}px`);
  root.setProperty("--body", `${body.toFixed(2)}px`);
  root.setProperty("--t", `${(head * s.ratio ** 3).toFixed(2)}px`);
  root.setProperty("--h1", `${(head * s.ratio ** 2).toFixed(2)}px`);
  root.setProperty("--h2", `${(head * s.ratio).toFixed(2)}px`);
  root.setProperty("--h3", `${(head * Math.sqrt(s.ratio)).toFixed(2)}px`);
  root.setProperty("--h4", `${head.toFixed(2)}px`);
  root.setProperty("--prose-face", FACE[s.prose].family);
  root.setProperty("--head-face", FACE[s.headings].family);
  // a monospace face is spaced by its grid, so the tightening a proportional heading takes is left out
  root.setProperty("--head-tight", s.headings === "mono" ? "0" : "1");
  root.setProperty("--gap", `${s.gap}px`);
  root.setProperty("--dim", `${s.dim}`);
  root.setProperty("--figure", `${s.figure}px`);
  document.body.classList.toggle("narrow", narrow());
  root.setProperty("--edge", `${s.fade}%`);
  // wide nothing stands over the prose's box, so it keeps no clear rim at its top, only the fade
  root.setProperty("--rim-top", narrow() ? `${RIM.top}%` : "0%");
  // the prose clears the foot by the strip's room, as it clears the way down at the top, so the two fades balance
  root.setProperty("--rim-foot", `${narrow() ? footRoom() : 0}px`);
  // the theme picks a side of every colour; the system setting leaves it to the browser, so nothing flashes
  if (s.theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = s.theme;
  root.setProperty("--headk", `${s.heads}`);
  onBody(tintGround);
  laidNow = null;
  fixedNow = null;
  shapedAt = onBody(shapeWidth);
  if (!narrow()) return drawLaid();
  // where the lane stands alone it reads one world, so its one pane is laid in that world and the other's stand nowhere
  if (worldNow() !== narrowShown()) return void inNamed(narrowShown(), drawLayout);
  unlay();
  const other = (worldNow() === "body" ? gitWorld : bodyWorld).ui;
  [other.scroll, other.canvas, other.crumb].forEach((el) => (el.hidden = true));
  ui.scroll.hidden = false;
  const on = fits();
  const W = ui.areas.clientWidth;
  // a viewport narrower than the measure gives the lane what there is, less what the rail takes: the rail stands at the
  // edge of the page, so it takes the space that stood there rather than a space of its own, and the prose stands in
  // the middle of the room it leaves. The gutters never stand here, since this width is too narrow for them
  const measure = Math.min(s.measure, W - 2 * s.gap - on.rail);
  root.setProperty("--measure", `${measure}px`);
  ui.content.style.gridTemplateColumns = `${measure}px`;
  ui.content.style.columnGap = `${s.gap}px`;
  ui.parts.gutterL.hidden = true;
  ui.parts.gutterR.hidden = true;
  // the lane off is kept laid out of sight rather than hidden, since the shape and the reading line measure it
  ui.scroll.classList.toggle("off", !on.lane);
  put(ui.scroll, on.lane ? (on.railSide === "left" ? on.rail : 0) + (W - on.rail - measure) / 2 : 0, measure);
  // the canvas takes the page whole, edge to edge: there is too little room to spend any of it on a margin, and what
  // falls outside is cut by the viewport as a map is
  ui.canvas.hidden = !on.canvas;
  ui.canvas.classList.toggle("bleed", on.canvas);
  put(ui.canvas, 0, W);
  ui.dish.hidden = true;
  // the rail stands where it will be drawn before anything measures against it, as the way down does
  const rail = hostOf("shape");
  rail.hidden = !on.rail;
  if (on.rail) put(rail, on.railSide === "left" ? 0 : W - on.rail, on.rail);
}

/** What each program stands in on the page now, in the page's own measure: what a drop is aimed at, and what a head stands over. */
const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
/** The gaps between two growing figures of one stack, laid with the stacks, each a height that can be pulled. */
let stackGaps: { c: number; i: number; x: number; w: number; y: number; h: number }[] = [];

/** Lays the row wide: each program at its column's place and width, the prose with its gutters, then the gaps and the heads. */
function drawLaid(): void {
  const s = settings;
  const H = ui.areas.clientHeight;
  const F = boxFrame(H);
  const inFrame = (el: HTMLElement) => ((el.style.top = `${F.top}px`), (el.style.height = `${F.height}px`));
  ui.areas.classList.remove("alone");
  document.documentElement.style.setProperty("--way-top", `${WAY.top}px`);
  boxes.clear();
  // each world's prose and canvas, drawn in elements of its own
  (["body", "history"] as WorldName[]).forEach((w) => {
    const D = (w === "body" ? bodyWorld : gitWorld).ui;
    const p = laidAt(proseKey(w));
    D.scroll.hidden = false;
    const f = proseIn(p?.w ?? proseOwn(w), w);
    // the prose taken away is kept laid out of sight rather than hidden, since the shape and the reading line measure it
    D.scroll.classList.toggle("off", !p);
    put(D.scroll, p?.x ?? 0, p?.w ?? proseOwn(w));
    D.scroll.style.top = `${F.top - under().top}px`;
    D.scroll.style.height = `${F.height + under().top + under().foot}px`;
    if (p) boxes.set(proseKey(w), { x: p.x, y: F.top, w: p.w, h: F.height });
    D.parts.gutterL.hidden = !f.sides[0];
    D.parts.gutterR.hidden = !f.sides[1];
    const inner = [...(f.sides[0] ? [f.gutter] : []), f.measure, ...(f.sides[1] ? [f.gutter] : [])];
    D.content.style.gridTemplateColumns = inner.map((x) => `${Math.round(x)}px`).join(" ");
    D.content.style.columnGap = `${s.gap}px`;
    const c = laidAt(canvasKey(w));
    D.canvas.hidden = !c;
    D.canvas.classList.remove("bleed");
    // a canvas holds its head inside its rim, and its rim is its space, as far past its column as any program's reaches
    if (c) {
      put(D.canvas, c.x - LOT_PAD.x, c.w + 2 * LOT_PAD.x);
      D.canvas.style.top = `${F.top - HEADROOM - LOT_PAD.y}px`;
      D.canvas.style.height = `${F.height + HEADROOM + 2 * LOT_PAD.y}px`;
      boxes.set(canvasKey(w), { x: c.x, y: F.top - HEADROOM, w: c.w, h: F.height + HEADROOM });
    }
    // a world with nothing standing keeps no way down
    if (!p && !c) D.crumb.hidden = true;
  });
  const d = laidAt("plate");
  ui.dish.hidden = !d;
  if (d) (put(ui.dish, d.x, d.w), inFrame(ui.dish), boxes.set("plate", { x: d.x, y: F.top, w: d.w, h: F.height }));
  drawSeams();
  drawHeads();
}

/** Takes the row away where the lane stands alone: no columns, no gaps to pull, no heads, and no figure but the rail. */
function unlay(): void {
  ui.areas.classList.add("alone");
  [bodyWorld.ui.scroll, bodyWorld.ui.canvas, gitWorld.ui.scroll, gitWorld.ui.canvas, ui.dish].forEach((el) => (el.style.top = el.style.height = ""));
  all<HTMLElement>(".host", ui.areas).forEach((el) => (el.hidden = true));
  ui.seams.innerHTML = "";
  ui.heads.innerHTML = "";
  boxes.clear();
  stackGaps = [];
}

/** The element a figure stands in wide, made the first time it is asked for. */
function hostOf(k: string): HTMLElement {
  let el = ui.areas.querySelector<HTMLElement>(`:scope > .host[data-slot="${cssEsc(k)}"]`);
  if (!el) {
    el = document.createElement("section");
    el.className = "slot host";
    el.dataset.slot = k;
    ui.areas.insertBefore(el, ui.seams);
  }
  return el;
}

/**
 * Lays each column of figures: those of fixed size drawn first and measured, the growing ones sharing what is left by
 * the shares the reader pulled them to, evenly until they did. A lone figure has the whole room, centred. The figures
 * stand in the frame every program does, each below a figure above it by a gap and its own head's row.
 */
function drawStacks(): void {
  const s = settings;
  const L = layoutNow();
  const { top, height: room } = band(ui.areas.clientHeight);
  Array.from(slots.keys())
    .filter((k) => k.startsWith("fig:"))
    .forEach((k) => slots.delete(k));
  Array.from(boxes.keys())
    .filter((k) => !isAlone(k))
    .forEach((k) => boxes.delete(k));
  stackGaps = [];
  const shown = new Set<string>();
  laid().cols.forEach((col) => {
    // the plate is a figure where the lane stands alone, but wide it stands alone and is drawn as its own program
    const items = L[col.c].items.filter((it) => WIDGETS[it.k]?.kind === "figure" && !isAlone(it.k));
    if (!items.length) return;
    const W = Math.round(col.w);
    const slotted = items.map((it) => {
      const el = hostOf(it.k);
      const f = WIDGETS[it.k] as Figure;
      shown.add(it.k);
      el.hidden = false;
      el.style.left = `${Math.round(col.x)}px`;
      el.style.width = `${W}px`;
      el.style.top = `${top}px`;
      el.style.height = "";
      if (!f.grow) {
        const html = f.draw(W, items.length === 1 ? room : (room - s.gap - HEADROOM) / 2);
        if (it.k === "plate") setPlate(el, html);
        else el.innerHTML = html;
      }
      return { it, el, f, height: f.grow ? 0 : Math.min(room, el.scrollHeight) };
    });
    const growing = slotted.filter((x) => x.f.grow);
    const left = Math.max(0, room - slotted.reduce((n, x) => n + x.height, 0) - (s.gap + HEADROOM) * (slotted.length - 1));
    const total = growing.reduce((n, x) => n + (x.it.h ?? 1), 0);
    growing.forEach((x) => (x.height = total ? (left * (x.it.h ?? 1)) / total : 0));
    let y = top;
    slotted.forEach((x, i) => {
      const height = Math.round(slotted.length === 1 ? room : x.height);
      x.el.style.top = `${Math.round(y)}px`;
      x.el.style.height = `${height}px`;
      slots.set(`fig:${x.it.k}`, { top: Math.round(y), height });
      boxes.set(x.it.k, { x: col.x, y: Math.round(y), w: col.w, h: height });
      // a slot shorter than a figure can draw in is left empty rather than drawn at a scale below nothing
      if (x.f.grow) x.el.innerHTML = height >= FIGURE_FLOOR ? x.f.draw(W, height) : "";
      if (x.it.k === "tree") fitTree(x.el);
      const next = slotted[i + 1];
      if (next && x.f.grow && next.f.grow) stackGaps.push({ c: col.c, i: L[col.c].items.indexOf(x.it), x: col.x, w: col.w, y: y + height, h: s.gap });
      y += height + s.gap + HEADROOM;
    });
  });
  all<HTMLElement>(".host", ui.areas).forEach((el) => (el.hidden = !shown.has(el.dataset.slot!)));
  drawSeams();
  drawHeads();
}

/** Draws one figure again where it already stands, for what changes with the focus or the pointer. */
/**
 * The width the tree's rows need, every name on one line, measured as it is laid. Unpulled the tree takes it up to a
 * most, past which a long name is cut or wraps; pulled it takes it up to the pull, as wide as its longest name at
 * the widest. Its rows change with the folds and the scope rather than with each step, so the row is laid again
 * only when the need has changed.
 */
let treeNeed = 280;
const TREE_WIDTH = { least: 120, most: 320, widest: 640 };
/** The rows the tree was last measured with, so a tree laid again with the same rows is not measured again. */
let treeMeasured = "";
function fitTree(el: HTMLElement): void {
  const tree = el.querySelector<HTMLElement>(".tree");
  if (!tree) return;
  // the focus moving lays the tree again with the same rows, and their width cannot have changed
  // and only then: a name renamed, the faces loaded late, the sprouts, the theme's weight or the zoom each change it
  const rows = [tree.className, Array.from(tree.querySelectorAll<HTMLElement>(".row"), (r) => r.dataset.a).join(","), tree.textContent, settings.treeSprouts, settings.theme, settings.zoom, document.fonts.status, document.fonts.size].join("|");
  if (rows === treeMeasured) return;
  treeMeasured = rows;
  // what the rows need is every name on one line, so an open tree, whose names wrap, is measured as a dense one
  const open = tree.classList.contains("open");
  tree.classList.remove("open");
  tree.style.width = "max-content";
  tree.style.maxWidth = "none";
  const need = Math.ceil(clamp(tree.getBoundingClientRect().width + 2, TREE_WIDTH.least, TREE_WIDTH.widest));
  tree.style.width = "";
  tree.style.maxWidth = "";
  if (open) tree.classList.add("open");
  if (Math.abs(need - treeNeed) <= 2) return;
  treeNeed = need;
  requestAnimationFrame(drawAll);
}

/** The markup each figure was last drawn from, so one drawn again differing only in its attributes is patched in place. */
const drawnFrom = new WeakMap<HTMLElement, { html: string; first: Element | null }>();
const unattributed = (html: string): string => html.replace(/<([a-zA-Z][\w-]*)(?:\s+[^>]*?)?(\/?)>/g, "<$1$2>");

/**
 * Draws a figure's markup into its host. Where it differs from what stands only in its attributes, as the tree does when
 * the focus steps to a sibling, the attributes are set in place: building the tree again laid out every row on every step,
 * which a slower machine feels as a stall each time the reading crosses into another brief. The tree's line drawing,
 * set in after the markup, is passed over, and anything else that differs builds the figure again.
 */
function drawMarkup(el: HTMLElement, html: string): void {
  // what was drawn counts only while it still stands: anything else that wrote the host leaves it to be drawn whole
  const kept = drawnFrom.get(el);
  const was = kept && el.contains(kept.first) ? kept.html : undefined;
  if (was !== undefined && was !== html && unattributed(was) === unattributed(html)) {
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const want = Array.from(tpl.content.querySelectorAll("*"));
    const have = Array.from(el.querySelectorAll("*")).filter((e) => !e.closest("svg.lines"));
    if (want.length === have.length && want.every((w, i) => w.tagName === have[i].tagName)) {
      // a style the markup does not set is the page's own, set after it is drawn, and is left where it stands
      want.forEach((w, i) => {
        const h = have[i];
        for (const { name, value } of Array.from(w.attributes)) if (h.getAttribute(name) !== value) h.setAttribute(name, value);
        for (const { name } of Array.from(h.attributes)) if (!w.hasAttribute(name) && name !== "style") h.removeAttribute(name);
      });
      return void drawnFrom.set(el, { html, first: kept!.first });
    }
  }
  if (was !== html) el.innerHTML = html;
  drawnFrom.set(el, { html, first: el.firstElementChild });
}

function drawHosted(k: string): void {
  const el = hostOf(k);
  const at = slots.get(`fig:${k}`);
  const f = WIDGETS[k];
  const col = laidAt(k);
  if (el.hidden || !at || !col || f?.kind !== "figure") return;
  if (k === "plate") setPlate(el, f.draw(Math.round(col.w), at.height));
  else if (k === "tree") drawMarkup(el, f.draw(Math.round(col.w), at.height));
  else el.innerHTML = f.draw(Math.round(col.w), at.height);
  // the tree's water is measured from its rows, which only stand once it is laid
  if (k === "tree") fitTree(el), drawLaser();
  // a figure of fixed size takes the height it needs, so one that now needs another lays its stack again
  if (!f.grow) {
    el.style.height = "";
    const need = el.scrollHeight;
    el.style.height = `${at.height}px`;
    if (Math.abs(need - at.height) > 1) drawStacks();
  }
}

/**
 * The gaps that can be pulled: between two columns where either side can be pulled, at either edge of the row beside
 * one that can, and between two growing figures of a stack. Nothing is drawn for them but the pointer saying so.
 */
function drawSeams(): void {
  const L = layoutNow();
  const pulls = (c: number | null) => c !== null && pullable(L[c]);
  const reach = 24;
  const html = laid().spaces.flatMap((sp, j) => {
    if (!pulls(sp.left) && !pulls(sp.right)) return [];
    // an edge may be wide where the room stands at the edges, so it is taken hold of beside the column it sizes
    const w = Math.max(8, Math.min(reach, sp.w));
    const x = sp.left === null ? sp.x + sp.w - w : sp.right === null ? sp.x : sp.x + (sp.w - w) / 2;
    return [`<div class="seam" data-seam="${j}" style="left:${Math.round(x)}px;width:${Math.round(w)}px"></div>`];
  });
  stackGaps.forEach((g) =>
    html.push(`<div class="seam v" data-vseam="${g.c}:${g.i}" style="left:${Math.round(g.x)}px;width:${Math.round(g.w)}px;top:${Math.round(g.y)}px;height:${Math.max(8, Math.round(g.h))}px"></div>`),
  );
  ui.seams.innerHTML = html.join("");
}

/** The program whose head the pointer is near, so it shows. */
let nearHead: string | null = null;

/** Where a program's head stands: in its own row, just above its box. */
/**
 * The programs drawn in a rim of their own, the canvases, hold their head inside it, inset from the rim as their nodes
 * are, so its icons stand balanced in the rim rather than on its line; the rest stand under a head above their box.
 */
const INSIDE = new Set(["canvas", "gitCanvas"]);
/** How far a lit space, and a canvas's rim, reaches past a program's head and box, so the head's icons stand inside it. */
const LOT_PAD = { x: 8, y: 6 };
/** How far in from a canvas's rim its head's icons stand, at the sides and the top alike. */
const HEAD_INSET = 10;
const headTop = (k: string, b: { y: number }): number => (INSIDE.has(k) ? b.y - LOT_PAD.y + HEAD_INSET - 6 : b.y - HEADROOM);
const headSide = (k: string): number => (INSIDE.has(k) ? HEAD_INSET - LOT_PAD.x : 0);

/**
 * The heads: a thin row along each program's top edge, its grip at the left and the program's own settings after it.
 * It shows only while the pointer is near that edge, since a reader with a mouse resting on the prose would otherwise
 * read under it the whole time.
 */
function drawHeads(): void {
  const lit = ui.heads.querySelector<HTMLElement>(".lot.lit")?.dataset.lot;
  const lots = Array.from(boxes)
    .map(([k, b]) => {
      // every program's space reaches a little past its head and box, so its icons stand inside it; a canvas's is its rim
      const p = LOT_PAD;
      const top = (INSIDE.has(k) ? b.y : headTop(k, b)) - p.y;
      return `<div class="lot${INSIDE.has(k) ? " rim" : ""}${k === lit ? " lit" : ""}" data-lot="${esc(k)}" style="left:${Math.round(b.x - p.x)}px;top:${top}px;width:${Math.round(b.w + 2 * p.x)}px;height:${Math.round(b.y + b.h + p.y - top)}px"></div>`;
    })
    .join("");
  ui.heads.innerHTML = lots + Array.from(boxes)
    .map(
      ([k, b]) =>
        `<div class="phead${k === nearHead ? " near" : ""}${PROGRAMS[k].world === "history" ? " git" : ""}" data-head="${esc(k)}" style="left:${Math.round(b.x + headSide(k))}px;top:${headTop(k, b)}px;width:${Math.round(b.w - 2 * headSide(k))}px">` +
        (byHand() ? `<button class="grip" data-grip="${esc(k)}" data-tip="${esc(`${PROGRAMS[k].name} — drag to move it, or hold alt and drag anywhere on it`)}">${programIcon(k)}</button>` : "") +
        `<span class="own">${headSettings(k)}</span>${headDepth(k)}</div>`,
    )
    .join("");
}

/** An act standing in a head: its glyph alone, as every head's settings are, with what it does and its key in the tip. */
function headAct(id: string): string {
  const act = ACTIONS[id];
  if (!act?.mark) return "";
  const k0 = act.keys[0];
  const key = k0 ? ` (${k0.shift ? "shift " : ""}${k0.key})` : "";
  return `<span class="pick deed${act.can() ? "" : " off"}" data-act="${esc(id)}" data-tip="${esc(act.label() + key)}"><svg class="icon" viewBox="0 0 16 16">${act.mark()}</svg></span>`;
}

/** The depth a world is unfolded to, which is its own, so the head of each of its prose and canvas carries it at its right end. */
function headDepth(k: string): string {
  if (!["prose", "gitProse", "canvas", "gitCanvas"].includes(k)) return "";
  return inNamed(PROGRAMS[k].world ?? "body", () => (state.body ? depthHtml() : "")) ?? "";
}

/** Whether what is selected is the head of a map drawn from the scope, where out goes out of the scope itself. */
const atScopeHead = (): boolean => mapRoot() !== "" && state.picked === mapRoot() && state.onHead;

/** The act in a canvas's head that sets where it is drawn from, the root of its world or its scope, as the plate's does. */
function mapFromAct(w: "body" | "history"): string {
  const on = settings.mapFrom[w] === "scope";
  const tip = on ? "draws the reading you are scoped to — press to draw from the root" : "draws from the root — press to draw only the reading you are scoped to";
  return `<button class="pick${on ? " on" : ""}" data-toggle="from:${w}" data-tip="${esc(tip)}">${icon("scoped")}</button>`;
}

/** A program's own settings, which stand in its head: the prose's gutters, the canvas's face and the way its root runs. */
/**
 * A setting of a few values that one program or one part of the page holds, pressed where it stands to its next value:
 * lit where it stands away from where a reader starts, and its tip saying what it is now and what a press makes it.
 */
function switchPress(key: Switch["key"], glyph: string, said: Record<string, string>): string {
  const w = SWITCHES.find((x) => x.key === key)!;
  const now = settings[key] as string | number;
  const next = w.values[(w.values.indexOf(now) + 1) % w.values.length];
  const tip = `${said[String(now)]} — press for ${said[String(next)]}`;
  return `<button class="pick${now !== DEFAULTS[key] ? " on" : ""}" data-set="${key}" data-value="${next}" data-tip="${esc(tip)}">${icon(glyph)}</button>`;
}

function headSettings(k: string): string {
  const w = PROGRAMS[k]?.world ?? "body";
  // a canvas's acts are its world's, so what they say is reckoned there
  if (k === "canvas" || k === "gitCanvas") {
    const on = settings.follow[w];
    const tip = on ? "follows where you are as you move — press to keep the view where you leave it" : "keeps the view where you leave it — press to follow where you are as you move";
    const nesting = switchPress("tree", "nesting", { spine: "a level hangs from a spine", thread: "a thread runs through a level's rows" });
    return (inNamed(w, () => headAct("face") + headAct("trunk") + headAct("nodes")) ?? "") + nesting + mapFromAct(w) + `<button class="pick${on ? " on" : ""}" data-toggle="follow:${w}" data-tip="${esc(tip)}">${icon("follow")}</button>`;
  }
  if (k === "plate") {
    const on = settings.plate === "scope";
    const tip = on ? "draws the reading you are scoped to — press to draw the body whole" : "draws the body whole — press to draw only the reading you are scoped to";
    const scope = `<button class="pick${on ? " on" : ""}" data-toggle="plate" data-tip="${esc(tip)}">${icon("scoped")}</button>`;
    // the grain is a choice only where a cell per brief can be seen at all; smaller, the plate is files alone
    if (!onBody(() => plateDrawnAt >= 80 && briefsFit(plateDrawnAt))) return scope;
    const files = settings.plateGrain === "file";
    const gtip = files ? "a cell per file — press for a cell per brief" : "a cell per brief — press for a cell per file";
    return scope + `<button class="pick${files ? " on" : ""}" data-toggle="grain" data-tip="${esc(gtip)}">${icon("files")}</button>`;
  }
  if (k === "shape") {
    const wide = settings.shapeRoom === "wide";
    const tip = wide ? "the blocks stand wide — press to draw them as narrow as a scrollbar" : "the blocks stand as narrow as a scrollbar — press to draw them wide";
    return `<button class="pick${wide ? " on" : ""}" data-toggle="shapeRoom" data-tip="${esc(tip)}">${icon("spaced")}</button>`;
  }
  if (k === "tree") {
    const open = settings.treeRoom === "open";
    const tip = open ? "rows stand apart and names wrap — press to draw them close" : "rows stand close and names are cut — press to give them room";
    const shown = settings.treeSprouts === "shown";
    const whole = settings.treeWhole === "whole";
    const levels = settings.treeLevels === "unfolded";
    const ltip = levels ? "a level folded in the lane stands as its figure beneath the brief above — press to list every row the lane holds" : "every row the lane holds is listed — press to draw a level folded in the lane as its figure, so the levels unfolded are seen alone";
    const wtip = whole ? "every step of the way stands among its level, the whole in view — press to show the way alone" : "the way alone, a level opened by its count — press to stand every step among its level";
    const stip = shown ? "a folded row draws what it hides beneath it — press to draw the rows alone" : "the rows alone — press to draw beneath a folded row what it hides";
    return (
      `<button class="pick${open ? " on" : ""}" data-toggle="room" data-tip="${esc(tip)}">${icon("spaced")}</button>` +
      `<button class="pick${shown ? " on" : ""}" data-toggle="sprouts" data-tip="${esc(stip)}">${icon("sprout")}</button>` +
      `<button class="pick${whole ? " on" : ""}" data-toggle="whole" data-tip="${esc(wtip)}">${icon("whole")}</button>` +
      `<button class="pick${levels ? " on" : ""}" data-toggle="levels" data-tip="${esc(ltip)}">${icon("levels")}</button>`
    );
  }
  if (k !== "prose" && k !== "gitProse") return "";
  const g = settings.gutters[w];
  const line = switchPress("line", "line", { middle: "the reading line stands at the middle", ends: "the reading line eases onto the opening and the last brief" });
  const flick = shownHere("flick") ? switchPress("flick", "flick", { "1": "a flick of the wheel carries on", "0": "the wheel moves only as far as it turns" }) : "";
  return line + flick + ([0, 1] as const)
    .map((i) => {
      const side = i ? "right" : "left";
      const tip = `the links in the gutter at the ${side} — press to ${g[i] ? "take them away" : "stand them there"}`;
      return `<button class="pick gutter-pick${g[i] ? " on" : ""} side-${i ? "r" : "l"}" data-gutter="${w}:${i}" data-tip="${esc(tip)}">${icon("links")}</button>`;
    })
    .join("");
}

/** Which program's head shows: the program the pointer is anywhere on, its head's row or its box. */
function headNear(x: number, y: number): string | null {
  const r = ui.areas.getBoundingClientRect();
  const px = x - r.left;
  const py = y - r.top;
  // a gap between two figures of a stack is pulled there, so no head shows over it
  if (stackGaps.some((g) => px >= g.x && px <= g.x + g.w && py >= g.y && py <= g.y + Math.max(8, g.h))) return null;
  for (const [k, b] of boxes) {
    const top = headTop(k, b);
    if (px >= b.x && px <= b.x + b.w && py >= top && py <= b.y + b.h) return k;
  }
  return null;
}

/** The program standing under a point, for a drag that takes hold of it anywhere. */
function programAt(x: number, y: number): string | null {
  const r = ui.areas.getBoundingClientRect();
  const px = x - r.left;
  const py = y - r.top;
  for (const [k, b] of boxes) if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return k;
  return null;
}

/**
 * Where a program dragged would land, judged against the row as it stands, the program in its place: over its own place
 * nothing changes, so the row never moves out from under a still pointer. Over the dock it is taken away. Over another
 * column it goes beside it, at the side of the half the pointer is in; a figure over the middle of a column of figures
 * goes into that stack, above or below the figure the pointer is on. In a gap it goes there, as a column of its own.
 */
function zoneAt(x: number, y: number, k: string, from: Column[]): Zone | null | "stay" {
  const over = document.elementFromPoint(x, y) as HTMLElement | null;
  // the dock is judged against the row before the drag, since the row as it stands may already be without the program
  if (over?.closest(".dock")) return whereIs(k, from) && from.reduce((n, c) => n + c.items.length, 0) > 1 ? { kind: "dock" } : null;
  const r = ui.areas.getBoundingClientRect();
  const px = x - r.left;
  const py = y - r.top;
  if (px < 0 || py < 0 || px > r.width || py > r.height) return null;
  const L = layoutNow();
  const mine = whereIs(k, L);
  const col = laid().cols.find((c) => px >= c.x && px <= c.x + c.w);
  if (col) {
    const items = L[col.c].items;
    const rx = (px - col.x) / col.w;
    const figures = !isAlone(k) && !items.some((it) => isAlone(it.k));
    if (figures && rx > 0.25 && rx < 0.75) {
      const on = items.find((it) => {
        const b = boxes.get(it.k);
        return b && py >= b.y - HEADROOM && py <= b.y + b.h;
      });
      if (!on || on.k === k) return "stay";
      const b = boxes.get(on.k)!;
      return { kind: "stack", target: on.k, after: py > b.y + b.h / 2 };
    }
    if (mine && mine.c === col.c && items.length === 1) return "stay";
    return { kind: "col", at: col.c + (rx > 0.5 ? 1 : 0) };
  }
  const sp = laid().spaces.find((g) => px >= g.x && px <= g.x + g.w);
  if (!sp) return "stay";
  // past the last column standing, a new one stands just after it, before any that gave way, which would otherwise
  // leave it the furthest out and the first to give way again
  return { kind: "col", at: sp.right ?? (laid().cols.length ? laid().cols[laid().cols.length - 1].c + 1 : L.length) };
}

/**
 * Lays the row with a program dragged where it would land, live: over the dock the row without it, nowhere the row as it
 * stood before the drag, and anywhere else the program in its place, keeping the width it was pulled to.
 */
function showMove(k: string, z: Zone | null, from: Column[], w: number | undefined): boolean {
  ui.strips.querySelector(".dock")?.classList.toggle("taking", z?.kind === "dock");
  const L = layoutNow();
  let next = !z ? from : z.kind === "dock" ? without(L, k) : dropped(L, k, z);
  const at = whereIs(k, next);
  if (z && at && w && next[at.c].items.length === 1 && !next[at.c].w) next = next.map((c, i) => (i === at.c ? { ...c, w } : c));
  if (JSON.stringify(next) === JSON.stringify(L)) return false;
  settings.layout = next;
  // the program held shows its head wherever it lands, so the reader sees which it is
  nearHead = k;
  drawAll();
  return true;
}

/**
 * Pulls a gap across: between two columns it trades width between them, and the rest of the row stands still; at an
 * edge it sizes the column beside it alone, twice as fast where the row is centred, since the row then draws in from
 * both sides and the edge would otherwise lag the pointer. A figure is never pulled, so beside one only the other moves.
 */
function pullSeam(left: number | null, right: number | null, dx: number, start: Map<number, number>): void {
  const L = layoutNow().map((c) => ({ ...c }));
  const pulls = (c: number | null): c is number => c !== null && pullable(L[c]);
  const w0 = (c: number) => start.get(c) ?? colOwn(L[c]);
  const least = (c: number) => colLeast(L[c]);
  const edge = settings.room === "centred" ? 2 : 1;
  if (left !== null && right !== null) {
    if (pulls(left) && pulls(right)) {
      const total = w0(left) + w0(right);
      const lw = clamp(w0(left) + dx, least(left), total - least(right));
      L[left].w = Math.round(lw);
      L[right].w = Math.round(total - lw);
    } else if (pulls(left)) L[left].w = Math.round(Math.max(least(left), w0(left) + dx));
    else if (pulls(right)) L[right].w = Math.round(Math.max(least(right), w0(right) - dx));
  } else if (pulls(right)) L[right].w = Math.round(Math.max(least(right), w0(right) - dx * edge));
  else if (pulls(left)) L[left].w = Math.round(Math.max(least(left), w0(left) + dx * edge));
  keepWidths(L);
}

/** Pulls the gap between two growing figures of a stack, trading height between them; their shares are kept as the heights they stand at. */
function pullStack(c: number, i: number, dy: number, start: number[]): void {
  const L = layoutNow().map((col) => ({ ...col, items: col.items.map((it) => ({ ...it })) }));
  const items = L[c]?.items;
  if (!items) return;
  const growing = items.map((it, j) => ({ it, j })).filter((x) => (WIDGETS[x.it.k] as Figure)?.grow);
  growing.forEach((x, n) => (x.it.h = start[n]));
  const a = growing.findIndex((x) => x.j === i);
  const up = growing[a];
  const down = growing[a + 1];
  if (!up || !down) return;
  const total = start[a] + start[a + 1];
  // two figures too short to keep the floor between them are not pulled at all
  if (total < 2 * FIGURE_FLOOR) return;
  const h = clamp(start[a] + dy, FIGURE_FLOOR, total - FIGURE_FLOOR);
  up.it.h = Math.round(h);
  down.it.h = Math.round(total - h);
  settings.layout = L;
}

/** Draws the lane whole and lays the adjuncts beside it; the header says where the lane is scoped. */
function drawLane(): void {
  drawCrumb();
  ui.lane.innerHTML = laneHtml();
  alignEnds();
  drawAdjuncts();
  drawCanvas();
  rememberLane();
  if (narrow()) return;
  // the shape is as wide as it draws, and a gutter stands only where it holds something; both are decided by the lane's
  // rows and folds, so where those changed either the row is laid again, and the gutters drawn in it
  const w = inPast() ? "history" : "body";
  const empty = gutterBare(w);
  const gutters = empty.some((x, i) => x !== gutterEmpty[w][i]);
  if (gutters) gutterEmpty[w] = empty;
  if (gutters || (state === bodyWorld && shapeWidth() !== shapedAt)) {
    drawLayout();
    alignEnds();
    drawAdjuncts();
  }
}

/** The shape's width the row was last laid with. */
let shapedAt = 0;

/** How far the lane scrolls, as a share of its height, while the reading line eases between an end and the middle. */
const EASE_RUN = 0.35;
/** How far wide the opening stands below the top of its box, so its title has as much room above it as beneath. */
const OPENING_ROOM = 16;


/**
 * The room above and below the lane. With the line at the middle, half a screen at either end, so the first brief and
 * the last can both reach it. With the line easing to the ends, just enough that, scrolled to the top, the opening's
 * heading stands level with the first cell of the shape, and scrolled to the bottom, the last block stands level with
 * its last cell, so the shape stands balanced. The shape draws the room at its own scale, and the scale depends on the
 * room, so it is settled in a few steps.
 */
function alignEnds(): void {
  const h = ui.scroll.clientHeight;
  const c0 = ui.content.getBoundingClientRect().top;
  const P0 = parseFloat(ui.content.style.paddingTop) || 0;
  const articles = all<HTMLElement>(".brief", ui.lane);
  const opening = articles[0];
  const last = articles.at(-1);
  const blocks = last ? all<HTMLElement>(":scope > *:not(.surface):not(.act), :scope > .surface > *:not(.act)", last) : [];
  const off = opening ? opening.getBoundingClientRect().top - c0 - P0 : 0; // the heading's margin collapses through the opening
  // the line reaches the last thing of the reading at the bottom, a card as much as a brief, since a step stops on it
  const reached = all<HTMLElement>(".brief, .card", ui.lane).at(-1);
  const lastTop = reached ? readTop(reached) - c0 - P0 : 0;
  const lane = (blocks.at(-1) ?? last)?.getBoundingClientRect().bottom ?? c0;
  const laneH = lane - c0 - P0;
  const tail = ui.lane.getBoundingClientRect().bottom - lane;
  let P = h / 2;
  let B = h / 2;
  if (settings.line === "ends") {
    // the shape's own room, in its column or as the rail; with no shape drawn, the room a lone figure would have
    const slot = slots.get(narrow() ? "rail" : "fig:shape") ?? band(h);
    // level with the shape's first cell. Narrow, never in the fade: the opening stands where the fade is half gone.
    // Wide, the fade is lifted at the top, so the opening stands just in the box: as far below the heads' icons as the
    // prose stands below its title, so the title has as much room above as beneath
    const clear = narrow() ? (h * settings.fade) / 2 / 100 : OPENING_ROOM;
    // the shape is levelled with only where it heads its column, so a shape low in a stack never pushes the opening down
    const boxTop = ui.scroll.offsetTop + under().top;
    const heads = narrow() || slot.top <= boxTop;
    const first = under().top + (heads ? Math.max(slot.top - boxTop + SHAPE.inset, clear) : clear);
    for (let i = 0; i < 6; i++) {
      const k = (slot.height - 8) / (P + laneH + tail + B);
      P = Math.max(0, first / (1 - k) - off);
      B = Math.max(0, h - tail - first - (P + laneH) * k);
    }
  }
  // the browser anchors the scroll against a change of room above; a lane at its top stays at its top. A lane gliding
  // to a going is not at its top but leaving it: pinned there, the glide's first frame, still at nought, was held and
  // the glide cancelled, so a going from the top of a reading to a brief far down it stayed at the top. It is aimed
  // again instead, where the room above has changed under it
  const gliding = holding !== null && holding === state.focus;
  const atTop = ui.scroll.scrollTop === 0 && !gliding;
  const before = ui.content.style.paddingTop;
  ui.content.style.paddingTop = `${Math.round(P)}px`;
  ui.content.style.paddingBottom = `${Math.round(B) + under().foot + state.hang}px`;
  if (atTop) ui.scroll.scrollTop = 0;
  else if (gliding && ui.content.style.paddingTop !== before) scrollToFocus(true);
  const sMax = Math.max(0, ui.scroll.scrollHeight - h);
  state.ends.top = Math.round(P) + off + 24;
  state.ends.bottom = Math.max(h / 2, Math.round(P) + lastTop + 24 - sMax);
  drawFade();
}

/** How far the reading line stands from an end: 0 at it, 1 once a stretch of scrolling away. */
const eased = (d: number): number => {
  const t = clamp(d / (ui.scroll.clientHeight * EASE_RUN), 0, 1);
  return t * t * (3 - 2 * t);
};
const fromTop = (s: number): number => (settings.line === "ends" ? eased(s) : 1);
const fromBottom = (s: number): number => (settings.line === "ends" ? eased(ui.scroll.scrollHeight - ui.scroll.clientHeight - s) : 1);

/** The reading line's height in the scroll box at a scroll: the middle, or, easing to the ends, on the opening at the top and the last brief at the bottom. */
const lineAt = (s: number): number => {
  const mid = ui.scroll.clientHeight * 0.5;
  return mid + (state.ends.top - mid) * (1 - fromTop(s)) + (state.ends.bottom - mid) * (1 - fromBottom(s));
};

/** The fades at the edges come in with the line, so nothing is faded at an end before anything stands beyond it. */
const drawFade = (): void => {
  const s = ui.scroll.scrollTop;
  ui.scroll.style.setProperty("--lift", fromTop(s).toFixed(3));
  ui.scroll.style.setProperty("--drop", fromBottom(s).toFixed(3));
};

/** The scroll that brings a height in the lane to its reading line; the line moves with the scroll, so it is found by halving. */
function scrollFor(y: number): number {
  let lo = 0;
  let hi = Math.max(0, ui.scroll.scrollHeight - ui.scroll.clientHeight);
  if (lo + lineAt(lo) >= y) return lo;
  if (hi + lineAt(hi) <= y) return hi;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (m + lineAt(m) < y) lo = m;
    else hi = m;
  }
  return hi;
}

/** How many cells of the trail the way down shows before it is cut at its root, the oldest going first. */
const TRAIL_SHOWN = 16;

/** A cell's glyph: a going is a small block, a scoping a chevron down or up, a link the link glyph. */
const CELL: Record<Move, string> = {
  go: `<svg viewBox="0 0 10 10"><rect x="2" y="2" width="6" height="6" rx="1.2" fill="currentColor" stroke="none"/></svg>`,
  in: `<svg viewBox="0 0 10 10"><path d="M2 3.5 5 6.5 8 3.5"/></svg>`,
  out: `<svg viewBox="0 0 10 10"><path d="M2 6.5 5 3.5 8 6.5"/></svg>`,
  link: `<svg viewBox="0 0 16 16">${ICON.links}</svg>`,
};
/** One cell of the trail, wherever it is drawn: a press that goes back to before that move. */
const hopCell = (h: Hop): string => `<span class="cell ${h.kind}" data-a="${esc(h.to)}" data-hop="${state.trail.indexOf(h)}" ${hued(h.to)}>${CELL[h.kind]}</span>`;

/** What a move was, in a word or two. */
const said = (h: Hop): string => ({ go: "went to", in: "scoped into", out: "scoped out to", link: "followed a link to" })[h.kind];

/**
 * The way down stands over the lane, level with the prose's edge, in the clear room above where the prose fades, and
 * carries two runs on one line. First how here is placed: the levels above the scope as faint names, each a press that
 * widens the scope to it, and the scope root a step darker, since the reader stands in it. Then, spaced away, how the
 * reader came here: a cell per move, oldest first, a going, a scoping in or out, or a link, each in the hue of where it
 * went and each a press that lays the lane back as it stood before it; too long, it is cut at its root. The trail shows
 * only once a move has been made, so an unscoped lane with no trail has no way down at all.
 */
function drawCrumb(): void {
  // wide, git has no way down of its own, only its folding, which stands in its programs' heads
  if (!narrow() && state === gitWorld) return void (ui.crumb.hidden = true);
  const S = state.scope;
  // the trail's cells are small targets, and every move a reader makes is already in the browser's history, so where
  // the lane stands alone the platform's own back gesture is the trail and a better one
  const trail = narrow() ? [] : state.trail.filter((h) => brief(h.to));
  // narrow, the depth leaves the line: its cells crowd the placement, and unfolding a scope six levels deep is not
  // something a phone wants offered
  // wide, it is each world's own, and stands in the head of each of its prose and canvas
  const depth = "";
  // undo has no home on a phone, where a reader takes the platform's own back gesture rather than looking for a button
  const back = narrow() ? "" : badgeHtml("undo", undefined, true);
  // the run of levels goes down to the brief in focus, not only to the scope: a reader scrolling into a brief has its
  // heading off the screen, and the address of where they stand is what the line is for
  const body = state !== gitWorld;
  // a reading is a file: the root, or a placed file's root. Git has no files, and there the run to the scope reads as one
  const reading = (a: string): boolean => (body ? a === "" || isCard(brief(a)) : depthOf(a) <= depthOf(S));
  // among files alone, the run names only the readings on the way, and where the focus stands inside the last of them
  // it is told by its number after it, which says where without spending a name on it
  const files = body && settings.crumb === "file";
  const run = prefixesOf(state.focus).filter((a) => !files || reading(a));
  // wide, it stands across the page whatever stands in the row, since git's programs read the body's scope too
  ui.crumb.hidden = run.length < 2 && S === "" && trail.length === 0 && back === "";
  // narrow, the whole run would cut every name to a letter, so it keeps the level above and stands for the rest with
  // one mark, as the trail is cut at its root; the way out a level at a time is the badge beside it
  // where the focus stands inside the reading open, it keeps that reading rather than the level above, since a section
  // within it is drawn as its number alone and says nothing without the reading's name before it
  const inside = run.includes(S) && run.includes(state.focus) && depthOf(state.focus) > depthOf(S);
  const kept = narrow() && run.length > 2 ? (inside ? [S, state.focus] : run.slice(-2)) : run;
  const above = run.length - kept.length;
  // the run says what each step is and where it stands, each by one means, and no shape is drawn around any of them.
  // The weight says the kind: a reading stands bold, a section at normal weight with its number before it, as the lane
  // numbers it. The ink says where: what is above the reading open stands muted, the sections within it fainter, and
  // the head, what the reader is looking at, takes full ink, underlined in its branch's hue where it opens onto a
  // reading of its own, as a link that can be followed is. The mark before a step says what going to it crosses: a
  // chevron within a file, and a slash in the hue of the reading entered at a file's boundary, which is a door.
  const numbered = (a: string): string => {
    const b = brief(a);
    return b && body && !reading(a) ? numberIn(b, scopeFor(a)) : "";
  };
  // narrow, the line has no room for the reading open's status and its bar
  // the root, where every way down begins, is the whole wheel and is drawn as it, a ring, its name told on pointing;
  // a section within the reading open is its number alone, since the reading's name already says where it stands and
  // the head keeps its title, so a deep address reads as one reading and a number
  const step = (a: string): string => {
    const head = a === state.focus;
    const where = depthOf(a) < depthOf(S) ? "above" : a === S ? "root" : "in";
    const n = numbered(a);
    const ring = body && a === "";
    const bare = where === "in" && !head && n !== "";
    const cls = ["step", reading(a) ? "scope" : "", where, ...(ring ? ["ring"] : []), ...(bare ? ["bare"] : []), ...(head ? ["now", ...(ACTIONS.scope.can(a) ? ["opens"] : [])] : [])].filter(Boolean).join(" ");
    const takes = head ? "" : depthOf(a) < depthOf(S) ? ` data-scope="${esc(a)}"` : ` data-go="${esc(a)}"`;
    const title = esc(brief(a)!.title);
    const face = ring ? (brief(a)!.icon ? `<span class="ficon" aria-label="${title}">${brief(a)!.icon}</span>` : `<i aria-label="${title}"></i>`) : `${n ? `<span class="num">${esc(n)}</span>` : ""}${body && reading(a) ? iconHtml(brief(a)) : ""}${bare ? "" : glyphHtml(brief(a)) + title}`;
    return `<span class="${cls}" data-a="${esc(a)}"${takes} ${hued(a)}>${face}</span>` + (a === S && body && !narrow() ? bearingHtml(a) : "");
  };
  const mark = (a: string): string => (body && reading(a) ? `<svg class="door" viewBox="0 0 10 10" ${hued(a)}><path d="M6.4 1.2 3.6 8.8"/></svg>` : CHEVRON);
  // among files, where the focus stands inside the last reading named, its number follows, a step of its own in full ink
  const last = kept[kept.length - 1];
  const at = files && last !== state.focus && brief(state.focus) ? numbered(state.focus) : "";
  const tail = at ? `${CHEVRON}<span class="step in now at" data-a="${esc(state.focus)}" ${hued(state.focus)}><span class="num">${esc(at)}</span></span>` : "";
  // the acts of the rightmost stand after it: where it is a reading of its own, entering it and widening out of it are
  // both there, since that is what enter and shift with enter do where the reader is standing
  const ends = isCard(brief(state.focus)) ? badgeHtml("scope", undefined, true) + badgeHtml("out", undefined, true) : badgeHtml("out", undefined, true);
  const place =
    (above ? `<span class="step more" data-tip="${above} level${above > 1 ? "s" : ""} above, cut at the root">…</span>${CHEVRON}` : "") +
    kept
      .filter((a) => brief(a))
      .map((a, i) => (i ? mark(a) : "") + step(a))
      .join("") +
    tail;
  const shown = trail.slice(-TRAIL_SHOWN);
  const cut = trail.length - shown.length;
  const way = trail.length ? `<span class="trail">${cut ? `<span class="step more" data-tip="${cut} earlier moves, cut at the root">…</span>` : ""}${shown.map(hopCell).join("")}</span>` : "";
  // whether the line names every brief or the readings alone is the line's own, pressed at its end
  const mode = body ? `<span class="modes">${switchPress("crumb", "files", { brief: "the way down names every brief", file: "the way down names the readings alone" })}</span>` : "";
  ui.crumb.innerHTML = `<span class="place">${place}${ends}</span>${depth}${way}${back}${mode}`;
  placeCrumb();
  trimPlace();
  if (body) tintGround();
  // the heads carry each world's depth, which a change of folds or scope moves
  if (!narrow()) drawHeads();
}

/**
 * The ground takes, as strongly as its meter says, the reading open's slice of the wheel laid down the reading's length,
 * and shows the part of it the screen stands over: the top of the screen takes the hue that far into the slice that
 * the screen's top is into the reading, and its foot likewise. So it says where the reader is within the reading as a
 * scrollbar would, in the colour the briefs there take. At the root, the whole wheel, it is plain. A reading outside
 * where the wheel is laid from is grey. Drawn again on every scroll.
 */
function tintGround(at?: { top: number; height: number; client: number }): void {
  document.body.classList.toggle("tinted", settings.tint > 0);
  if (settings.tint <= 0) return;
  const a = state.scope;
  const sl = sliceIn(state, a);
  const whole = a === "" || a === wheelTop(state) || !sl;
  // the top the wheel is laid from, the whole wheel, leaves the ground plain: run down its reading it was too much
  const top = a === "" || a === wheelTop(state);
  const [h0, h1] = top ? [60, 60] : whole ? [0, 360] : [sl.from, sl.to];
  // what the whole page takes is the reading's own, and changes only as the reader crosses into another reading, since
  // every element inherits it; what moves with the scroll is set on the wash alone, which nothing inherits from
  const reading = { gh: `${Math.round(((h0 + h1) / 2) * 10) / 10}`, ghk: top ? "0" : `${settings.tint}`, ck: `${settings.tint}`, ghc: top ? "1" : (/--hk:([\d.]+)/.exec(hueVars(a))?.[1] ?? "1") };
  const b = document.body.style;
  for (const [k, v] of Object.entries(reading)) if (b.getPropertyValue(`--${k}`) !== v) b.setProperty(`--${k}`, v);
  let wash = document.getElementById("wash");
  if (!wash) document.body.prepend((wash = Object.assign(document.createElement("div"), { id: "wash" })));
  // a scroll hands in what it read before anything was written, so reading it here lays the page out no second time
  const m = at ?? { top: ui.scroll.scrollTop, height: ui.scroll.scrollHeight, client: ui.scroll.clientHeight };
  const H = Math.max(m.height, 1);
  const hue = (f: number): string => `${Math.round((h0 + (h1 - h0) * clamp(f, 0, 1)) * 10) / 10}`;
  wash.style.setProperty("--w0", hue(m.top / H));
  wash.style.setProperty("--w1", hue((m.top + m.client) / H));
}

/**
 * What stands beside the reading open, in the way down and the tree alike: its status from its stamp, and a bar of how
 * far through it the focus stands, by the text of the briefs up to the focus in the reading's own order, the focus's
 * included, so the bar says where the focus is in the reading and not how far the lane has scrolled.
 */
function bearingHtml(a: string): string {
  const b = brief(a);
  const stamp = b ? stampOf(b) : "";
  // the reading in its own order, depth first, stopping at the cards it raises, as the lane lays it
  const order: string[] = [a];
  const walk = (x: string): void => level(x).forEach((k) => (order.push(k.address), isCard(k) || walk(k.address)));
  walk(a);
  const own = (x: string): number => state.index?.own.get(x) ?? 0;
  const total = order.reduce((n, x) => n + own(x), 0);
  const at = order.indexOf(state.focus);
  const before = order.slice(0, at + 1).reduce((n, x) => n + own(x), 0);
  const pct = Math.round((total > 0 ? clamp(before / total, 0, 1) : 0) * 100);
  const through = `<span class="through" data-tip="${pct}% of the way through this reading, by its text" ${hued(a)}><i style="width:${pct}%"></i></span>`;
  return (stamp ? `<span class="stamp">${esc(stamp)}</span>` : "") + through;
}

/**
 * Cuts the run at its root until every name it still shows can be read whole. A name squeezed to a letter says nothing,
 * where one mark says plainly that there is more above; and the brief in focus is cut last, since it is the answer the
 * line is there to give, and then only at its end, where a commit's subject runs longer than the line has room for.
 */
function trimPlace(): void {
  // wide, each level is cut on its own where it is long, and none is taken away
  if (!narrow()) return;
  const place = ui.crumb.querySelector<HTMLElement>(".place");
  if (!place) return;
  const cut = () => Array.from(place.querySelectorAll<HTMLElement>(".step:not(.more):not(.now):not(.root)"));
  for (let guard = 0; guard < 24; guard++) {
    const steps = cut();
    if (!steps.some((el) => el.scrollWidth > el.clientWidth + 1) || steps.length === 0) return;
    // what followed the name up to the next, its bearing and the mark before the next, goes with it
    while (steps[0].nextElementSibling && !steps[0].nextElementSibling.matches(".step")) steps[0].nextElementSibling.remove();
    steps[0].remove();
    if (!place.querySelector(".more")) place.insertAdjacentHTML("afterbegin", `<span class="step more">…</span>${CHEVRON}`);
  }
}

/** The panes that stand on the screen. */
const panesShown = (): HTMLElement[] => [ui.canvas, ui.dish, ui.scroll].filter((el) => !el.hidden && !el.classList.contains("off"));

/** How far the nodes stand in from the canvas's rim. */
const CANVAS_INSET = 24;
/** How far in from the canvas's own top the nodes begin: past the way down where it stands over the canvas, since taking the page whole leaves no margin to stand it in. */
const canvasTop = (): number => Math.max(CANVAS_INSET + (ui.areas.classList.contains("alone") ? 0 : HEADROOM + LOT_PAD.y), ui.crumb.hidden || !ui.canvas.classList.contains("bleed") ? 0 : ui.crumb.offsetTop + ui.crumb.offsetHeight + 10 - ui.canvas.getBoundingClientRect().top);

/** The canvas stands in the band the figures stand in: below the way down, above the strip's room at the foot. */
function placeCanvas(): void {
  const s = settings;
  // taking the page whole it keeps no margin either: the way down stands over it and the fade at its ends is what
  // keeps both readable, as the prose's fade does
  if (ui.canvas.classList.contains("bleed")) {
    ui.canvas.style.marginTop = "0px";
    ui.canvas.style.marginBottom = "0px";
    return;
  }
  // the canvas fills its box: the way down stands above every head
  ui.canvas.style.marginTop = "0px";
  ui.canvas.style.marginBottom = "0px";
}

/**
 * The way down spans the middle, whatever it holds: the placement at its left edge, the depth beside the trail against
 * its right, so the cells keep their place as moves are added. With the lane alone it is as wide as the prose.
 */
function placeCrumb(): void {
  // the bar stands flush with the prose's edges and with the canvas's rim, and with the rail's edge where one stands,
  // so the placement has the whole row to read in and the depth stands over the rail
  // wide, the way down stands over the prose, or over the canvas where the prose does not stand
  const a0 = ui.areas.getBoundingClientRect();
  // wide, it spans the row from its first column to its last
  const cols = laid().cols;
  const row = cols.length ? [{ left: a0.left + cols[0].x, right: a0.left + cols[cols.length - 1].x + cols[cols.length - 1].w }] : [{ left: a0.left + settings.gap, right: a0.right - settings.gap }];
  const edges = narrow()
    ? [...panesShown(), ...(fits().rail ? [hostOf("shape")] : [])].map((el) => {
        const r = el.getBoundingClientRect();
        return el === ui.scroll ? ui.lane.getBoundingClientRect() : { left: r.left, right: r.right };
      })
    : row;
  // the rail hugs the page's edge, but the way down is chrome and stands clear of it, so it keeps the same margin on
  // both sides rather than running into the left edge while the right one is a gap in from it
  const left = Math.max(Math.min(...edges.map((r) => r.left)), narrow() ? a0.left + settings.gap : -Infinity);
  const right = Math.max(...edges.map((r) => r.right));
  // the bar is as wide as what it spans, and no wider until it has to be: where the run of names, the depth and the
  // trail do not fit that, it grows to the right rather than cutting names, out to the page's own margin. So it stands
  // over the prose in the ordinary case and reaches past it only when it is carrying more than the prose is wide
  const gap = settings.gap;
  const span = Math.round(Math.min(right, narrow() ? a0.right - gap : Infinity) - left);
  ui.crumb.style.left = `${Math.round(left - a0.left)}px`;
  ui.crumb.style.width = "max-content";
  // it spans the row at least, so the placement stands at its left and the trail and undo at its right
  ui.crumb.style.minWidth = `${span}px`;
  ui.crumb.style.maxWidth = `${Math.max(span, Math.round(a0.width - (left - a0.left) - gap))}px`;
  // the pull's gauge lies over the top of the prose, just under the way down
  const lane = ui.lane.getBoundingClientRect();
  ui.pull.style.left = `${Math.round(lane.left - a0.left)}px`;
  ui.pull.style.width = `${Math.round(lane.width)}px`;
  ui.pull.style.top = `${narrow() ? (ui.crumb.hidden ? 8 : ui.crumb.offsetTop + ui.crumb.offsetHeight + 4) : ui.scroll.offsetTop + under().top + 4}px`;
  placeCanvas();
  // the prose is clear below the way down whatever the fade is doing, so no line reads under it
  // narrow, the fade begins above the way down rather than below it: the prose is never clear behind the line, so the
  // two read as one page and the reading keeps the room the clearance would have taken
  ui.scroll.style.setProperty(
    "--rim-crumb",
    ui.crumb.hidden || !narrow() ? "0px" : `${Math.round(ui.crumb.offsetTop + ui.crumb.offsetHeight / 2)}px`,
  );
}

/** Adjuncts stand in the gutter columns at the height of the line they belong to, pushed down where two would meet. */
function drawAdjuncts(): void {
  const on = fits();
  let overhang = 0;
  (["gutterL", "gutterR"] as const).forEach((area) => {
    const col = ui.parts[area];
    // what a gutter holds is a setting of the prose it stands beside, and where the lane stands alone none stands
    const widget = WIDGETS[settings.gutters[inPast() ? "history" : "body"][area === "gutterL" ? 0 : 1] ?? ""];
    col.innerHTML = "";
    if (narrow() || !on[area] || widget?.kind !== "adjunct") return;
    // measured from the column itself, which starts below the room the reading line sets above the lane
    const top0 = col.getBoundingClientRect().top;
    let floor = 0;
    all<HTMLElement>(".brief", ui.lane).forEach((article) => {
      const b = brief(article.dataset.a!);
      if (!b) return;
      widget.of(b, article).forEach(({ at, html }) => {
        const el = document.createElement("div");
        el.className = "adjunct";
        el.innerHTML = html;
        const r = (at ?? article).getBoundingClientRect();
        const top = Math.max(floor, (at ? r.top : r.bottom - 8) - top0);
        el.style.top = `${Math.round(top)}px`;
        col.appendChild(el);
        floor = top + el.offsetHeight + 6;
      });
    });
    overhang = Math.max(overhang, floor - col.clientHeight);
  });
  // what the gutters hang below the last brief would meet the box's hard edge, since the foot's fade eases away at the
  // end of the prose; so the lane's ends keep room beneath its end for it, inside the clear foot
  const before = state.hang;
  state.hang = overhang > 0 ? Math.round(overhang + 12) : 0;
  if (state.hang !== before) alignEnds();
}


/**
 * Where a thing of the reading begins for the reading line, on the screen. A brief or a card begins at its top. Tiles
 * side by side share their row's top, so the row's height, down to the next row or the grid's foot, is shared among
 * them evenly from left to right: scrolling through a row passes from one tile to the next as through a column of
 * cards, and the focus and the tree's water move a tile at a time rather than the whole row at once.
 */
function readTop(el: HTMLElement): number {
  const top = el.getBoundingClientRect().top;
  if (!el.classList.contains("tile") || !el.parentElement) return top;
  const grid = el.parentElement;
  const tiles = all<HTMLElement>(":scope > .card", grid);
  const tops = tiles.map((t) => t.getBoundingClientRect().top);
  const row = tiles.filter((_, i) => Math.abs(tops[i] - top) < 1);
  const below = tops.filter((t) => t > top + 1);
  const end = below.length ? Math.min(...below) : grid.getBoundingClientRect().bottom;
  return top + ((end - top) * row.indexOf(el)) / row.length;
}

/** The reading line, where it stands on the screen now. */
const readingLine = (): number => ui.scroll.getBoundingClientRect().top + lineAt(ui.scroll.scrollTop);

/**
 * The last thing of the reading the line has reached: a brief, or a card, which is a thing of the reading like a brief
 * and lights as the reader comes to it.
 *
 * It is the last one reached and not the innermost one under the line, because a card stands inside the prose of the
 * brief that places it. Taking the innermost, the line fell back onto that brief in the prose after each card and
 * forward onto the next card after it, so a brief placing several parts bounced the address, the way down and the map's
 * selection between the parent and one card after another while the reader was only scrolling. A reading is passed
 * through in one direction, so where the reader stands moves in one direction too.
 */
function focusUnderLine(): string {
  const y = readingLine();
  const arts = all<HTMLElement>(".brief, .card", ui.lane);
  return arts.filter((el) => readTop(el) <= y).at(-1)?.dataset.a ?? "";
}

/** Marks the path and the focus wherever rows and articles stand, and moves the tree's line, without drawing again. */
function drawFocusMarks(): void {
  const onPath = new Set(prefixesOf(state.focus));
  // a card never dims, and opacity on a brief would take its cards with it, so a brief holding the focus keeps its ink
  const holder = isCard(brief(state.focus)) ? parentOf(state.focus) : null;
  const ours = (el: Element) => worldOfEl(el) === worldNow();
  all<HTMLElement>(".brief, .card, .row, .crow", ui.areas).filter(ours).forEach((el) => {
    el.classList.toggle("on", onPath.has(el.dataset.a!));
    // a placed file is drawn twice on the map, so the focus lights the row the reader stands on and not both of them
    const onRow = !el.classList.contains("crow") || (el.dataset.head === "1") === headFor(state.focus);
    el.classList.toggle("here", (el.dataset.a === state.focus && onRow) || (el.classList.contains("brief") && el.dataset.a === holder));
  });
  // a text map whose zoom has folded away the way to where the reader now stands is laid again to keep it, and follows
  const kept = canvasOn() && stage()?.classList.contains("text") ? textKept.get(state) : undefined;
  if (kept && kept.depth !== Infinity && !kept.ways.includes(state.focus) && !stage()!.querySelector(`.crow[data-a="${cssEsc(state.focus)}"]`)) ((state.followed = null), drawCanvas());
  else if (canvasOn()) (followFocus(), drawEdges());
  // the plate marks its own, since a cell of it may be a whole file and the focus stand anywhere inside it
  all<HTMLElement>("svg.fig:not(.plate) [data-a]", ui.areas).filter(ours).forEach((el) => {
    el.classList.toggle("on", onPath.has(el.dataset.a!));
    el.classList.toggle("here", el.dataset.a === state.focus);
  });
  drawLaser();
}

/**
 * The water in the tree's lines: down each level the way passes through, from the level's top to the row it passes into,
 * measured once the rows are laid, since a name that wraps sets where the next row stands. And the wing keeps the focus
 * in view, driven by the lane and never free.
 */
function drawLaser(): void {
  const tree = ui.areas.querySelector<HTMLElement>(".tree");
  if (!tree) return;
  // a sprout stands under its row's name, wherever the number before the name has left it; every place is read before
  // any is written, since a write between two reads lays the page out again for each sprout
  const under = all<HTMLElement>(".sprout", tree).map((sp) => [sp, sp.previousElementSibling?.querySelector<HTMLElement>(".name")?.offsetLeft] as const);
  under.forEach(([sp, x]) => x !== undefined && sp.style.setProperty("--under", `${x}px`));
  drawTreeLines(tree);
  // the tree draws the world the keys act in, so only that world moves its water
  if (worldNow() !== keysWorld()) return void (waterPlan = []);
  // the water ends on the tick it turns into, measured as the lines are, from the middle of the row's mark on its whole
  // pixel to the tick's far edge; reckoned from the tree's spacing it stopped a pixel and a half short of every turn, and
  // the quiet line showed through the corner
  const treeTop = tree.getBoundingClientRect().top;
  waterPlan = all<HTMLElement>(".flow", tree).map((el) => {
    const kids = el.parentElement!;
    const into = kids.querySelector<HTMLElement>(":scope > .node.on");
    const top = kids.getBoundingClientRect().top;
    const at = (n: Element): number => {
      const m = (n.querySelector(":scope > .row")!.firstElementChild as HTMLElement).getBoundingClientRect();
      return Math.round(m.top + m.height / 2 - treeTop) + 1 - (top - treeTop);
    };
    if (!into) return { el, a: "", from: 0, next: null, to: 0 };
    const after = into.nextElementSibling?.matches(".node") ? into.nextElementSibling : null;
    const a = into.querySelector<HTMLElement>(":scope > .row")!.dataset.a!;
    return { el, a, from: at(into), next: after ? after.querySelector<HTMLElement>(":scope > .row")!.dataset.a! : null, to: after ? at(after) : at(into) };
  });
  // a tree laid again with the same rows, as each step of the focus lays it, eases to the reader's row; one laid with
  // other rows is a new tree, and stands at once where the reader is
  const rows = Array.from(tree.querySelectorAll<HTMLElement>(".row"), (r) => r.dataset.a).join(",");
  followTree(rows === laserRows ? "ease" : "at once");
  laserRows = rows;
  drawWater();
}
/** The rows the tree was last laid with. */
let laserRows = "";

/**
 * The tree's lines, drawn once its rows are laid, as one drawing over the tree: each level's line from beneath the mark
 * of the row holding it down to the tick of its last row, and a tick into each row, every stroke a pixel wide on a
 * whole pixel. The quiet line is one path in one opaque ink, so nothing darkens where strokes meet; a tick on the way to
 * the focus takes its branch's ink and a tick into a file the hue of the reading entered, drawn over it. Lines kept by
 * each row's own styles met at three widths, two offsets and a translucent ink that darkened wherever two crossed.
 *
 * The drawing is kept from one laying of the tree to the next, its inked strokes known by the row they lead into, so a
 * stroke the way reaches fills from the line into its row and one it leaves drains back, rather than changing at once.
 */
let treeLines: { svg: SVGSVGElement; quiet: SVGPathElement; inked: Map<string, SVGPathElement> } | null = null;

function drawTreeLines(tree: HTMLElement): void {
  const box = tree.getBoundingClientRect();
  const X = (v: number): number => Math.round(v - box.left) + 0.5;
  const Y = (v: number): number => Math.round(v - box.top) + 0.5;
  const ink = (el: Element, name: string): string => getComputedStyle(el).getPropertyValue(name).trim();
  const quiet: string[] = [];
  const inked = new Map<string, { d: string; colour: string; length: number }>();
  const markOf = (row: Element): DOMRect => (row.firstElementChild as HTMLElement).getBoundingClientRect();
  // a row whose mark's room is empty, with no fold mark and no icon, is met where it begins to show: at its number, or
  // its name where it has none; one holding a level beneath is a joint, its line down leaving the tick into it from the
  // middle of that room, so the line meets the step's text and runs on from it, where turning in the empty room left the
  // line a column short of the step it belongs to
  const empty = (row: Element): boolean => !!row.firstElementChild?.matches(".mark.leaf");
  const joint = (row: Element): boolean => empty(row) && !!row.parentElement?.querySelector(":scope > .kids > .node");
  for (const node of all<HTMLElement>(".node", tree)) {
    const row = node.querySelector<HTMLElement>(":scope > .row");
    const kids = node.querySelector<HTMLElement>(":scope > .kids");
    const subs = kids ? all<HTMLElement>(":scope > .node", kids) : [];
    if (!row || !kids || !subs.length) continue;
    const m = markOf(row);
    const x = X(m.left + m.width / 2);
    // beneath an open fold mark's point, an icon's foot, or from the middle of a joint
    const first = row.firstElementChild!;
    const from = joint(row) ? Y(m.top + m.height / 2) : first.matches("button.mark") ? Y(m.top + m.height / 2 + 4) : Y(m.bottom + 1);
    let last = from;
    for (const sub of subs) {
      const r = sub.querySelector<HTMLElement>(":scope > .row");
      if (!r) continue;
      const sm = markOf(r);
      const y = Y(sm.top + sm.height / 2);
      const shown = r.children[1] as HTMLElement | undefined;
      const to = empty(r) && shown ? X(shown.getBoundingClientRect().left) - 4 : X(sm.left) - 1;
      const d = `M${x} ${y}H${to}`;
      quiet.push(d);
      const colour = sub.classList.contains("on") ? ink(sub, "--on") : sub.classList.contains("door") ? ink(sub, "--door") : "";
      if (colour) inked.set(`tick ${r.dataset.a}`, { d, colour, length: Math.abs(to - x) });
      last = y;
    }
    quiet.push(`M${x} ${from}V${last}`);
    // where the way runs on down this level the water runs through the stretch above it too, and is kept on the line
    const flow = kids.querySelector<HTMLElement>(":scope > .flow");
    if (flow) {
      const k = kids.getBoundingClientRect();
      inked.set(`down ${row.dataset.a}`, { d: `M${x} ${from}V${Y(k.top)}`, colour: ink(node, "--on"), length: Math.abs(Y(k.top) - from) });
      flow.style.left = `${x - 0.5 - Math.round(k.left - box.left)}px`;
    }
  }
  // the drawing is set back into the tree as it last stood and its style read, so what changes now is a change from that
  const NS = "http://www.w3.org/2000/svg";
  if (!treeLines) {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "lines");
    svg.setAttribute("aria-hidden", "true");
    const q = document.createElementNS(NS, "path");
    q.setAttribute("class", "quiet");
    svg.append(q);
    treeLines = { svg, quiet: q, inked: new Map() };
  }
  const { svg, inked: kept } = treeLines;
  // moved only where it is not already in place, since moving it cancels a stroke filling, and read at once where it
  // was moved, so it holds a style to change from; a tree is often laid twice in one moment
  if (tree.firstChild !== svg) tree.prepend(svg), svg.getBoundingClientRect();
  svg.setAttribute("width", `${tree.scrollWidth}`);
  svg.setAttribute("height", `${tree.scrollHeight}`);
  treeLines.quiet.setAttribute("d", quiet.join(""));
  const fresh: SVGPathElement[] = [];
  for (const [key, line] of inked) {
    let path = kept.get(key);
    if (!path) {
      path = document.createElementNS(NS, "path");
      path.setAttribute("class", "ink");
      path.style.strokeDashoffset = `${line.length}`;
      svg.append(path);
      kept.set(key, path);
      fresh.push(path);
    }
    path.setAttribute("d", line.d);
    path.style.strokeDasharray = `${line.length} ${line.length}`;
    path.style.stroke = line.colour;
    if (!fresh.includes(path) && path.style.strokeDashoffset !== "0") fresh.push(path);
  }
  // what the way has left drains back into the line it leaves from
  for (const [key, path] of kept) if (!inked.has(key)) path.style.strokeDashoffset = `${path.getTotalLength()}`;
  svg.getBoundingClientRect();
  for (const path of fresh) path.style.strokeDashoffset = "0";
}

/** The band of the wing, as fractions of its height, the reader's place in the tree is kept within. */
const TREE_BAND = { top: 0.3, bottom: 0.6 };

/** The brief the tree's wing last followed, so it moves only when the reader comes to another. */
let treeFollowed: string | null = null;

/**
 * The wing follows the row the reader stands on, moving smoothly to keep it inside the band when the reader comes to
 * another brief, and never with each pixel of the scroll. Following the water's tip at every frame swept the tree far
 * under a short scroll where the next row stood far down, and laid the page out twice a frame, which a slower machine
 * feels as lag.
 */
function followTree(again?: "ease" | "at once"): void {
  if (!again && treeFollowed === state.focus) return;
  const tree = ui.areas.querySelector<HTMLElement>(".tree");
  const wing = tree?.closest<HTMLElement>(".slot");
  if (!tree || !wing) return;
  treeFollowed = state.focus;
  // a tree taller than its wing fades out at an edge where more of it stands beyond, rather than being cut off there
  const fades = () => {
    const over = wing.scrollHeight - wing.clientHeight;
    wing.style.setProperty("--fade-top", `${clamp(wing.scrollTop, 0, 28)}px`);
    wing.style.setProperty("--fade-foot", `${clamp(over - wing.scrollTop, 0, 28)}px`);
  };
  wing.onscroll = fades;
  if (wing.scrollHeight <= wing.clientHeight) return fades();
  const row = tree.querySelector<HTMLElement>(`.row[data-a="${cssEsc(state.focus)}"]`);
  if (!row) return fades();
  const r = row.getBoundingClientRect();
  const wr = wing.getBoundingClientRect();
  const [hi, lo] = [wr.top + wr.height * TREE_BAND.top, wr.top + wr.height * TREE_BAND.bottom];
  const by = r.top < hi ? r.top - hi : r.bottom > lo ? r.bottom - lo : 0;
  if (by) wing.scrollTo({ top: wing.scrollTop + by, behavior: again === "at once" ? "instant" : "smooth" });
  fades();
}

/**
 * The water at the reading line: in each level, from the tick of the row the way passes into towards the next row's,
 * as far as the line has come from where that row's brief begins in the lane to where the next one does. Two
 * positions read per level and a height written, each frame of a scroll.
 */
function drawWater(): void {
  if (state !== bodyWorld) return;
  if (!waterPlan.length) return followTree();
  const y = readingLine();
  const top = (a: string): number | undefined => {
    const el = ui.lane.querySelector<HTMLElement>(`:is(.brief, .card)[data-a="${cssEsc(a)}"]`);
    return el ? readTop(el) : undefined;
  };
  // every position is read before any height is written
  const heights = waterPlan.map((w) => {
    let h = w.from;
    if (w.next !== null && w.to > w.from) {
      const a0 = top(w.a);
      const a1 = top(w.next);
      if (a0 !== undefined && a1 !== undefined && a1 > a0) h += clamp((y - a0) / (a1 - a0), 0, 1) * (w.to - w.from);
    }
    return h;
  });
  // the wing is followed before the heights are written, so the frame reads the page laid out once
  followTree();
  waterPlan.forEach((w, i) => (w.el.style.height = `${heights[i].toFixed(1)}px`));
}

/** Where each figure stands, measured as it is laid: a figure of the row by its name, and the rail apart. */
const slots = new Map<string, { top: number; height: number }>();

/** The least height a growing figure is drawn into; below it the slot is left empty rather than drawn at no scale. */
const FIGURE_FLOOR = 48;

/**
 * The rail: where the lane stands alone the shape stands narrow at the edge the reader put it at, in the band the prose
 * reads in, or nowhere.
 */
function drawRail(): void {
  const on = fits();
  const el = hostOf("shape");
  slots.delete("rail");
  el.hidden = !on.rail;
  if (!on.rail) return void (el.innerHTML = "");
  const { top, height } = band(ui.areas.clientHeight);
  put(el, on.railSide === "left" ? 0 : ui.areas.clientWidth - on.rail, on.rail);
  el.style.top = `${top}px`;
  el.style.height = `${height}px`;
  slots.set("rail", { top, height });
  // a slot shorter than a figure can draw in is left empty rather than drawn at a scale below nothing
  el.innerHTML = height >= FIGURE_FLOOR ? (WIDGETS.shape as Figure).draw(on.rail, height) : "";
}

function drawWings(only?: "focus" | "point"): void {
  if (only !== "point") drawDish();
  // wide, the figures stand in the row's stacks, and draw the world the keys act in
  if (!narrow()) {
    inNamed(keysWorld(), () => {
      if (!only) drawStacks();
      else
        layoutNow().forEach((c) =>
          c.items.forEach((it) => {
            const f = WIDGETS[it.k];
            if (f?.kind === "figure" && (only === "focus" ? f.onFocus : f.onPoint)) drawHosted(it.k);
          }),
        );
    });
    onBody(drawFocusMarks);
    inGit(drawFocusMarks);
    return;
  }
  // where the lane stands alone the only figure beside it is the rail, which answers neither the focus nor the pointer
  if (!only) drawRail();
  drawFocusMarks();
}

/** Lays the figures, then settles the lane's ends against where the shape now stands, and draws again if they moved. */
function drawWingsAligned(): void {
  drawWings();
  const before = `${ui.content.style.paddingTop} ${ui.content.style.paddingBottom}`;
  alignEnds();
  if (`${ui.content.style.paddingTop} ${ui.content.style.paddingBottom}` !== before) drawWings();
}

/**
 * The strip: one row at the foot of the page, centred, holding every choice once. The panes stand first, then the
 * adjuncts, then the figures, in three groups spaced apart, since a reader's question at the foot is one question and
 * not five. It stands wherever the middle stands, which is always, so nothing is ever out of reach at any width.
 */
function drawChooser(): void {
  // a phone's foot offers the acts of the world its one pane reads, so it is drawn there
  if (narrow() && worldNow() !== narrowShown()) return void inNamed(narrowShown(), drawChooser);
  if (narrow()) {
    // the mark gets out of the way as a reader reads; opening it brings the foot back, since a pill laid away would
    // answer a press with nothing
    if (!fits().lane) ui.strips.classList.remove("away");
    // the foot is one row and it is always drawn: the choices stand in it, and the acts of what is chosen stand beside
    // them, so nothing hides anything else and nothing is two presses away
    const acts = actingOnCanvas() ? `<div class="pill glass">${FOOT_ACTS.map((id) => footBadge(id, card.a!)).join("")}</div>` : "";
    ui.strips.innerHTML = `<div class="strip foot">${acts}<div class="pill glass">${pressable("gitProse") ? switchHtml() : ""}${narrowChoices().map(pickNarrowHtml).join("")}</div></div>`;
    return;
  }
  // widened, the dock comes back whole and nothing stands open over the reading
  chooser.sheet = null;
  const pick = (k: string): string => {
    const at = whereIs(k);
    // standing but given way at this width: the choice holds and only the room is missing
    const denied = at && laid().gone.has(at.c) ? " denied" : "";
    const fixed = at && layoutNow().reduce((n, c) => n + c.items.length, 0) <= 1 ? " fixed" : "";
    // a program of git's that stands while the history is first read breathes, as the switch did
    const busy = at && PROGRAMS[k].world === "history" && past.status === "loading" && !gitReady() ? " busy" : "";
    // what cannot be seen and has no room to be added says so before it is pressed
    const full = !shownNow(k) && !roomFor(k) ? " full" : "";
    return `<button class="pick${at ? " on" : ""}${denied}${fixed}${busy}${full}" data-program="${esc(k)}" data-tip="${esc(dockTip(k))}">${programIcon(k)}</button>`;
  };
  const groups = DOCK.filter((g) => g.some(pressable)).map((g) => `<span class="group">${g.filter(pressable).map(pick).join("")}</span>`).join("");
  // the layouts stand in a group of their own at the dock's end, since they are not a program but every arrangement of them
  const n = slotsNow().filter(Boolean).length;
  const said = overview ? "the layouts — press, or escape, to go back to the page" : `the layouts — ${n} kept; press to see them all, or lay one by its digit`;
  const layouts = `<span class="group"><button class="pick${overview ? " on" : ""}" data-overview data-tip="${esc(said)}">${icon("layouts")}</button>${switchPress("dock", "side", { foot: "the dock stands at the foot", left: "the dock stands at the left" })}</span>`;
  ui.strips.innerHTML = `<div class="strip dock ${dockSide()}">${groups}${byHand() ? layouts : ""}</div>`;
}

// ### 3.12.1 The card at the foot
//
// A node on the canvas is a heading and a few marks, and pressing one told a
// reader nothing of what it held. So what they choose raises a card at the foot:
// its path, its heading and its face, with its acts standing on it, which is the
// least that says whether to go there. It rises to what it has to say and no
// further, and the reader draws it up for more: dragging up grows it to half the
// screen and then scrolls its prose, dragging down does the reverse and lets it
// go. What it draws is what the lane would draw, so nothing is written twice.

/** The card's heights: what it stands at when it is raised, the least it is held at before a release lets it go, and the most, as a share of the page. */
const CARD = { base: 210, least: 120, most: 0.52 };
/** How tall the card would be with none of its prose cut off. */
const cardFull = (): number => {
  const hold = ui.card.querySelector<HTMLElement>(".hold");
  return hold ? card.h + Math.max(0, hold.scrollHeight - hold.clientHeight) : CARD.base;
};
/** The most the card stands at: half the page, or what it has to say, whichever is less. */
const cardMost = (): number => Math.max(CARD.least, Math.min(Math.round(ui.areas.clientHeight * CARD.most), cardFull()));

/** Draws the card for what the reader chose, and takes it away when they have chosen nothing. */
function drawCard(): void {
  const b = chosen();
  const was = ui.card.dataset.a;
  ui.card.hidden = !b || !narrow() || fits().lane;
  if (ui.card.hidden || !b) {
    ui.card.innerHTML = "";
    delete ui.card.dataset.a;
    card.h = 0;
    return;
  }
  if (was !== b.address) {
    ui.card.dataset.a = b.address;
    card.h = CARD.base;
    ui.card.className = "glass";
    ui.card.innerHTML = `<div class="hold">${saidHtml(b.address, b.title, "", blocks(blocksOf(b).slice(0, 1)))}</div>`;
  }
  ui.card.style.height = `${Math.round(clamp(card.h, CARD.least, cardMost()))}px`;
}

/** Lets the card go, with what was chosen. */
function dropCard(): void {
  if (card.a === null) return;
  card.a = null;
  drawCard();
  drawChooser();
}

/**
 * A figure opened whole over the reading, where the lane stands alone: the outline, the radial or the settings, each
 * standing in the band the prose reads in and dismissed by pressing its icon again. The lane stays laid beneath it,
 * since the rail and the reading line measure it.
 */
function drawSheet(): void {
  const w = chooser.sheet ? WIDGETS[chooser.sheet] : undefined;
  const on = !!w && w.kind === "figure";
  ui.sheet.hidden = !on;
  if (!on) return void (ui.sheet.innerHTML = "");
  // a figure is opened whole only where the lane stands alone, and there it is the page: standing in a band left the
  // prose showing above and below it, which read as an overlay over a reading the reader had left
  ui.sheet.classList.add("bleed");
  ui.sheet.style.top = "0px";
  ui.sheet.style.bottom = "0px";
  ui.sheet.innerHTML = `<div class="slot"></div>`;
  const slot = ui.sheet.firstElementChild as HTMLElement;
  slot.innerHTML = (w as Figure).draw(slot.clientWidth, slot.clientHeight);
}

function drawAll(): void {
  if (!bodyWorld.body) return;
  // the history is read the first time anything of it comes to stand
  if (gitWanted() && past.status === "none") void loadPast();
  // where the lane stands alone, its one pane reads one world, and all of it is drawn there
  if (narrow())
    return void inNamed(narrowShown(), () => {
      drawLayout();
      drawLane();
      drawChooser();
      drawWingsAligned();
      drawSheet();
      drawCard();
      light();
    });
  onBody(() => (drawLayout(), drawLane()));
  inGit(() => gitShown() && drawLane());
  drawGitWaiting();
  drawChooser();
  drawWingsAligned();
  drawSheet();
  drawCard();
  onBody(light);
  inGit(light);
  // the dock stands above the overview and still lays the page, so the cards are drawn again with it
  if (overview) drawOverview();
}

// ## 3.13 One brief lit, wherever it is drawn

function light(): void {
  const a = state.pointed;
  // each world lights its own elements and nothing of the other's, whose addresses mean other things
  const ours = (el: Element) => worldOfEl(el) === worldNow();
  ui.scroll.classList.toggle("pointing", a !== null);
  if (worldNow() === keysWorld()) all<HTMLElement>(".host").forEach((el) => el.classList.toggle("pointing", a !== null));
  all<HTMLElement>(".lit").filter(ours).forEach((el) => el.classList.remove("lit"));
  drawLaser();
  if (worldNow() === "body") lightPlate(a);
  if (a === null) return;
  const exact = all<HTMLElement>(`[data-a="${cssEsc(a)}"]`).filter(ours);
  exact.forEach((el) => el.classList.add("lit"));
  const litFigures = new Set(exact.map((el) => el.closest(".fig")));
  all<HTMLElement>(".fig")
    .filter((f) => !litFigures.has(f) && ours(f))
    .forEach((f) => {
      const holding = all<HTMLElement>("[data-a]", f)
        .map((cell) => cell.dataset.a!)
        .filter((ca) => ca !== "" && a.startsWith(ca + "/"))
        .sort((x, y) => y.length - x.length)[0];
      if (holding !== undefined) all<HTMLElement>(`[data-a="${cssEsc(holding)}"]`, f).forEach((el) => el.classList.add("lit"));
    });
}

function point(a: string | null): void {
  if (scrubbing || a === state.pointed) return;
  state.pointed = a;
  light();
  drawWings("point");
  if (canvasOn()) drawEdges();
}

// ## 3.13.1 One tooltip, beneath whatever the pointer rests on
//
// A cell, an icon, a step of the way down, or a link when no gutter tells of it:
// what it is, and for a brief where it stands, its path drawn as the way down
// draws one. It comes a moment after the pointer rests, beneath the element and
// never under the pointer, and goes with any scroll or press.

const TIP_SEL = "[data-tip], [data-act], [data-hop], .lane a[data-link], svg.fig [data-a], .crumb .step[data-a], .adj.foot .name[data-a], .crow[data-a]";
let tipped: Element | null = null;
let tipTimer: ReturnType<typeof setTimeout> | undefined;

/** What the tooltip says of an element, or nothing when the element needs none. */
function tipHtml(el: HTMLElement): string {
  const name = (b: Brief) => `<span class="name">${esc(b.title || state.body!.title)}</span>`;
  if (el.dataset.tip !== undefined) return `<span class="name plain">${esc(el.dataset.tip)}</span>`;
  // a badge tells what its action does, and the other ways to the same thing, since the badge itself has room for a word
  if (el.dataset.act !== undefined) {
    const act = ACTIONS[el.dataset.act];
    if (!act) return "";
    const said = (s?: string) => (s ? `<span class="gloss">${esc(s)}</span>` : "");
    return (
      `<span class="what">${esc(act.keys.map(chordName).join(", or "))}</span>` +
      `<span class="name">${esc(act.label(el.dataset.a))}</span>` +
      said(act.help(el.dataset.a)) +
      said(act.shifted) +
      (act.also ? `<span class="gloss also">Also: ${esc(act.also[0].toLowerCase() + act.also.slice(1))}</span>` : "")
    );
  }
  if (el.dataset.hop !== undefined) {
    const h = state.trail[Number(el.dataset.hop)];
    const b = h && brief(h.to);
    return b ? `<span class="what">${said(h)}</span>${pathHtml(h.to)}${name(b)}<span class="gloss">press to go back to before it</span>` : "";
  }
  if (el.matches(".lane a[data-link]")) {
    // beside the lane the links already tell of every link, so the tooltip stays out of the way there
    if (fits().gutterL || fits().gutterR) return "";
    const to = el.dataset.link!;
    const b = brief(to);
    if (b) return `${pathHtml(to)}${name(b)}<span class="gloss">${esc(faceOf(b))}</span>`;
    return `<span class="gloss">${esc(to === "web" ? (el as HTMLAnchorElement).hostname : to === "owed" ? "a brief not yet written" : `outside the body: ${el.dataset.href ?? ""}`)}</span>`;
  }
  const b = brief(el.dataset.a ?? "");
  return b ? `${pathHtml(b.address)}${name(b)}` : "";
}

/** Follows the pointer: a new element under it hides the tooltip and starts the moment before the next shows. */
function tip(e: PointerEvent): void {
  // a finger has no rest, so a press would raise a tooltip nobody asked for; what a touch reading tells, it tells in
  // the callout on the rail and in the card at the foot
  if (touch) return;
  const el = (e.target as Element | null)?.closest?.<HTMLElement>(TIP_SEL) ?? null;
  if (el === tipped) return;
  hideTip();
  tipped = el;
  // a port cell under the pointer draws its own line, so the edges follow the element and not only the brief pointed at

  if (!el) return;
  // the plate is the body's while the history is read, so what a cell of it says is read from the body
  // what an element says is read in the world it belongs to
  const html = inNamed(worldOfEl(el), () => tipHtml(el)) ?? "";
  if (html) tipTimer = setTimeout(() => showTip(el, html), 260);
}

/**
 * Shows the tooltip where it hides nothing. Over a figure it would cover what is pointed at, so there it stands beside
 * the figure, on the side nearest the lane, level with the cell. On the canvas it stands beside the row, past its ports,
 * level with it. Anywhere else it stands beneath the element, centred, or above it when there is no room beneath.
 */
function showTip(el: Element, html: string): void {
  const t = ui.tip;
  t.innerHTML = html;
  t.hidden = false;
  const r = el.getBoundingClientRect();
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  const level = () => clamp(r.top + r.height / 2 - h / 2, 8, innerHeight - h - 8);
  const fig = el.closest("svg.fig, .tree, .keys, .settings");
  const wing = el.closest<HTMLElement>(".host");
  let left: number;
  let top: number;
  if (fig && wing) {
    const f = fig.getBoundingClientRect();
    // beside the figure on the side nearer the middle of the page, which is where the reading is
    const leftSide = f.left + f.width / 2 < innerWidth / 2;
    left = leftSide ? f.right + 8 : f.left - w - 8;
    top = level();
  } else if (el.closest(".canvas")) {
    // past the row itself, on whichever side the pane has room for it
    const right = r.right + 12;
    left = right + w <= innerWidth - 8 ? right : r.left - w - 12;
    top = level();
  } else {
    left = r.left + r.width / 2 - w / 2;
    top = r.bottom + 8 + h > innerHeight - 8 ? r.top - h - 8 : r.bottom + 8;
  }
  t.style.left = `${Math.round(clamp(left, 8, innerWidth - w - 8))}px`;
  t.style.top = `${Math.round(top)}px`;
}

function hideTip(): void {
  clearTimeout(tipTimer);
  tipped = null;
  ui.tip.hidden = true;
}

/** A line in the header for what the reader is owed a word about: an address that did not resolve. */
const notice = (text: string): void => void (ui.notice.textContent = text);

// ## 3.14 Moving: pressing goes, a fold line folds, dragging scrubs, and the address follows the focus

/** The address after the hash: the focus, and after `?in=` the scope, when the lane is scoped. */
const readHash = (): string => decodeURIComponent(location.hash.replace(/^#\/?/, "").split("?")[0]).replace(/\/+$/, "");
const readScope = (): string => decodeURIComponent((location.hash.split("?in=")[1] ?? "")).replace(/\/+$/, "");
const hashFor = (focus: string, scope = state.scope): string => `#/${focus}${scope ? `?in=${scope}` : ""}`;
let arriving = false;

/** Enters a step into the browser's history at an address, for its back and forward. */
const enterHistory = (hash: string): void => void (!inPast() && history.pushState(null, "", hash));
/** Replaces the address of the step the reader stands on. */
const followHistory = (hash: string): void => void (!inPast() && (history.replaceState(null, "", hash), rememberLane()));

/** The lane as it stood: its scope, every fold, the focus and the scroll. */
type Lane = { scope: string; folds: [string, Fold][]; focus: string; scroll: number };
/** A move: a going, a scoping in or out, or a link followed. Folds and scrolls are not moves. */
type Move = "go" | "in" | "out" | "link";
/** One hop of the trail: a move, where it went, and the lane as it stood before it. */
type Hop = { kind: Move; to: string; lane: Lane };
/** How many moves the trail keeps. */
const TRAIL_KEPT = 60;
/** Adds a move to the trail, with the lane as it stands now, before the move is made. */
const move = (kind: Move, to: string): void => void (state.trail = [...state.trail, { kind, to, lane: laneNow() }].slice(-TRAIL_KEPT));
/** Two moves that bring the lane back where it stood before the first, a scoping in and out again, are no journey: both leave the trail. */
function settleTrail(): void {
  const prev = state.trail.at(-2);
  if (prev && prev.lane.scope === state.scope && prev.lane.focus === state.focus) state.trail = state.trail.slice(0, -2);
  drawCrumb();
}
/** Everything a reader's change moves: the lane, and the trail. */
type Snapshot = Lane & { trail: Hop[] };
const laneNow = (): Lane => ({ scope: state.scope, folds: Array.from(state.folds), focus: state.focus, scroll: ui.scroll.scrollTop });
const snapshot = (): Snapshot => ({ ...laneNow(), trail: state.trail.slice() });
const sameSnapshot = (x: Snapshot, y: Snapshot): boolean =>
  x.scope === y.scope && x.focus === y.focus && x.scroll === y.scroll && JSON.stringify(x.folds) === JSON.stringify(y.folds) && JSON.stringify(x.trail) === JSON.stringify(y.trail);

/**
 * Records the lane as it stands, before a change the reader makes: a fold or an unfolding, a change of scope, a going or
 * an arrival. Scrolling alone records nothing. A change made of two, a going that widens the scope first, records once.
 */
function record(): void {
  const now = snapshot();
  if (state.undos.length && sameSnapshot(state.undos[state.undos.length - 1], now)) return;
  state.undos.push(now);
  if (state.undos.length > 200) state.undos.shift();
  state.redos.length = 0;
}

/** Lays the lane as a snapshot holds it and scrolls to where it stood, so the reader is exactly back. */
function restore(s: Snapshot): void {
  arriving = true;
  holding = null;
  state.scope = brief(s.scope) ? s.scope : "";
  state.folds = new Map(s.folds.filter(([a]) => brief(a)));
  state.focus = brief(s.focus) ? s.focus : state.scope;
  state.trail = s.trail.filter((h) => brief(h.to));
  drawAll();
  ui.scroll.scrollTop = s.scroll;
  quiet();
  followHistory(hashFor(state.focus));
  arriving = false;
}

/** Escape: the lane back as it stood before the last change the reader made. */
function undo(): void {
  const s = state.undos.pop();
  if (!s) return;
  state.redos.push(snapshot());
  restore(s);
}

/** Shift and escape: the change undone made again. */
function redo(): void {
  const s = state.redos.pop();
  if (!s) return;
  state.undos.push(snapshot());
  restore(s);
}

/**
 * Follows a link in the lane. A local link, one whose target stands within the scope, so the shape already shows it,
 * unfolded or folded, goes there as an arrival and scopes nothing; enter scopes once there. Any other link scopes the lane
 * to its target, or to the target's parent when the target has no level beneath it, and adds a hop to the trail: the
 * link followed, with the lane as it stood before.
 */
function follow(to: string): void {
  const target = brief(to) ? to : nearest(to);
  record();
  move("link", target);
  if (within(target, state.scope)) {
    // the history is entered after the arrival, since arriving may scope into another reading and the address a
    // reader hands on has to carry the scope they ended in rather than the one they left
    arrive(target);
    enterHistory(hashFor(target));
    return settleTrail();
  }
  arriving = true;
  state.scope = level(target).length ? target : parentOf(target);
  lay();
  state.focus = target;
  drawAll();
  scrollToFocus(false);
  arriving = false;
  enterHistory(hashFor(target));
  settleTrail();
}

/** A press on a cell of the trail: the lane back as it stood before that move, and the trail cut back to there. */
function backTo(i: number): void {
  const h = state.trail[i];
  if (!h) return;
  record();
  enterHistory(hashFor(h.lane.focus, h.lane.scope));
  restore({ ...h.lane, trail: state.trail.slice(0, i) });
}

/**
 * Going from the canvas: the reading is the prose, so the lane stands for it. Where the middle holds the canvas alone
 * the lane joins it, or takes its place where there is room for one pane only, since a going that shows nothing is
 * a going a reader cannot see.
 */
function readOn(a: string): void {
  if (!fits().lane) {
    // wide, the world's prose comes in as a column beside its canvas, on the side towards the body's prose, or at its
    // right where that does not stand
    const [pk, ck] = [proseKey(worldNow()), canvasKey(worldNow())];
    if (narrow()) settings.alone = { ...settings.alone, pane: "lane" };
    else if (!standing(pk)) {
      const [c, p] = [whereIs(ck)?.c, whereIs("prose")?.c];
      settings.layout = dropped(layoutNow(), pk, c !== undefined ? { kind: "beside", target: ck, after: p === undefined || c < p } : { kind: "col", at: layoutNow().length });
    }
    saveSettings();
    drawLayout();
    drawChooser();
  }
  goTo(a);
}

/** Goes to an address from the tree or a figure: enters the history, then settles there, keeping what the reader folded. */
function goTo(a: string): void {
  record();
  // a going from a figure opened whole dismisses it: the jump is what the reader opened it for
  if (chooser.sheet !== null) {
    chooser.sheet = null;
    drawSheet();
    drawChooser();
  }
  move("go", a);
  // a target in another reading opens that reading; within this one, a target outside the scope widens to the file's root
  if (scopeFor(a) !== state.scope) scopeTo(scopeFor(a));
  if (readHash() !== a || readScope() !== state.scope) enterHistory(hashFor(a));
  settle(a);
  settleTrail();
}

/** Settles on an address without laying the lane afresh: unfolds the way to it where it is folded, then scrolls. */
function settle(a: string): void {
  const target = brief(a) ? a : nearest(a);
  if (!inLane(target)) {
    if (!within(target, state.scope)) return arrive(target);
    prefixesOf(target).filter((p) => within(p, state.scope) && opensInLane(p)).forEach((p) => p !== target && foldOf(p) !== "whole" && setFold(p, "whole"));
    drawLane();
  }
  state.focus = target;
  state.picked = target;
  state.onHead = headFor(target);
  // a going is the reader and the map arriving together, so whatever looking about they had done is over
  attach();
  // the selection went with the going, so the map draws again: without it the row lit on the map was the one the
  // reader left, and the next key acted on a node other than the one they could see was theirs
  if (canvasOn()) drawCanvas();
  drawWings();
  light();
  scrollToFocus(true);
}

/** Where the lane as laid is kept for this page and this body, in the browser's own storage. */
const laneKey = (): string => `surface.lane:${location.pathname}:${state.body?.root ?? ""}:${state.body?.title ?? ""}`;

/** Keeps the lane as laid, its scope and every fold, with the address the reader stands at; written a moment after it settles. */
function rememberLane(): void {
  // the lane kept is the body's, which a reload lays again; and it is reckoned now, since by the time the write comes
  // the state may hold the history
  if (inPast()) return;
  const key = laneKey();
  keepLater("lane", key, JSON.stringify({ hash: location.hash, scope: state.scope, folds: Array.from(state.folds), trail: state.trail }));
}

/** The lane as the reader left it, when they left it at the address the page now stands at. */
function recalledLane(): { scope: string; folds: [string, Fold][]; trail?: Hop[] } | null {
  try {
    const kept = JSON.parse(localStorage.getItem(laneKey()) ?? "null");
    return kept && kept.hash === location.hash && Array.isArray(kept.folds) ? kept : null;
  } catch {
    return null;
  }
}

/**
 * Lays the lane again as the reader left it: a reload of the same place is not an arrival, so its scope and every fold
 * come back. What no longer resolves is dropped, a brief whose parent is not unfolded leaves with it, and the way to
 * the focus stands unfolded.
 */
function resume(a: string, kept: { scope: string; folds: [string, Fold][]; trail?: Hop[] }): void {
  arriving = true;
  state.trail = Array.isArray(kept.trail) ? kept.trail.filter((h) => h && typeof h.to === "string" && brief(h.to) && h.lane && h.kind) : [];
  const target = brief(a) ? a : nearest(a);
  state.scope = brief(kept.scope) && within(target, kept.scope) && fileRootOf(kept.scope) === fileRootOf(target) ? kept.scope : fileRootOf(target);
  const S = state.scope;
  state.folds = new Map(kept.folds.filter(([x, g]) => brief(x) && within(x, S) && (g === "face" || g === "whole")));
  state.folds.set(S, "whole");
  state.body!.briefs.forEach((b) => b.address !== S && state.folds.has(b.address) && foldOf(parentOf(b.address)) !== "whole" && state.folds.delete(b.address));
  prefixesOf(target)
    .filter((p) => within(p, S) && p !== target && opensInLane(p))
    .forEach((p) => foldOf(p) !== "whole" && setFold(p, "whole"));
  closeLay();
  state.focus = target;
  // a reload stands the reader where they were, so the map takes up that reading rather than the view's last wandering
  state.picked = target;
  state.onHead = headFor(target);
  attach();
  drawAll();
  scrollToFocus(false);
  arriving = false;
}

/** Arrives at an address: lays the lane afresh and scrolls the brief under the reading line. */
function arrive(a: string): void {
  arriving = true;
  const target = brief(a) ? a : nearest(a);
  // an arrival is a going, so what is selected on the map goes with it; scrolling alone never moves the selection
  state.picked = target;
  state.onHead = headFor(target);
  attach();
  state.scope = scopeFor(target);
  notice(target === a ? "" : `No brief at ${a}; showing ${target || "the root"} instead.`);
  lay();
  state.focus = target;
  drawAll();
  scrollToFocus(false);
  arriving = false;
}

let holdTimer: ReturnType<typeof setTimeout> | undefined;
function scrollToFocus(smooth: boolean): void {
  // a card is a place to stand as a brief is, and it is drawn as a card and not as a brief: asking for the brief alone,
  // a going that landed on one scrolled nowhere and left the reader wherever the lane happened to stand
  const at = cssEsc(state.focus);
  const art = ui.lane.querySelector<HTMLElement>(`.brief[data-a="${at}"], .card[data-a="${at}"]`);
  if (!art) return;
  // a tile is stood on at its share of its row, as the line reads it there
  const top = readTop(art) - ui.content.getBoundingClientRect().top;
  const target = scrollFor(top + 24);
  if (smooth) {
    holding = state.focus;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => (holding = null), 1200);
  }
  ui.scroll.scrollTo({ top: target, behavior: smooth ? "smooth" : "auto" });
  quiet();
}

/** How far a reader scrolls down in one run before the mark gets out of the way, and how far back up before it returns. */
const AWAY = { down: 140, up: 40 };
/** Where the lane stood at the last scroll, and how far the scrolling has run in one direction. */
const scrolled = { at: 0, run: 0 };

/**
 * The mark at the foot gets out of the way as a reader reads: it hides on a sustained scroll down and comes back on a
 * scroll up. A run in one direction is what counts, never a single delta, since the pull already reads the scroll's
 * direction at the top and the two must not fight.
 */
/** A scroll the page made is not the reader reading, so it neither hides the row nor counts towards hiding it. */
function quiet(): void {
  scrolled.at = ui.scroll.scrollTop;
  scrolled.run = 0;
  ui.strips.classList.remove("away");
}

function markAway(): void {
  const top = ui.scroll.scrollTop;
  const d = top - scrolled.at;
  scrolled.at = top;
  if (d === 0) return;
  scrolled.run = Math.sign(scrolled.run) === Math.sign(d) ? scrolled.run + d : d;
  // the mark leaves while a reader is reading; on the canvas there is no reading to leave, and going to a node scrolls
  // the lane out of sight, which would have taken the mark with it
  if (!narrow() || !fits().lane) return void ui.strips.classList.remove("away");
  if (scrolled.run > AWAY.down) ui.strips.classList.add("away");
  else if (scrolled.run < -AWAY.up) ui.strips.classList.remove("away");
}

/** Where the pointer last moved, and whether a scroll has come under it since. */
const pointer = { x: -1, y: -1, still: false };

/**
 * What a scroll moves in place each frame: the ground's wash, the tree's water, the shape's cursor and the lane's fade.
 * They are drawn after the scroll has read where the reader stands, each reading what it needs before writing, so the
 * page is laid out once a frame; drawn before that reading, the page was laid out twice, which a slower machine feels.
 */
function drawScrolled(): void {
  const at = { top: ui.scroll.scrollTop, height: ui.scroll.scrollHeight, client: ui.scroll.clientHeight };
  drawWater();
  if (state === bodyWorld) tintGround(at);
  drawShapeCursor();
  drawFade();
}

/** Scrolling moves the focus and nothing else; the address follows without entering the history. */
function onScroll(): void {
  scrolledTo();
  drawScrolled();
}

function scrolledTo(): void {
  // a scroll takes the tooltip away, except the callout, which is the finger's own answer to the scrubbing it caused
  if (!ui.tip.classList.contains("callout")) hideTip();
  closeSprouts();
  markAway();
  pointer.still = true;
  // scrolling swings the highlight back to the centre: what the pointer rested on is let go
  if (state.pointed !== null) {
    state.pointed = null;
    light();
    drawWings("point");
  }
  // a keyed move holds its target until the scroll has brought it to the line
  if (holding !== null) {
    // a card is held as a brief is, and a tile at its share of its row: held by its brief alone, a step onto a card let go
    // at once, and the line passing the tiles on the way handed the outline to each of them before it came to rest
    const held = ui.lane.querySelector<HTMLElement>(`:is(.brief, .card)[data-a="${cssEsc(holding)}"]`);
    const at = held ? readTop(held) - (readingLine() - 24) : 0;
    if (Math.abs(at) > 2) return;
    holding = null;
    clearTimeout(holdTimer);
  }
  const f = focusUnderLine();
  if (f === state.focus) return;
  const was = state.focus;
  // asked before the reading moves, since standing where the prose stood is what says the map is still on the reading
  const off = astray();
  state.focus = f;
  // The highlight is one. A reader who scrolls has moved where they are, so what is selected on the map follows the
  // reading line rather than staying where the arrows last left it, and return goes to where the reader is looking.
  // Nothing opens and nothing closes: only where the reader stands moves.
  //
  // The view follows the reading rather than every step of the line. A brief that places parts holds cards in its own
  // prose, and the line crosses each of them and comes back; easing the map to every one of those and back again made
  // it jump under a reader who was only scrolling. So a card the line crosses lights on the map and does not move it,
  // and the map eases only where the line reaches another brief.
  //
  // None of it happens once the reader has gone astray on the map. There the selection is theirs, and a scroll in the
  // lane would take it back from wherever they went looking; what still follows the reading is the lit way to it and
  // the row it stands on, so the map goes on saying where the prose is while they look elsewhere.
  if (canvasOn() && brief(f)) {
    if (off) {
      drawFocusMarks();
      drawEdges();
    } else {
      state.picked = f;
      state.onHead = headFor(f);
      if (lineBrief(f) === lineBrief(was)) state.followed = f;
      drawCanvas();
    }
  }
  if (!arriving) followHistory(hashFor(f));
  drawWings("focus");
  // the way down says where the reader stands, so it follows the reading
  drawCrumb();
  // on the canvas the focus is the brief the reader chose, and the foot carries its acts, so the row follows it
  if (narrow() && !fits().lane) drawChooser();
}

/** Changes folds under a function, keeping the acted-on brief's heading where it stood on the screen. */
function refold(change: () => void, anchor: string = state.focus, jump = false): void {
  record();
  const at = (a: string) => ui.lane.querySelector<HTMLElement>(`.brief[data-a="${cssEsc(a)}"]`)?.getBoundingClientRect().top;
  const before = at(anchor) ?? at(state.focus);
  const held = at(anchor) !== undefined ? anchor : state.focus;
  change();
  if (!inLane(state.focus)) state.focus = nearestInLane(state.focus);
  drawLane();
  const after = at(held);
  if (before !== undefined && after !== undefined) ui.scroll.scrollTop += after - before;
  // a brief folded from inside it takes the reader up with it: its heading returns to the reading line;
  // the jump is instant, since a smooth scroll is cancelled by any scroll that follows the press, as trackpad inertia does
  const top = at(held);
  const box = ui.scroll.getBoundingClientRect();
  if (jump && top !== undefined && (top < box.top + 8 || top > box.bottom - 40)) {
    state.focus = held;
    scrollToFocus(false);
  }
  followHistory(hashFor(state.focus));
  drawWings();
  light();
}

/** A fold toggles one brief between its face and whole. Unfolding a brief not in the lane unfolds what leads to it. */
function cycle(a: string): void {
  const b = brief(a);
  if (a === "" || !b || !unfolds(b)) return;
  // only a fold that takes away what stood under the reader moves them; unfolding, or folding elsewhere, never scrolls
  const jump = foldOf(a) === "whole" && within(state.focus, a);
  refold(
    () => {
      // in the lane a fold is the brief's fold. Where the lane does not hold it, the canvas drew it from another
      // reading, and there an absent fold means its level stands, so folding sets a face and unfolding takes it away
      if (inLane(a)) return setFold(a, nextFold(foldOf(a)));
      if (foldOf(a) === "face") state.folds.delete(a);
      else state.folds.set(a, "face");
    },
    a,
    jump,
  );
}

/** Moves the focus to an address that is in the lane, without changing any fold. */
function moveTo(a: string): void {
  // a card stands in the lane where its holder's prose draws it
  const drawn = isCard(brief(a)) && ui.lane.querySelector(`.card[data-a="${cssEsc(a)}"]`) !== null;
  if (a === state.focus || !(a === "" || inLane(a) || drawn)) return;
  state.focus = a;
  followHistory(hashFor(a));
  scrollToFocus(true);
  drawWings("focus");
}

/** Up: the parent of the focus becomes the focus, without folding anything. */
const up = (): void => moveTo(parentOf(state.focus));

/** Down into the level beneath: its first brief, when it stands in the lane. */
const down = (): void => moveTo(level(state.focus)[0]?.address ?? state.focus);

/** Scopes the lane to a brief: its holon becomes the whole, its heading the opening, and the registers count from it. */
function scopeTo(S: string, at?: string): void {
  if (S === state.scope || !brief(S)) return;
  record();
  move(depthOf(S) > depthOf(state.scope) ? "in" : "out", S);
  state.scope = S;
  // where the act says where the reader stands afterwards, that stands: going out of a reading leaves them on the card
  // that placed it, which lies within the new scope and so would otherwise keep a focus the lane no longer holds
  if (at !== undefined) state.focus = at;
  else if (!within(state.focus, S)) state.focus = S;
  // the selection goes with the reader, as it does on every other way of arriving. Without it a scope change made by
  // pulling past the top, or by a name in the way down, moved the prose and left the map's selection behind
  state.picked = state.focus;
  state.onHead = headFor(state.focus);
  attach();
  lay();
  drawAll();
  scrollToFocus(false);
  // a change of scope is a step of its own in the browser's history as well
  enterHistory(hashFor(state.focus));
  settleTrail();
}

/**
 * Going out of this reading: the lane takes the reading that placed it, and the reader stands on the card, beside the
 * reading rather than inside it, which is where going in with return left from.
 * The boundary is what going out crosses, so the reading above it is where it lands, not the heading that placed it.
 */
function popUp(): void {
  const card = state.scope;
  if (card === "") return;
  const out = fileRootOf(parentOf(card));
  if (out === card) return;
  scopeTo(out, card);
  // the lane is measured as it is laid, and what a card draws of the reading behind it settles a frame later, so the
  // landing is taken again once it has: without it the card came to rest a card's height below the reading line
  frame(() => void (state.focus === card && scrollToFocus(false)));
}

/** How long the space bar is held before it acts on the whole scope rather than the brief in focus. */
const HOLD = 450;

/** Space held: every brief in the scope unfolded whole, the heading in focus kept where it stands. */
function unfoldAll(): void {
  refold(() =>
    state.body!.briefs.forEach((b) => b.address !== state.scope && within(b.address, state.scope) && unfolds(b) && setFold(b.address, "whole")),
  );
}

/** Shift and space held: every brief in the scope folded to its face, the reader taken up with what they stood in. */
function foldAll(): void {
  refold(() => level(state.scope).forEach((b) => setFold(b.address, "face")), state.focus, true);
}

/** The previous or the next brief in the lane's order. */
function step(delta: number): void {
  // the reading as it is drawn, a card where its link stood, so a step stops on each card as the reading line does
  const order = all<HTMLElement>(".brief, .card", ui.lane).map((el) => el.dataset.a!);
  const i = order.indexOf(state.focus);
  const j = clamp(i + delta, 0, order.length - 1);
  moveTo(i < 0 ? order[0] ?? "" : order[j]);
}

// ### 3.14.1 Pull past the top
//
// At the top of a scope, scrolling up beyond where the lane can go fills a
// gauge, and when it is full the reader is taken up a level, as some
// applications refresh when pulled past their top. A pull that stops drains.

/** How far a pull must go before it takes the reader up. */
const PULL = 300;
/** How much of a pull passes unseen, so the tail of a scroll that only just reached the top does not flash the gauge. */
const PULL_DEAD = 0.08;
let pulled = 0;
let pullTimer: ReturnType<typeof setTimeout> | undefined;
/** The world whose gauge the pull fills, since the pull is one and each prose has a gauge of its own. */
let pullIn: WorldName = "body";
/** When the last wheel event came, and whether a push has been felt: momentum is an unbroken stream, a new swipe begins after a gap. */
let lastWheelAt = 0;
let pushing = false;
/** The gap in the stream that means a gesture has begun: momentum never pauses this long, and a finger touching the pad stops it dead. */
const PULL_GAP = 50;
/** Whether a pull has already taken the reader out and the hand has not yet let go: one movement of the hand is one act. */
let spent = false;

/**
 * Whether a wheel event came from a notched mouse wheel rather than a trackpad. No browser says; a wheel arrives as
 * whole notches of a hundred or more, or in lines, where a trackpad arrives as small fractional deltas.
 */
const notched = (e: WheelEvent): boolean => e.deltaMode !== 0 || (Math.abs(e.deltaY) >= 100 && Number.isInteger(e.deltaY));

/**
 * Takes a wheel at the lane: up at the top of a scope, in the same movement that reached it, fills the gauge; anything
 * else lets it drain. A pull that stops springs back after a second of quiet, long enough for a second swipe to continue
 * the first; a mouse wheel's notches come slower still, so its pull is kept longer between them.
 */
function pull(e: WheelEvent): void {
  clearTimeout(pullTimer);
  // a wheel in the other world lets go of the pull in the one whose gauge it was filling
  if (pullIn !== worldNow()) (inNamed(pullIn, restPull), (pullIn = worldNow()));
  const now = performance.now();
  const gap = now - lastWheelAt;
  lastWheelAt = now;
  const rest = notched(e) ? 1500 : 1000;
  // One movement of the hand is one pull: a swipe carries on past the moment the gauge fills, and the rest of it must
  // not carry the reader out of the reading it landed in as well. A spent pull waits for the hand to let go, a push the
  // other way or the quiet the gauge springs back after, so it is asked before anything about where the lane stands.
  if (spent) {
    if (e.deltaY > 0) spent = false;
    else pullTimer = setTimeout(restIn(worldNow()), rest);
    return drainPull();
  }
  if (state.scope === "" || ui.scroll.scrollTop > 0 || e.deltaY >= 0) return drainPull();
  // the momentum of a scroll that reaches the top must never count. Momentum is an unbroken stream of events, and a
  // finger touching the pad stops it dead before its swipe begins, so the pull arms only on an upward event at the top
  // that comes after a gap in the stream, or on a wheel's notch
  if (gap > PULL_GAP || notched(e)) pushing = true;
  if (!pushing) return;
  pulled = Math.min(PULL, pulled + -e.deltaY);
  drawPull(false);
  if (pulled >= PULL) {
    pulled = 0;
    spent = true;
    pushing = false;
    drawPull(true);
    pullTimer = setTimeout(restIn(worldNow()), rest);
    return popUp();
  }
  // a swipe with its momentum seldom reaches the whole pull, so the pull is held long enough for the next swipe to continue it
  pullTimer = setTimeout(restIn(worldNow()), rest);
}

/** The gauge springs back. */
function drainPull(): void {
  pushing = false;
  if (pulled === 0) return;
  pulled = 0;
  drawPull(true);
}

/** The pull let go of in the world whose gauge it filled, since a timer runs wherever the state happens to stand. */
const restIn = (w: WorldName) => (): void => void inNamed(w, restPull);

/** The hand has let go: the gauge springs back and a spent pull can be made again. */
function restPull(): void {
  spent = false;
  drainPull();
}

/** The gauge: a line over the top of the lane that fills from its middle out past the dead zone, and eases back when it drains. */
function drawPull(ease: boolean): void {
  const g = ui.pull;
  const share = Math.max(0, (pulled / PULL - PULL_DEAD) / (1 - PULL_DEAD));
  g.classList.toggle("easing", ease);
  g.style.setProperty("--pull", share.toFixed(3));
  if (share > 0) g.hidden = false;
  else if (ease) setTimeout(() => Number(g.style.getPropertyValue("--pull")) === 0 && (g.hidden = true), 260);
  else g.hidden = true;
}

// ### 3.14.2 The rail answers a finger
//
// A finger is only a fatter pointer, so the rail answers it as the shape
// answers a pointer, in a touch grain. The finger comes down and the lane is
// laid where it stands, live, so a reader sees what they are scrubbing past
// rather than a preview of it, and the callout says beside the thumb what
// stands there, on the side away from the edge, so the hand never covers the
// answer. Sliding away from the rail's own edge past a threshold arms a reset:
// the callout says so, and letting go there lays the lane back where it stood.
// Coming back onto the rail takes up the scrub again, so nothing is committed
// until the finger lifts. The reset is the undo the lane already keeps with a
// direction given to it: touching down records the lane, as every change does.

/** How far past the rail the thumb slides before letting go lays the lane back. */
const RESET = 60;
/** Whether the thumb has slid off the rail far enough that letting go would lay the lane back. */
let armed = false;

/**
 * Lays the lane at the point of the rail the finger is on, since that point is the place the reader is asking to see.
 * It is a preview while the finger is down: the lane follows it, the callout names what is there, and letting go
 * leaves it. Sliding off past the threshold arms the reset instead, and the lane is left where it is until the finger
 * lifts, which then lays it back.
 */
function railScrub(x: number, y: number): void {
  const svg = hostOf("shape").querySelector<SVGSVGElement>("svg.shape");
  if (!svg) return;
  const r = svg.getBoundingClientRect();
  // away from the rail's own edge: right of a rail at the left, left of one at the right
  const right = fits().railSide === "left";
  armed = right ? x > r.right + RESET : x < r.left - RESET;
  if (!armed) {
    const k = Number(svg.dataset.k);
    ui.scroll.scrollTop = (y - r.top - 4) / k - ui.scroll.clientHeight / 2;
  }
  railCallout(y, right ? r.right : r.left);
}

/** The callout: what the finger is over, drawn as the tooltip draws a brief, or what letting go will do once the reset is armed. */
function railCallout(y: number, edge: number): void {
  const t = ui.tip;
  const b = brief(focusUnderLine());
  t.classList.add("callout");
  t.innerHTML = armed ? `<span class="name plain">let go to lay the lane back</span>` : b ? `${pathHtml(b.address)}<span class="name">${esc(b.title || state.body!.title)}</span>` : "";
  t.hidden = false;
  // beside the thumb on the side away from the edge the rail stands on, so the hand never covers the answer
  t.style.left = `${Math.round(fits().railSide === "left" ? edge + 14 : edge - 14 - t.offsetWidth)}px`;
  t.style.top = `${Math.round(clamp(y - t.offsetHeight / 2, 8, innerHeight - t.offsetHeight - 8))}px`;
}

// ### 3.14.3 The gestures
//
// Each gesture is a small function of its own: what the pointer does, a press, a
// drag, the wheel and the keys, each with what it keeps between events beside it.
// The wiring beneath says only which of them listens to what.

const named = (e: Event) => (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-a]") ?? null;

/** Runs something in a world, the history's only once it has been read. */
const runIn = (w: WorldName, fn: () => void): void => void (w === "history" && gitReady() ? inGit(fn) : onBody(fn));

/** Lays the row again and what each world measures against it, without drawing either prose again. */
const relayRow = (): void => {
  onBody(() => (drawLayout(), drawCrumb(), alignEnds(), drawAdjuncts()));
  inGit(() => gitShown() && (drawCrumb(), alignEnds(), drawAdjuncts()));
  drawWings();
};

/** Closes the levels the tree's sprouts stood open, which were only a look; a pointer leaving the tree takes a moment first. */
let sproutsLeaving: ReturnType<typeof setTimeout> | undefined;
function closeSprouts(): void {
  clearTimeout(sproutsLeaving);
  sproutsLeaving = undefined;
  if (!sproutOpen.size) return;
  sproutOpen.clear();
  drawWings();
}

function onPointerMove(e: PointerEvent): void {
  // a level a sprout stood open goes once the pointer has left the tree, a moment after, so a pointer passing out and back keeps it
  if (sproutOpen.size) {
    const within = !!(e.target as Element).closest?.(".slot:has(> .tree)");
    if (within) clearTimeout(sproutsLeaving), (sproutsLeaving = undefined);
    else if (sproutsLeaving === undefined) sproutsLeaving = setTimeout(closeSprouts, 400);
  }
  // over the overview of the layouts nothing beneath answers, and only the tooltip follows
  if ((e.target as Element).closest?.("#layouts")) return tip(e);
  // after a scroll, a pointer lights a brief only once it has travelled a little: a scroll that comes to rest under a
  // still pointer makes the browser send a move of its own, which would light whatever the scroll left beneath it.
  // Otherwise every move counts, so the highlight never lags behind the region the pointer is in
  if (pointer.still && Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) < 4) return;
  pointer.still = false;
  pointer.x = e.clientX;
  pointer.y = e.clientY;
  // the canvas takes the keys while the pointer rests on it, and they go back to the prose when it leaves
  const target = e.target as HTMLElement;
  pointerOn = target.closest?.(".canvas") ? "canvas" : target.closest?.(".scroll") ? "lane" : target.closest?.("#dish") ? "dish" : null;
  // and the history's prose and canvas take them while the pointer rests there, and the body's take them back; the
  // figures follow, so they tell of what the reader is looking at, and pointing at a figure moves neither
  if (pointerOn !== null) {
    const was = keysWorld();
    pointerWorld = worldOfEl(target);
    if (keysWorld() !== was) drawWings();
  }
  // a program's head shows while the pointer is near its top edge, and not while a program is being moved
  if (!narrow() && !drag) {
    const near = headNear(e.clientX, e.clientY);
    if (near !== nearHead) {
      ui.heads.querySelector(".near")?.classList.remove("near");
      nearHead = near;
      if (near !== null) ui.heads.querySelector(`[data-head="${cssEsc(near)}"]`)?.classList.add("near");
    }
  }
  const el = named(e);
  all<HTMLElement>(".keep").forEach((k) => k.classList.remove("keep"));
  // a link keeps its brief's ink, since the link is read in the sentence it sits in; and a card keeps it because the
  // brief's opacity would take the card down with it, and a card pointed at is the one thing that must not give way
  if (el && el.closest(".lane") && (el.tagName === "A" || el.closest(".card"))) el.closest(".brief")?.classList.add("keep");
  // reaching for the switch, or for one of git's programs in the dock, reads the history ahead of the press
  if (el === null && target.closest?.('[data-mode], .dock [data-program^="git"]')) readAhead();
  // pointing lights in the world the element belongs to, and lets go of what the other world had lit
  const w = el ? worldOfEl(el) : null;
  onBody(() => point(w === "body" ? el!.dataset.a! : null));
  inGit(() => point(w === "history" ? el!.dataset.a! : null));
  tip(e);
}

function onPointerLeave(): void {
  onBody(() => point(null));
  inGit(() => point(null));
  hideTip();
  pointerOn = null;
  nearHead = null;
  ui.heads.querySelector(".near")?.classList.remove("near");
}

// a press acts in the world of what it lands on
const onClick = (e: MouseEvent): void => {
  hideTip();
  const t = e.target as HTMLElement;
  // a link within the body is followed by the page itself, as a change that can be undone; one held with a modifier is left to the browser
  const inner = t.closest<HTMLAnchorElement>('a[href^="#/"]');
  // in the history an address is the history's, which the browser cannot open, so it is followed here whatever is held
  if (inner && (inPast() || !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey))) {
    e.preventDefault();
    return void follow(inner.dataset.link ?? decodeURIComponent(inner.getAttribute("href")!.slice(2)));
  }
  // the overview answers its own presses before anything of the page, a selection left in the prose included, and a press
  // on its ground lets it go; the clicks that follow a press that let it go land on the page beneath, so they are let go
  if (performance.now() < overviewQuiet) return;
  if (t.closest(".dock [data-overview]") && byHand()) return void raiseOverview(!overview);
  if (t.closest("#layouts")) {
    const drop = t.closest<HTMLElement>("[data-droplayout]");
    if (drop) return void dropLayout(Number(drop.dataset.droplayout));
    if (t.closest("[data-addlayout]")) return void addLayout();
    const card = t.closest<HTMLElement>("[data-layin]");
    if (card) layIn(Number(card.dataset.layin));
    overviewQuiet = performance.now() + 400;
    return void raiseOverview(false);
  }
  // a selection left in the prose swallowed every press elsewhere, and the canvas selects nothing of its own
  if (t.closest("a[href]") || (!t.closest(".canvas") && window.getSelection()?.toString())) return;
  // a badge takes its own press, wherever it stands, and acts on the address it carries rather than on the focus
  const badge = t.closest<HTMLElement>("[data-act]");
  if (badge) {
    const act = ACTIONS[badge.dataset.act!];
    void (act && act.can(badge.dataset.a) && act.run(badge.dataset.a));
    // an act taken from the foot changes what the foot has left to offer, and nothing else would draw it again
    return void (badge.closest(".strip") && drawChooser());
  }
  // the switch turns the lane and the canvas to the history, and back
  if (t.closest("[data-mode]")) return void turnNarrow();
  // the face stands for what is selected, so a press on it reads that, which is what the reader opened it to decide
  if (t.closest(".pickface") && state.picked && brief(state.picked)) return void goTo(state.picked);
  // on the canvas one press selects a node and opens what it leads to; a press again on what is selected reads it
  const crow = t.closest<HTMLElement>(".crow");
  if (crow) {
    if (scrubbing) return;
    const a = crow.dataset.a!;
    const head = crow.dataset.head === "1";
    if (narrow() && !fits().lane) card.a = a;
    // one press selects, two presses go. Opening a reading is an act of its own and never rides on a press, since a
    // reader who presses to look at a node has not asked for the map to grow
    if (state.picked === a && state.onHead === head) readOn(a);
    else pickNode(a, null, head);
    drawCard();
    return void drawChooser();
  }
  // a press on the canvas that is not a row lets the card go, as pressing away from a thing lets it go anywhere
  if (t.closest(".canvas") && !t.closest("#card") && card.a !== null && !scrubbing) dropCard();
  const dc = t.closest<HTMLElement>("[data-depth]");
  if (dc) return void unfoldTo(Number(dc.dataset.depth));
  if (t.closest(".canvas") && scrubbing) return;
  const fold = t.closest<HTMLElement>("[data-fold]");
  if (fold) return void cycle(fold.dataset.fold!);
  // a row's sprout stands its level in the tree in its place, the tree's own and a level a press
  const sprout = t.closest<HTMLElement>(".tree .sprout");
  const row = sprout?.previousElementSibling as HTMLElement | null | undefined;
  if (row?.dataset.a !== undefined) return void (sproutOpen.add(row.dataset.a), drawWings());
  // a step of the tree's way lays its level whole beside it, or closes it back to the step
  const beside = t.closest<HTMLElement>("[data-beside]");
  if (beside) {
    const a = beside.dataset.beside!;
    if (!besideOpen.delete(a)) besideOpen.add(a);
    return void drawWings();
  }
  // a card is the part itself, standing here: pressing it goes there, as pressing a figure's cell does
  const opened = t.closest<HTMLElement>(".lane .card[data-card]");
  if (opened) return void goTo(opened.dataset.card!);
  const pick = t.closest<HTMLElement>(".strip [data-widget]");
  if (pick) return void (narrow() && chooseNarrow(pick.dataset.widget!));
  // a program's icon in the dock takes it away, and a second press puts it back where it stood; a drag is not a press
  const program = t.closest<HTMLElement>(".dock [data-program]");
  if (program) return void (scrubbing || pressProgram(program.dataset.program!));
  // a gutter is a setting of the prose it stands beside, set in its head
  const gutter = t.closest<HTMLElement>("[data-gutter]");
  if (gutter) {
    const [w, i] = gutter.dataset.gutter!.split(":") as ["body" | "history", string];
    const g = settings.gutters[w].slice() as [string | null, string | null];
    g[Number(i)] = g[Number(i)] ? null : "links";
    settings.gutters = { ...settings.gutters, [w]: g };
    saveSettings();
    return void drawAll();
  }
  // a canvas's following, the plate's reach and the tree's room are settings of their own, set in their heads
  const toggle = t.closest<HTMLElement>("[data-toggle]")?.dataset.toggle;
  if (toggle) {
    const [what, w] = toggle.split(":") as [string, "body" | "history"];
    if (what === "follow") {
      settings.follow = { ...settings.follow, [w]: !settings.follow[w] };
      // turned on, it takes the reader's place up again at once
      if (settings.follow[w]) inNamed(w, () => ((state.followed = null), canvasOn() && followFocus()));
    } else if (what === "from") settings.mapFrom = { ...settings.mapFrom, [w]: settings.mapFrom[w] === "scope" ? "whole" : "scope" };
    else if (what === "levels") settings.treeLevels = settings.treeLevels === "unfolded" ? "all" : "unfolded";
    else if (what === "whole") settings.treeWhole = settings.treeWhole === "whole" ? "way" : "whole";
    else if (what === "sprouts") settings.treeSprouts = settings.treeSprouts === "shown" ? "hidden" : "shown";
    else if (what === "shapeRoom") settings.shapeRoom = settings.shapeRoom === "wide" ? "narrow" : "wide";
    else if (what === "room") settings.treeRoom = settings.treeRoom === "open" ? "dense" : "open";
    else if (what === "grain") settings.plateGrain = settings.plateGrain === "file" ? "brief" : "file";
    else settings.plate = settings.plate === "scope" ? "whole" : "scope";
    saveSettings();
    return void drawAll();
  }
  const set = t.closest<HTMLElement>("[data-set]");
  if (set) {
    const v = set.dataset.value!;
    const key = set.dataset.set as keyof Settings;
    (settings as unknown as Record<string, unknown>)[key] = typeof DEFAULTS[key] === "number" ? Number(v) : v;
    // what a brief weighs is in the index, so a change of weight indexes the body again
    if (key === "weight") {
      onBody(() => (state.index = indexBody(state.body!)));
      inGit(() => (state.index = indexBody(state.body!)));
    }
    // the settings were pressed to make this change, so they stay open as the page turns fixed or laid by hand
    if (key === "arrange") {
      arrangeChosen = true;
      // the row was measured as the other arrangement laid it, so it is measured again before it is asked of
      laidNow = null;
      fixedNow = null;
      fixedOpen = byHand() ? [] : ["settings"];
      if (byHand() && !whereIs("settings")) settings.layout = added("settings") ?? settings.layout;
      if (!byHand()) (raiseOverview(false), (narrowWorld = "body"));
    }
    if (key === "git") {
      settings.layout = offeredLayout(settings.layout);
      settings.layouts = settings.layouts.map((h) => h && withHeld(h, heldNow));
      if (settings.git === "off") narrowWorld = "body";
    }
    saveSettings();
    return void drawAll();
  }
  // a hop of the trail lays the lane back as it stood there
  const hop = t.closest<HTMLElement>("[data-hop]");
  if (hop) return void backTo(Number(hop.dataset.hop));
  // a level above, in the shape or the crumb, scopes out to itself
  const scope = t.closest<HTMLElement>("[data-scope]");
  if (scope) return void scopeTo(scope.dataset.scope!);
  const go = t.closest<HTMLElement>("[data-go]");
  if (go) return void goTo(go.dataset.go!);
  const cell = t.closest<HTMLElement>("svg.fig [data-a]");
  if (!cell || scrubbing) return;
  // in the shape the blocks go and the room to their right folds or unfolds; in the other figures a press goes and the modifier folds
  const press = t.closest<HTMLElement>("[data-press]")?.dataset.press;
  const folds = press ? press === "fold" : e.metaKey || e.ctrlKey;
  return void (folds ? cycle(cell.dataset.a!) : goTo(cell.dataset.a!));
};

// dragging: a knob turns, the shape scrubs
let drag: {
  kind: "knob" | "shape" | "rail" | "canvas" | "card" | "move" | "seam" | "vseam";
  el: HTMLElement;
  x: number;
  y: number;
  start: number;
  vx?: number;
  vy?: number;
  moved: boolean;
  /** a program being moved, where it would land, the row before the drag, the width it was pulled to, and where the row last moved */
  k?: string;
  zone?: Zone | null;
  from?: Column[];
  w?: number;
  still?: { x: number; y: number };
  /** a gap being pulled: the columns either side, or the stack and the figure above it, and what they stood at */
  sides?: [number | null, number | null];
  widths?: Map<number, number>;
  heights?: number[];
  /** the world the drag began in, which a pan or a scrub goes on acting in */
  world?: WorldName;
} | null = null;

const pointerDown = (e: PointerEvent): void => {
  if (e.button !== 0) return;
  // wide, a gap is pulled, and a program is taken by its grip, by its icon in the dock, or anywhere with alt held
  if (!narrow()) {
    const t = e.target as HTMLElement;
    const seam = t.closest<HTMLElement>("[data-seam]");
    const vseam = t.closest<HTMLElement>("[data-vseam]");
    // a fixed page is sized but never rearranged, so only its gaps are taken hold of
    const grip = byHand() ? (t.closest<HTMLElement>("[data-grip]") ?? t.closest<HTMLElement>(".dock [data-program]")) : null;
    const held = byHand() && e.altKey && !grip ? programAt(e.clientX, e.clientY) : null;
    const at = { el: ui.areas, x: e.clientX, y: e.clientY, start: 0, moved: false };
    if (seam) {
      const sp = laid().spaces[Number(seam.dataset.seam)];
      drag = { ...at, kind: "seam", sides: [sp.left, sp.right], widths: new Map(laid().cols.map((c) => [c.c, c.w])) };
    } else if (vseam) {
      const [c, i] = vseam.dataset.vseam!.split(":").map(Number);
      const heights = layoutNow()[c].items.filter((it) => (WIDGETS[it.k] as Figure)?.grow).map((it) => slots.get(`fig:${it.k}`)?.height ?? FIGURE_FLOOR);
      drag = { ...at, kind: "vseam", sides: [c, i], heights };
    } else if (grip || held) drag = { ...at, kind: "move", k: grip?.dataset.grip ?? grip?.dataset.program ?? held!, zone: null };
    if (drag) {
      // a press on an icon of the dock is still a press: only the text a drag would select is spared, and the pointer
      // is held only once it moves, since holding it at the press would hand the press itself to the page
      if (!grip?.dataset.program) e.preventDefault();
      return;
    }
  }
  const knob = (e.target as HTMLElement).closest<HTMLElement>("[data-knob]");
  const held = (e.target as HTMLElement).closest<HTMLElement>("#card");
  const map = (e.target as HTMLElement).closest<HTMLElement>("svg.shape");
  const el = e.target as HTMLElement;
  // only the ground pans: a press on a row, on the acts or on the face is a press, and a shake of the hand in it
  // must neither cancel it nor drag the map out from under the reader
  const cv = el.closest(".depth") || el.closest(".crow") || el.closest(".field") || el.closest(".pickface") ? null : el.closest<HTMLElement>(".canvas");
  if (held && !(e.target as HTMLElement).closest("[data-act]")) drag = { kind: "card", el: held, x: e.clientX, y: e.clientY, start: card.h, moved: false };
  else if (knob) drag = { kind: "knob", el: knob, x: e.clientX, y: e.clientY, start: settings[knob.dataset.knob as Knob["key"]], moved: false };
  // on the rail the point the finger is on is the place the reader is asking to see, so the lane goes there at once
  // and the callout, beside the thumb, names it; the lane as it stood is recorded so the reset can lay it back
  else if (map && onRail() && touch) {
    e.preventDefault();
    record();
    drag = { kind: "rail", el: map, x: e.clientX, y: e.clientY, start: ui.scroll.scrollTop, moved: true };
    scrubbing = true;
    document.body.classList.add("scrubbing");
    railScrub(e.clientX, e.clientY);
  } else if (map) drag = { kind: "shape", el: map, x: e.clientX, y: e.clientY, start: ui.scroll.scrollTop, moved: false };
  else if (cv) {
    drag = { kind: "canvas", el: cv, x: e.clientX, y: e.clientY, start: 0, vx: state.view.x, vy: state.view.y, moved: false };
  }
  // the capture is taken on the area rather than on what the press landed on, since a redraw between the press and
  // its release would detach that element and the release would never reach the page
  if (drag)
    try {
      drag.el.setPointerCapture?.(e.pointerId);
    } catch {}
};

const dragged = (e: PointerEvent): void => {
  if (!drag) return;
  if (drag.kind === "rail") return void railScrub(e.clientX, e.clientY);
  if (drag.kind === "move" || drag.kind === "seam" || drag.kind === "vseam") {
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      scrubbing = true;
      try {
        ui.areas.setPointerCapture(e.pointerId);
      } catch {}
      hideTip();
      nearHead = null;
      ui.heads.querySelector(".near")?.classList.remove("near");
      document.body.classList.add(drag.kind === "move" ? "moving" : drag.kind === "seam" ? "pulling" : "pulling-v");
    }
    if (drag.kind === "move") {
      if (!drag.from) {
        drag.from = layoutNow();
        const at = whereIs(drag.k!);
        drag.w = at && drag.from[at.c].items.length === 1 ? drag.from[at.c].w : undefined;
      }
      // once the row has moved, the pointer travels a little before it moves again, so two places never trade back and forth
      if (drag.still && Math.hypot(e.clientX - drag.still.x, e.clientY - drag.still.y) < 12) return;
      const z = zoneAt(e.clientX, e.clientY, drag.k!, drag.from);
      if (z === "stay") return;
      drag.zone = z;
      if (showMove(drag.k!, z, drag.from, drag.w)) drag.still = { x: e.clientX, y: e.clientY };
      return;
    }
    if (drag.kind === "seam") pullSeam(drag.sides![0], drag.sides![1], e.clientX - drag.x, drag.widths!);
    else pullStack(drag.sides![0]!, drag.sides![1]!, e.clientY - drag.y, drag.heights!);
    // the row is laid again under the hand; the maps are fitted to their new widths once the hand lets go
    return void relayRow();
  }
  // the card takes the whole of the movement: it grows until it is as tall as it may stand, and what is left over
  // scrolls its prose; going the other way the prose comes back first and then the card comes down
  if (drag.kind === "card") {
    const hold = ui.card.querySelector<HTMLElement>(".hold");
    const up = drag.y - e.clientY;
    drag.y = e.clientY;
    if (Math.abs(up) > 1) drag.moved = true;
    if (up > 0) {
      const grow = Math.min(up, Math.max(0, cardMost() - card.h));
      card.h += grow;
      if (hold) hold.scrollTop += up - grow;
    } else {
      const back = Math.min(-up, hold?.scrollTop ?? 0);
      if (hold) hold.scrollTop -= back;
      card.h = Math.max(0, card.h - (-up - back));
    }
    ui.card.style.height = `${Math.round(card.h)}px`;
    return;
  }
  // up or right turns a meter up; the shape scrubs by height alone
  const dy = drag.kind === "knob" ? e.clientY - drag.y - (e.clientX - drag.x) : e.clientY - drag.y;
  // what counts as a movement is distance travelled, not height: the canvas pans in both directions, and a press
  // with a shake in it was being taken for a drag and swallowed
  const gone = drag.kind === "canvas" ? Math.hypot(e.clientX - drag.x, e.clientY - drag.y) : Math.abs(dy);
  if (!drag.moved && gone < 4) return;
  drag.moved = true;
  scrubbing = true;
  if (drag.kind === "canvas") {
    // dragging the ground is going looking, as panning by the wheel is
    state.panned = true;
    state.view.x = drag.vx! + (e.clientX - drag.x);
    state.view.y = drag.vy! + (e.clientY - drag.y);
    applyView(false);
  } else if (drag.kind === "knob") {
    drag.el.classList.add("turning");
    const k = KNOBS.find((k) => k.key === drag!.el.dataset.knob)!;
    settings[k.key] = onSteps(k, drag.start - (dy / 150) * (k.max - k.min));
    drawLayout();
    drawAdjuncts();
    drawMeter(drag.el);
    if (k.key === "speed") drawTimes();
  } else {
    const k = Number(drag.el.dataset.k);
    ui.scroll.scrollTop = drag.start + dy / k;
  }
};

const release = () => runIn(drag?.world ?? "body", letGoOf);

/** A move cancelled, by the browser, by leaving the window or by escape, puts the row back as it stood before the drag. */
const cancelMove = (): void => {
  if (drag?.kind !== "move") return;
  if (drag.from) drag.zone = null;
  else {
    // cancelled before it moved, the release that follows is not a press either
    drag.moved = false;
    scrubbing = true;
    document.addEventListener("pointerup", () => setTimeout(() => (scrubbing = false), 0), { once: true });
  }
  letGoOf();
};

const letGoOf = () => {
  if (drag?.kind === "move" || drag?.kind === "seam" || drag?.kind === "vseam") {
    document.body.classList.remove("moving", "pulling", "pulling-v");
    ui.strips.querySelector(".dock")?.classList.remove("taking");
    const { kind, k, zone, moved, from } = drag;
    drag = null;
    setTimeout(() => (scrubbing = false), 0);
    if (!moved) return;
    // the row already stands as it will: taken to the dock, it remembers where it stood; let go nowhere, it goes back
    if (kind === "move") nearHead = null;
    if (kind === "move" && from) {
      if (zone?.kind === "dock") remember(k!, from);
      if (!zone) settings.layout = from;
    }
    saveSettings();
    return void drawAll();
  }
  // let down past the least it is held at, the card goes, with what was chosen; anywhere else it stays where the
  // finger left it, since the reader put it there
  if (drag?.kind === "card") {
    if (card.h < CARD.least) dropCard();
    else drawCard();
  }
  if (drag?.kind === "knob") drag.el.classList.remove("turning");
  if (drag?.kind === "knob" && drag.moved) (saveSettings(), drawChooser(), drawWingsAligned());
  if (drag?.kind === "rail") {
    document.body.classList.remove("scrubbing");
    ui.tip.classList.remove("callout");
    hideTip();
    if (armed) undo();
    // a scrub drags the pointer across the prose, and the browser takes that for a selection
    getSelection?.()?.removeAllRanges();
    armed = false;
  }
  drag = null;
  setTimeout(() => (scrubbing = false), 0);
};

// a gap pressed twice gives the programs either side their own widths back, and a stack its even shares
function onDoubleClick(e: MouseEvent): void {
  if (overview || performance.now() < overviewQuiet) return;
  const t = e.target as HTMLElement;
  // a meter pressed twice goes back to where the page set it
  const knob = t.closest<HTMLElement>("[data-knob]");
  if (knob) return void turnKnob(knob, DEFAULTS[knob.dataset.knob as Knob["key"]]);
  const seam = t.closest<HTMLElement>("[data-seam]");
  const vseam = t.closest<HTMLElement>("[data-vseam]");
  if (!seam && !vseam) return;
  const L = layoutNow().map((c) => ({ ...c, items: c.items.map((it) => ({ ...it })) }));
  if (seam) {
    const sp = laid().spaces[Number(seam.dataset.seam)];
    [sp.left, sp.right].forEach((c) => c !== null && L[c] && delete L[c].w);
  } else L[Number(vseam!.dataset.vseam!.split(":")[0])]?.items.forEach((it) => delete it.h);
  keepWidths(L);
  saveSettings();
  drawAll();
}

// over the lane the browser scrolls it, and the pull only watches — except once a pull has been spent, where the rest
// of the same movement would scroll the reading it just landed in away from the card it put the reader on
const pullOn = (el: HTMLElement, w: WorldName) =>
  el.addEventListener(
    "wheel",
    (e) =>
      runIn(w, () => {
        pull(e);
        // asked after, so the very event that spent the pull does not scroll the reading it landed in: the browser
        // applies its own scroll once the handler returns
        if (spent && e.deltaY < 0) e.preventDefault();
      }),
    { passive: false },
  );

// over the map the wheel pans, and with a pinch, which arrives as a wheel with the control key, it zooms about the pointer
const wheelOn = (el: HTMLElement, w: WorldName) =>
  el.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      hideTip();
      runIn(w, () => {
        // moving the map by hand is going looking: from here the reading no longer drags the view back
        state.panned = true;
        if (e.ctrlKey || e.metaKey) return zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01));
        state.view.x -= e.deltaX;
        state.view.y -= e.deltaY;
        applyView(false);
      });
    },
    { passive: false },
  );

// the depth strip scrubs: with the button held, crossing a cell sets that depth
const scrubOn = (el: HTMLElement, w: WorldName) =>
  el.addEventListener("pointerover", (e) => {
    const dc = (e.target as HTMLElement).closest<HTMLElement>("[data-depth]");
    if (dc && e.buttons & 1) runIn(w, () => unfoldTo(Number(dc.dataset.depth)));
  });

// Safari sends a pinch as a gesture of its own, with the scale so far
let pinch = 1;

const pinchOn = (el: HTMLElement, w: WorldName) => {
  el.addEventListener("gesturestart", (e) => ((pinch = 1), e.preventDefault()));
  el.addEventListener("gesturechange", (e) => {
    e.preventDefault();
    const g = e as Event & { scale: number; clientX: number; clientY: number };
    runIn(w, () => zoomAt(g.clientX, g.clientY, g.scale / pinch));
    pinch = g.scale;
  });
};

// the flick: a small reversal of the scroll, down then up then down within a moment, cycles the brief in focus
const legs: { t: number; d: number }[] = [];

let flicked = 0;

const flick = (e: WheelEvent): void => {
    if (!settings.flick || Math.abs(e.deltaY) < 2) return;
    const now = performance.now();
    const last = legs.at(-1);
    if (last && Math.sign(last.d) === Math.sign(e.deltaY)) last.d += e.deltaY;
    else legs.push({ t: now, d: e.deltaY });
    while (legs.length && now - legs[0].t > 260) legs.shift();
    const atEnd = ui.scroll.scrollTop <= 0 || ui.scroll.scrollTop >= ui.scroll.scrollHeight - ui.scroll.clientHeight - 1;
    if (legs.length >= 3 && now - flicked > 600 && !atEnd) {
      const [a, b, c] = legs.slice(-3);
      if (Math.abs(a.d) > 6 && Math.abs(b.d) > 6 && Math.abs(c.d) > 6 && Math.abs(a.d + b.d + c.d) < 80) {
        flicked = now;
        legs.length = 0;
        cycle(state.focus);
      }
    }
};

const flickOn = (el: HTMLElement, w: WorldName) => el.addEventListener("wheel", (e) => runIn(w, () => flick(e)), { passive: true });

// Every key fires an action from the table, and nothing is named here: a chord is looked up, and taken only where the
// action says it can be. The space bar keeps its own discipline, since it acts when it is let go, so a reader who only
// scrolls never reaches for the pointer, and held a moment it acts on the whole scope instead.
const take = (c: Chord): boolean => {
  // a chord may be claimed by more than one act, as return reads on the canvas and opens in the lane: the one that
  // can be taken where the reader stands takes it
  // a key acts in the world the keys belong to: the history's while the pointer rests on its prose or canvas
  let taken = false;
  runIn(keysWorld(), () => {
    const act = Object.values(ACTIONS).find((x) => x.keys.some((k) => same(k, c)) && x.can());
    if (!act) return;
    act.run();
    taken = true;
  });
  return taken;
};

let space: { shift: boolean; held: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

const letGo = () => void (space && clearTimeout(space.timer), (space = null));

function onKeyUp(e: KeyboardEvent): void {
  if (e.key !== " " || !space) return;
  e.preventDefault();
  const { shift, held } = space;
  letGo();
  if (!held) take({ key: " ", shift });
}

function onKeyDown(e: KeyboardEvent): void {
  // a meter with the focus takes the arrows, a step at a time, and the page keys five; escape gives the focus back
  const knob = (e.target as HTMLElement).closest?.<HTMLElement>("[data-knob]");
  if (knob) {
    const k = KNOBS.find((k) => k.key === knob.dataset.knob)!;
    const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 }[e.key];
    if (by) return void (e.preventDefault(), turnKnob(knob, settings[k.key] + by * k.step));
    if (e.key === "Home" || e.key === "End") return void (e.preventDefault(), turnKnob(knob, e.key === "Home" ? k.min : k.max));
    if (e.key === "Escape") return void (e.preventDefault(), knob.blur());
  }
  if ((e.target as HTMLElement).closest("input, textarea")) return;
  if (e.key === "Escape" && drag?.kind === "move") return void (e.preventDefault(), cancelMove());
  if (e.key === "Escape" && overview) return void (e.preventDefault(), raiseOverview(false));
  // a figure opened whole over a narrow reading is closed by escape, as anything opened over the reading is
  if (e.key === "Escape" && narrow() && chooser.sheet) return void (e.preventDefault(), (chooser.sheet = null), drawAll());
  if (e.key === " ") {
    e.preventDefault();
    if (space) return;
    const shift = e.shiftKey;
    const hold: { shift: boolean; held: boolean; timer: ReturnType<typeof setTimeout> } = { shift, held: false, timer: setTimeout(() => ((hold.held = true), take({ key: " ", shift, hold: true })), HOLD) };
    space = hold;
    return;
  }
  // a digit or a letter held with a modifier is the browser's, its tabs and its copying among them, and never acts here
  if (/^(Digit|Key)/.test(e.code) && (e.metaKey || e.ctrlKey || e.altKey)) return;
  // escape is left to the browser as well, since a reader may be leaning on it for something of the page's own
  const said: Chord = { key: e.key, shift: e.shiftKey };
  const chord = actionFor(said) ? said : { key: pressed(e), shift: e.shiftKey };
  if (!actionFor(chord)) return;
  if (e.key !== "Escape") e.preventDefault();
  take(chord);
}

// an image whose size the trace could not read, or a remote one whose shape changed since, takes its own size once it
// has loaded, and what stands beside the lane is laid again; one that fails to load leaves its alt text. Only the
// shape is compared, since a vector sized by its view box loads at a size the browser picks for it
let relaying = 0;

const relay = (w: WorldName) => {
  cancelAnimationFrame(relaying);
  relaying = requestAnimationFrame(() => runIn(w, () => (alignEnds(), drawAdjuncts(), drawWings())));
};

const imagesOn = (el: HTMLElement, w: WorldName) => {
  el.addEventListener(
    "load",
    (e) =>
      runIn(w, () => {
        const img = e.target as HTMLImageElement;
        if (img.tagName !== "IMG" || !state.body || !img.naturalWidth) return;
        const size = { width: img.naturalWidth, height: img.naturalHeight };
        const toks = state.body.briefs.flatMap((b) => b.body).filter((t) => t.type === "image" && t.src === img.getAttribute("src"));
        if (toks.every((t) => t.width && t.height && Math.abs(t.width / t.height / (size.width / size.height) - 1) < 0.01)) return;
        toks.forEach((t) => Object.assign(t, size));
        if (img.hasAttribute("width")) Object.assign(img, size);
        state.index = indexBody(state.body);
        relay(w);
      }),
    true,
  );
  el.addEventListener(
    "error",
    (e) => {
      const img = e.target as HTMLElement;
      if (img.tagName !== "IMG") return;
      img.closest("figure")?.classList.add("broken");
      relay(w);
    },
    true,
  );
};

// the browser's back and forward, or an address typed, arrive as a change the reader made
function onHashChange(): void {
  // the address is the body's, so the browser's back and forward turn a phone's one pane back to the body first
  if (narrowWorld === "history") narrowWorld = "body";
  record();
  state.scope = brief(readScope()) ? readScope() : "";
  arrive(readHash());
}

function onResize(): void {
  // before the body is read there is nothing laid to keep in step
  if (!bodyWorld.body) return;
  // the overview lays its cards at the page's shape, so it is laid again once the page is
  if (overview) requestAnimationFrame(() => (drawOverview(), drawChooser()));
  // what stands under a still pointer may have changed, so the keys go back to the prose until it moves
  pointerOn = null;
  // where the lane stands alone or stood so a moment ago, the one pane is drawn again whole, since which world shows
  // and how its areas are laid both turn on the width; and so is a row where a column gave way or came back
  if (narrow() || ui.areas.classList.contains("alone")) return drawAll();
  const before = laid().cols.map((c) => c.c).join();
  relayRow();
  if (laid().cols.map((c) => c.c).join() !== before) return drawAll();
  onBody(drawCanvas);
  inGit(() => gitShown() && drawCanvas());
  drawChooser();
  drawWingsAligned();
}

/** A meter's value set on its steps, rid of the noise a sum of steps leaves, within its range. */
const onSteps = (k: Knob, v: number): number => Number((Math.round(clamp(v, k.min, k.max) / k.step) * k.step).toFixed(4));

/**
 * Turns a meter to a value as a drag does, in place, so the meter keeps the focus a key gave it; the page is drawn
 * again under it and the value kept.
 */
function turnKnob(el: HTMLElement, v: number): void {
  const k = KNOBS.find((k) => k.key === el.dataset.knob)!;
  settings[k.key] = onSteps(k, v);
  drawLayout();
  drawAdjuncts();
  drawMeter(el);
  if (k.key === "speed") drawTimes();
  saveSettings();
  drawChooser();
  drawWingsAligned();
  document.querySelector<HTMLElement>(`[data-knob="${k.key}"]`)?.focus();
}

/** A meter turns a step under the wheel. */
function onKnobWheel(e: WheelEvent): void {
  const knob = (e.target as HTMLElement).closest<HTMLElement>("[data-knob]");
  if (!knob) return;
  e.preventDefault();
  const k = KNOBS.find((k) => k.key === knob.dataset.knob)!;
  settings[k.key] = onSteps(k, settings[k.key] - Math.sign(e.deltaY) * k.step);
  saveSettings();
  drawAll();
}

/** The wheel scrolls the lane wherever the pointer rests, except over a meter, which turns instead. */
function onWheel(e: WheelEvent): void {
  holding = null;
  const t = e.target as HTMLElement;
  if (t.closest(".scroll") || t.closest("[data-knob]") || t.closest(".canvas") || t.closest("#layouts") || t.closest(".settings")) return;
  // from anywhere else the wheel scrolls the body's prose, so the reader never has to reach for it, or the
  // history's where it is the only prose standing
  const into: WorldName | null = narrow() ? narrowShown() : laidAt("prose") ? "body" : laidAt("gitProse") && gitReady() ? "history" : null;
  if (into === null) return;
  e.preventDefault();
  runIn(into, () => {
    ui.scroll.scrollTop += e.deltaY;
    flick(e);
    pull(e);
  });
}

/**
 * A machine may hold both a pointer and a screen, so the first touch settles which the reader is using and the page is
 * drawn again in that grain: the badges lose their caps, the presses gain their room.
 */
function onFirstTouch(): void {
  if (touch) return;
  touch = true;
  document.body.classList.add("touch");
  drawAll();
}

/** Wires the gestures: which of them listens to what, on the page and on each world's own elements. */
function wire(): void {
  document.addEventListener("pointermove", onPointerMove);
  document.documentElement.addEventListener("pointerleave", onPointerLeave);
  document.addEventListener("click", (e) => runIn(worldOfEl(e.target as Element), () => onClick(e)));
  // a drag acts in the world it began in, to its end
  document.addEventListener("pointerdown", (e) => {
    // nothing beneath the overview of the layouts is taken hold of through it
    if ((e.target as Element).closest?.("#layouts")) return;
    const w = worldOfEl(e.target as Element);
    runIn(w, () => pointerDown(e));
    if (drag) drag.world = w;
  });
  document.addEventListener("pointermove", (e) => drag && runIn(drag.world ?? "body", () => dragged(e)));
  document.addEventListener("pointerup", release);
  document.addEventListener("pointercancel", () => (drag?.kind === "move" ? cancelMove() : release()));
  document.addEventListener("dblclick", onDoubleClick);
  // pointing at an icon in the dock, or at a program's grip, lights the space it stands in, so the reader sees which it is before taking it
  const lightLot = (e: PointerEvent) => {
    const t = e.type === "pointerout" ? null : (e.target as HTMLElement | null);
    const k = t?.closest?.<HTMLElement>(".dock [data-program]")?.dataset.program ?? t?.closest?.<HTMLElement>(".phead [data-grip]")?.dataset.grip ?? null;
    all<HTMLElement>(".lot", ui.heads).forEach((el) => el.classList.toggle("lit", el.dataset.lot === k));
  };
  [ui.strips, ui.heads].forEach((el) => (el.addEventListener("pointerover", lightLot), el.addEventListener("pointerout", lightLot)));
  document.addEventListener("wheel", onKnobWheel, { passive: false });
  document.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("blur", () => (letGo(), cancelMove()));
  document.addEventListener("keyup", onKeyUp);
  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("touchstart", onFirstTouch, { passive: true });
  // each world's elements answer in that world
  [bodyWorld, gitWorld].forEach(({ name: w, ui: d }) => {
    pullOn(d.scroll, w);
    flickOn(d.scroll, w);
    wheelOn(d.canvas, w);
    pinchOn(d.canvas, w);
    scrubOn(d.crumb, w);
    imagesOn(d.lane, w);
    d.scroll.addEventListener("scroll", () => requestAnimationFrame(() => runIn(w, onScroll)), { passive: true });
  });
  window.addEventListener("hashchange", onHashChange);
  window.addEventListener("resize", onResize);
}

// ## 3.15 Where the body comes from
//
// Published, the body is inside the page and is read before the page is drawn
// over. Live, it is asked of the process, and asked again whenever the change
// stream says a file moved.

const inlined: string | null = typeof document === "undefined" ? null : (document.getElementById("substrate")?.textContent ?? null);

/**
 * What the page was written as. An export opens from disk, where nothing beside it can be fetched, so it carries no
 * history and no edits, and says whether it opens fixed or laid by hand, which a reader's own choice still overrides.
 */
const PAGE: { history: boolean; arrange?: Settings["arrange"] } = {
  history: true,
  ...(typeof document === "undefined" ? {} : JSON.parse(document.getElementById("page")?.textContent ?? "{}")),
};
if (PAGE.arrange === "fixed" || PAGE.arrange === "hand") DEFAULTS.arrange = PAGE.arrange;

const load = async (): Promise<Body> => (inlined !== null ? JSON.parse(inlined) : (await fetch("/body")).json());

/** What the page says of the body at its head, its title and its warnings, whichever substrate the lane reads. */
function sayBody(body: Body): void {
  document.title = body.title || "The surface";
  const w = ui.header.querySelector<HTMLElement>(".warnings")!;
  w.textContent = body.warnings.length ? `${body.warnings.length} warning${body.warnings.length > 1 ? "s" : ""}` : "";
  w.dataset.tip = body.warnings.join("\n");
  body.warnings.forEach((x) => console.warn(x));
}

/**
 * The browser's tab carries the body's own icon, as the root does in the way down (lane 7.5). A tab is drawn outside
 * the page, where its roles do not reach, so the icon is given colours of its own for either theme of the browser around
 * it; a root with no icon leaves the tab's icon empty.
 */
function drawFavicon(body: Body): void {
  const icon = body.briefs.find((b) => b.address === "")?.icon;
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;
  if (!icon) return void (link.href = "data:,");
  const style = `<style>.s,.t{fill:none;stroke:#2b3238;stroke-width:1.5px;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}.t{stroke-width:1px;opacity:.6}.f{fill:#cfd8dd}.g{fill:#fff}@media (prefers-color-scheme:dark){.s,.t{stroke:#e8ecee}.f{fill:#4d5a61}.g{fill:#1d2124}}</style>`;
  const svg = icon.replace(/<style[\s\S]*?<\/style>/i, "").replace(/<svg\b([^>]*)>/i, (_m, at: string) => `<svg${at.replace(/\s(width|height|class)="[^"]*"/g, "")} width="32" height="32">${style}`);
  link.type = "image/svg+xml";
  link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function setBody(body: Body): void {
  // while the history is read the body's world is held aside, so a change goes there, settled when it is turned back
  // to, and the history is read again
  if (inPast()) return void onBody(() => setBody(body));
  const first = state.body === null;
  state.body = body;
  state.index = indexBody(body);
  sayBody(body);
  drawFavicon(body);
  // when each brief was last edited comes after, once it is read, and is read again with every change of the body;
  // it is git's, so a page written without git's history has none
  if (historyHere()) void loadEdits();
  if (first) {
    // read before the address is written back, since writing it keeps the lane as it stands, which is not yet laid
    const kept = recalledLane();
    history.replaceState(null, "", location.hash || "#/");
    state.scope = brief(readScope()) ? readScope() : "";
    recallView();
    return kept ? resume(readHash(), kept) : arrive(readHash());
  }
  // a file changed, and the history may have with it: it is read again, at once where it stands
  past.stale = true;
  if (gitWanted()) void loadPast();
  // the lane is drawn again from the new body, keeping the folds that still resolve and the scroll
  const top = ui.scroll.scrollTop;
  settleWorld();
  drawAll();
  ui.scroll.scrollTop = top;
}

async function start(): Promise<void> {
  loadSettings();
  document.body.innerHTML = `
    <header id="header"><span class="warnings chrome dim"></span><span class="notice chrome"></span></header>
    <main id="areas">
      <nav id="crumb" class="crumb chrome" hidden></nav>
      <div id="pull" class="pull" hidden><i></i></div>
      <nav id="gcrumb" class="crumb chrome" hidden></nav>
      <div id="gpull" class="pull" hidden><i></i></div>
      <section id="canvas" class="canvas" hidden></section>
      <section id="scroll" class="scroll"><div id="content" class="content"><div class="gutter" data-area="gutterL"></div><div id="lane" class="lane"></div><div class="gutter" data-area="gutterR"></div></div></section>
      <section id="gcanvas" class="canvas" hidden></section>
      <section id="gscroll" class="scroll off"><div id="gcontent" class="content"><div class="gutter" data-area="gutterL"></div><div id="glane" class="lane"></div><div class="gutter" data-area="gutterR"></div></div></section>
      <section id="dish" hidden></section>
      <div id="seams"></div>
      <div id="heads"></div>
      <div id="sheet" hidden></div>
      <div id="card" hidden></div>
      <div id="layouts" hidden></div>
      <div id="strips"></div>
    </main>
    <div id="tip" class="chrome" hidden></div>`;
  const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!;
  // the page's own elements stand in both worlds' sets; each world has its own prose, way down, gauge, canvas and gutters
  const page = { header: $("#header"), tip: $("#tip"), areas: $("#areas"), dish: $("#dish"), notice: $("#header .notice"), sheet: $("#sheet"), card: $("#card"), strips: $("#strips"), seams: $("#seams"), heads: $("#heads") };
  const of = (scroll: HTMLElement, at: string): UI => ({
    ...page,
    scroll,
    content: $(`#${at}content`),
    lane: $(`#${at}lane`),
    crumb: $(`#${at}crumb`),
    pull: $(`#${at}pull`),
    canvas: $(`#${at}canvas`),
    parts: { gutterL: scroll.querySelector<HTMLElement>('[data-area="gutterL"]')!, gutterR: scroll.querySelector<HTMLElement>('[data-area="gutterR"]')! },
  });
  bodyWorld.ui = of($("#scroll"), "");
  gitWorld.ui = of($("#gscroll"), "g");
  ui = bodyWorld.ui;
  document.body.classList.toggle("touch", touch);
  wire();
  setBody(await load());
  // the history is read at once where something of it stands
  if (gitWanted()) void loadPast();
  // the web fonts land after the first draw and reflow the prose, so what stands beside it is laid again
  document.fonts?.ready.then(() => {
    const relaid = () => (alignEnds(), drawAdjuncts(), drawEdges());
    onBody(relaid);
    inGit(() => gitShown() && relaid());
    drawWings();
  });
  if (inlined === null) {
    // the first word from a process names the page it serves; a process started again with a different page reloads this
    // one, and the lane is laid again as it was left, so a page left open never runs code older than its body
    let version: string | null = null;
    new EventSource("/changes").onmessage = async (e) => {
      // git's head moved: the history is read again, at once if it is being read and otherwise when it is next turned to
      if (e.data === "history") return void ((past.stale = true), gitWanted() && loadPast());
      if (!String(e.data).startsWith("version ")) return setBody(await load());
      if (version !== null && version !== e.data) location.reload();
      version = e.data;
    };
  }
}

if (typeof document !== "undefined") start();

// ## 3.16 The page's style
//
// Flat, as the design language asks: no boxes, hierarchy from type and rhythm,
// ink only for a live fact. A serif for the prose and a sans for the chrome; the
// heading registers grow over the body by the ratio a reader sets. The brief in
// focus stands whole and the rest a step dimmer; the prose fades at the top and
// the bottom edges. The page is white, or a warm near-black when the theme is
// dark, one palette with both sides. This part stays with the server, which
// writes it into the page's head.

/**
 * The palette: every colour's role once, with its light value and its dark value side by side. A role whose value takes
 * the branch hue reads it from --h, so it is set on every element and follows the branch the element stands under. A
 * sketch imports this and falls back to the light side where no page supplies the roles.
 */
export const PALETTE: Record<string, [light: string, dark: string]> = {
  ground: ["#ffffff", "oklch(18.5% 0.005 60)"],
  ink: ["#141414", "oklch(92% 0.005 60)"],
  muted: ["#6b6b6b", "oklch(74% 0.005 60)"],
  faint: ["#a8a8a8", "oklch(55% 0.005 60)"],
  wash: ["rgb(0 0 0 / .035)", "rgb(255 255 255 / .05)"],
  veil: ["rgb(0 0 0 / .05)", "rgb(255 255 255 / .07)"],
  track: ["rgb(0 0 0 / .08)", "rgb(255 255 255 / .13)"],
  meter: ["oklch(62% 0.19 28)", "oklch(70% 0.14 28)"],
  rim: ["rgb(0 0 0 / .08)", "rgb(255 255 255 / .1)"],
  rest: ["oklch(88% calc(0.045 * var(--hk, 1)) var(--h))", "oklch(35% calc(0.04 * var(--hk, 1)) var(--h))"],
  door: ["oklch(74% calc(0.085 * var(--hk, 1)) var(--h))", "oklch(54% calc(0.07 * var(--hk, 1)) var(--h))"],
  on: ["oklch(42% calc(0.072 * var(--hk, 1)) var(--h))", "oklch(84% calc(0.055 * var(--hk, 1)) var(--h))"],
  lit: ["oklch(60% calc(0.12 * var(--hk, 1)) var(--h))", "oklch(74% calc(0.1 * var(--hk, 1)) var(--h))"],
  glow: ["oklch(80% calc(0.08 * var(--hk, 1)) var(--h))", "oklch(47% calc(0.06 * var(--hk, 1)) var(--h))"],
  grey: ["oklch(90% 0 0)", "oklch(32% 0 0)"],
  hub: ["oklch(92% 0.01 60)", "oklch(27% 0.01 60)"],
  glass: ["oklch(97.5% 0.002 60 / .82)", "oklch(26% 0.006 60 / .8)"],
  sheer: ["oklch(97.5% 0.002 60 / .6)", "oklch(26% 0.006 60 / .58)"],
  bezel: ["rgb(255 255 255 / .9)", "rgb(255 255 255 / .12)"],
};

/** The palette as declarations: the roles without a hue, or the roles that take one. */
const paletteCss = (hued: boolean): string =>
  Object.entries(PALETTE)
    .filter(([, [light]]) => light.includes("var(--h)") === hued)
    .map(([role, [light, dark]]) => `--${role}: light-dark(${light}, ${dark});`)
    .join("\n  ");

/**
 * A hued role as a run across a slice rather than at its middle: the role's own light and dark values at the slice's
 * edges, --h0 and --h1, and at its middle, so no half sweeps past half the wheel. Where no slice is set it is the
 * role's one hue.
 */
const roleRun = (role: string): string => toneRun(...PALETTE[role]);
/** A run across a slice in any tone given as its light and dark values, each written with var(--h) where the hue goes. */
const toneRun = (light: string, dark: string): string => {
  const h0 = "var(--h0, var(--h))";
  const h1 = "var(--h1, var(--h))";
  const at = (h: string): string => `light-dark(${light.replaceAll("var(--h)", h)}, ${dark.replaceAll("var(--h)", h)})`;
  return `linear-gradient(90deg in oklch increasing hue, ${at(h0)}, ${at(`calc((${h0} + ${h1}) / 2)`)}, ${at(h1)})`;
};

const CSS = `
/*
 * Two themes, one palette: every colour is a light and a dark value side by side, and the theme picks the side.
 * Neither side is the other inverted. The light side is laid on a white ground; the dark side matches each role's
 * contrast against its own ground, and bends where perception does:
 *   the ground is a warm near-black and the ink a soft white, since pure black under pure white glares and a dead
 *   neutral grey reads cold; light text on dark reads heavier, so the type thins a step (--thin);
 *   fills near the ground step further from it in dark, since small differences in the dark are harder to see;
 *   chroma follows what a hue can hold at a lightness, which peaks in the middle and falls towards both ends, so
 *   every role's chroma sits under the weakest hue at its lightness and no branch shouts over another;
 *   accents drop chroma on dark, where a saturated colour looks brighter than it is and vibrates.
 */
:root {
  color-scheme: light dark;
  ${paletteCss(false)}
  --serif: "Source Serif 4", "Iowan Old Style", "Charter", Georgia, serif;
  --sans: "Source Sans 3", -apple-system, "Segoe UI", Helvetica, Arial, sans-serif;
  --mono: "Source Code Pro", ui-monospace, "SF Mono", Menlo, monospace;
  --body: 17px; --t: 33px; --h1: 26.5px; --h2: 21px; --h3: 19px; --h4: 17px;
  --prose-face: var(--serif); --head-face: var(--serif); --head-tight: 1; --small: 13px;
  --leading: 24.65px;
  --gap: 24px; --rim-top: 3%; --rim-foot: 6%; --measure: 600px; --dim: .4; --edge: 8%;
  --thin: 0;
  --lamp: 6px;
  --h: 60;
  --hk: 1;
}
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; --thin: 30; --lamp: 3px; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --thin: 30; --lamp: 3px; } }
*, ::before, ::after {
  ${paletteCss(true)}
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
/* the ground may take the part of the reading open's slice the screen stands over, top to foot, as strongly as its
   meter says: its chroma and its step from plain grow with --ghk, and the part eases as the reader moves, since a
   number registered is one a transition carries. It eases slowly, over a second and a half, so a change of
   place is felt as a drift of the light rather than a cut.
   The page inherits only the reading's own hue, which changes as the reader crosses readings; the run that moves
   with the scroll is the wash's alone, a layer beneath everything that nothing inherits from, since a hue every
   element inherits, eased on every scroll, made every element restyle every frame and the scroll drop frames.
   What paints the ground solid takes the reading's hue; at nought nothing of it is set */
@property --gh { syntax: "<number>"; inherits: true; initial-value: 60; }
@property --w0 { syntax: "<number>"; inherits: false; initial-value: 0; }
/* what moves with every frame of a scroll is read only where it is set, so it is not inherited, and setting it restyles
   that one element rather than the whole reading beneath it */
@property --lift { syntax: "<number>"; inherits: false; initial-value: 1; }
@property --drop { syntax: "<number>"; inherits: false; initial-value: 1; }
@property --fade-top { syntax: "<length>"; inherits: false; initial-value: 0px; }
@property --fade-foot { syntax: "<length>"; inherits: false; initial-value: 0px; }
@property --w1 { syntax: "<number>"; inherits: false; initial-value: 360; }
@property --ghk { syntax: "<number>"; inherits: true; initial-value: 0; }
@property --ghc { syntax: "<number>"; inherits: true; initial-value: 1; }
body.tinted { --ground: light-dark(oklch(calc(100% - 3% * var(--ghk)) calc(0.04 * var(--ghk) * var(--ghc)) var(--gh)), oklch(calc(18.5% + 3% * var(--ghk)) calc(0.005 + 0.03 * var(--ghk) * var(--ghc)) var(--gh))); transition: --gh 1.6s ease, --ghk 1.2s ease, --ghc 1.6s ease; }
#wash { display: none; position: fixed; inset: 0; z-index: -1; pointer-events: none; transition: --w0 1.6s ease, --w1 1.6s ease; }
body.tinted #wash { display: block; background-image: linear-gradient(180deg in oklch increasing hue, light-dark(oklch(calc(100% - 3% * var(--ghk)) calc(0.04 * var(--ghk) * var(--ghc)) var(--w0)), oklch(calc(18.5% + 3% * var(--ghk)) calc(0.005 + 0.03 * var(--ghk) * var(--ghc)) var(--w0))), light-dark(oklch(calc(100% - 3% * var(--ghk)) calc(0.04 * var(--ghk) * var(--ghc)) calc((var(--w0) + var(--w1)) / 2)), oklch(calc(18.5% + 3% * var(--ghk)) calc(0.005 + 0.03 * var(--ghk) * var(--ghc)) calc((var(--w0) + var(--w1)) / 2))), light-dark(oklch(calc(100% - 3% * var(--ghk)) calc(0.04 * var(--ghk) * var(--ghc)) var(--w1)), oklch(calc(18.5% + 3% * var(--ghk)) calc(0.005 + 0.03 * var(--ghk) * var(--ghc)) var(--w1)))); }
/* on a ground that takes the hue the greys take it too, as far as the ground does: a neutral grey on a coloured ground
   reads as something laid over it, and the ink, the muted and the faint keep their lightness and lean to the hue */
body.tinted { --ink: light-dark(oklch(19.1% calc(0.012 * var(--ghk) * var(--ghc)) var(--gh)), oklch(92% calc(0.005 + 0.012 * var(--ghk) * var(--ghc)) var(--gh))); --muted: light-dark(oklch(51.9% calc(0.03 * var(--ghk) * var(--ghc)) var(--gh)), oklch(74% calc(0.005 + 0.025 * var(--ghk) * var(--ghc)) var(--gh))); --faint: light-dark(oklch(72.5% calc(0.035 * var(--ghk) * var(--ghc)) var(--gh)), oklch(55% calc(0.005 + 0.03 * var(--ghk) * var(--ghc)) var(--gh))); }
/* on a ground that takes the hue a card is a thing of its own colour standing on it, never a pane the ground shows
   through: its colour is the ground's and its own on top of it, so it never stands paler than a coloured ground, and
   it takes the middle two fifths of its slice as a run, the whole slice spread across a card reading too wide,
   lightly, as tinted frosted glass would, by the ground's
   meter even where the ground itself is plain, so at the root each part's card is its own hue */
body.tinted .brief .card { --n0: calc(calc((var(--h0, var(--h)) + var(--h1, var(--h))) / 2) - (var(--h1, var(--h)) - var(--h0, var(--h))) * .2); --n1: calc(calc((var(--h0, var(--h)) + var(--h1, var(--h))) / 2) + (var(--h1, var(--h)) - var(--h0, var(--h))) * .2); background: linear-gradient(90deg in oklch increasing hue, light-dark(oklch(calc(100% - 3.5% * var(--ck)) calc(0.04 * var(--ghk) * var(--ghc) + 0.028 * var(--ck) * var(--hk, 1) * var(--cs, 1)) var(--n0)), oklch(calc(18.5% + 5.5% * var(--ck)) calc(0.005 + 0.03 * var(--ghk) * var(--ghc) + 0.026 * var(--ck) * var(--hk, 1) * var(--cs, 1)) var(--n0))), light-dark(oklch(calc(100% - 3.5% * var(--ck)) calc(0.04 * var(--ghk) * var(--ghc) + 0.028 * var(--ck) * var(--hk, 1) * var(--cs, 1)) calc((var(--n0) + var(--n1)) / 2)), oklch(calc(18.5% + 5.5% * var(--ck)) calc(0.005 + 0.03 * var(--ghk) * var(--ghc) + 0.026 * var(--ck) * var(--hk, 1) * var(--cs, 1)) calc((var(--n0) + var(--n1)) / 2))), light-dark(oklch(calc(100% - 3.5% * var(--ck)) calc(0.04 * var(--ghk) * var(--ghc) + 0.028 * var(--ck) * var(--hk, 1) * var(--cs, 1)) var(--n1)), oklch(calc(18.5% + 5.5% * var(--ck)) calc(0.005 + 0.03 * var(--ghk) * var(--ghc) + 0.026 * var(--ck) * var(--hk, 1) * var(--cs, 1)) var(--n1)))); box-shadow: inset 0 1px 0 light-dark(rgb(255 255 255 / .85), rgb(255 255 255 / .06)); }
/* a card the reading is not on, nor the pointer, keeps its lightness and holds back a little of its colour, so the lit
   one stands out without the others reading bland, and its edge is a livelier tone of its own hue than a pale shade */
body.tinted .brief .card:not(.here):not(.lit) { --cs: .75; }
/* its edge is its own slice's run in the pale tone, a step deeper than its fill, rather than a grey line, which on a
   coloured ground reads as laid over it; the card the reading stands on or the pointer is on takes the lit run as ever */
body.tinted .brief .card:not(.here):not(.lit) { outline-color: transparent; }
body.tinted .brief .card:not(.here):not(.lit)::before { --h0: var(--n0); --h1: var(--n1); opacity: 1; background: ${toneRun("oklch(82% calc(0.085 * var(--hk, 1)) var(--h))", PALETTE.rest[1])}; }
/* on a light ground the lit card's rim is a clearer colour than the lit ink, more saturated and less dark */
body.tinted .brief .card:is(.here, .lit)::before { background: ${toneRun("oklch(68% calc(0.15 * var(--hk, 1)) var(--h))", PALETTE.lit[1])}; }
/* a heading's title stands as far from ink towards its branch's hue as its meter says, the opening's and a card's with it */
:is(.brief .head .title, .opening h1, .brief .card-head) { color: color-mix(in oklch, var(--on) calc(var(--headk, 0) * 100%), var(--ink)); }
/* a browser paints its own grey over what a finger taps, and it lingers over whatever the press then draws */
html { -webkit-tap-highlight-color: transparent; }
body { display: flex; flex-direction: column; background: var(--ground); color: var(--ink); font-family: var(--prose-face); font-size: var(--body); font-weight: calc(400 - var(--thin)); line-height: 1.6; overflow: hidden; -webkit-font-smoothing: antialiased; }
a { color: inherit; text-decoration: underline; text-decoration-color: var(--door); text-decoration-thickness: 1px; text-underline-offset: .18em; }
a:hover, a.lit { text-decoration-color: var(--lit); }
/* a link pointed at is lit as its target is, wherever the target is drawn, and the brief it sits in keeps its ink */
:is(#lane, #glane) a.lit { color: var(--on); }
/* a light in prose eases quickly, so a pointer passing over words leaves no trail of fading ink behind it */
:is(#lane, #glane) a, .head .title, .head .num { transition: color .1s, text-decoration-color .1s; }
a.web { text-decoration-style: dotted; }
a.owed { text-decoration-style: dashed; color: var(--muted); cursor: help; }
a.outside { text-decoration-style: dotted; color: var(--muted); cursor: help; }
.chrome { font-family: var(--sans); font-size: var(--small); color: var(--muted); letter-spacing: .01em; line-height: 1.4; }
.dim { color: var(--faint); }
button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }

/* the warnings stand at the foot's left end, clear of the way down, which holds the whole of the top line: the run of
   names at its left and the depth strip and the trail at its right, and a count centred over it read as part of them */
#header { position: absolute; bottom: 10px; left: 12px; z-index: 4; display: flex; gap: 16px; pointer-events: none; }
#header > * { pointer-events: auto; }
#header .warnings { cursor: help; }
:is(#crumb, #gcrumb) { position: absolute; top: 12px; z-index: 5; display: flex; align-items: center; gap: 7px; white-space: nowrap; overflow: hidden; color: var(--faint); }
:is(#crumb, #gcrumb) .step { cursor: pointer; overflow: hidden; text-overflow: ellipsis; transition: color .15s; }
:is(#crumb, #gcrumb) .step:hover, :is(#crumb, #gcrumb) .step.lit { color: var(--on); }
/* each step is told by one means for each thing it says: the weight its kind, a reading bold and a section at normal
   weight after its number; the ink where it stands, above the reading open muted, within it faint, and the head at
   full ink, underlined in its hue where it opens onto a reading of its own; and the mark before it what going to it
   crosses, a slash in the hue of the reading entered at a file's boundary */
:is(#crumb, #gcrumb) .step { font-weight: calc(400 - var(--thin)); }
:is(#crumb, #gcrumb) .step.scope { flex: none; font-weight: calc(600 - var(--thin)); }
:is(#crumb, #gcrumb) .step.above { color: var(--muted); }
/* a step clips its overflow for its ellipsis, which would cut an icon set on the baseline, so one carrying an icon centres it */
:is(#crumb, #gcrumb) .step:has(.ficon) { display: inline-flex; align-items: center; }
:is(#crumb, #gcrumb) .step .ficon { vertical-align: 0; }
:is(#crumb, #gcrumb) .step .ficon svg { width: 100%; height: 100%; opacity: 1; }
:is(#crumb, #gcrumb) .step:has(.bicon) { display: inline-flex; align-items: baseline; }
:is(#crumb, #gcrumb) .step .bicon svg { width: 100%; height: 100%; opacity: 1; }
:is(#crumb, #gcrumb) .step.in { color: var(--faint); }
:is(#crumb, #gcrumb) .step.root { flex: none; color: var(--muted); }
:is(#crumb, #gcrumb) .step .num { margin-right: .35em; font-size: .86em; font-variant-numeric: tabular-nums; color: var(--faint); transition: color .1s; }
:is(#crumb, #gcrumb) .step:is(:hover, .lit) .num { color: inherit; }
:is(#crumb, #gcrumb) .step:is(.above, .in):is(:hover, .lit) { color: var(--on); }
:is(#crumb, #gcrumb) .step.now.at { min-width: 0; }
:is(#crumb, #gcrumb) .step.at .num { margin-right: 0; font-size: 1em; color: inherit; }
:is(#crumb, #gcrumb) .step.root.scope { color: var(--on); }
/* narrow, the reading open gives way with the head rather than being cut, since a number after it says nothing alone */
#areas.alone :is(#crumb, #gcrumb) .step.root.scope { flex: 0 1 auto; min-width: 4em; }
:is(#crumb, #gcrumb) .step.bare .num { margin-right: 0; }
:is(#crumb, #gcrumb) .step.ring { display: grid; place-items: center; width: 14px; height: 14px; }
:is(#crumb, #gcrumb) .step.ring i, .tree .ring i { width: 11px; height: 11px; border-radius: 50%; background: conic-gradient(in oklch longer hue, light-dark(oklch(74% .085 0), oklch(54% .07 0)), light-dark(oklch(74% .085 0), oklch(54% .07 0))); -webkit-mask: radial-gradient(circle, transparent 3px, #000 3.5px); mask: radial-gradient(circle, transparent 3px, #000 3.5px); transition: transform .15s; }
:is(#crumb, #gcrumb) .step.ring:is(:hover, .lit) i { transform: scale(1.18); }
/* weightless, so the tree's own rule, which lets the status give way before the name, wins over it in a row */
:where(#crumb, #gcrumb, .tree) .stamp { flex: none; margin-left: -1px; font-size: .86em; color: var(--faint); }
:is(#crumb, #gcrumb, .tree) .through { flex: none; position: relative; width: 22px; height: 3px; border-radius: 2px; background: var(--track); overflow: hidden; }
:is(#crumb, #gcrumb, .tree) .through i { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: var(--door); transition: width .16s; }
:is(#crumb, #gcrumb) svg.door { width: 9px; height: 9px; color: var(--door); stroke-width: 1.4; opacity: 1; }
/* the last step is where the reader stands, so it is the one that is not faint */
:is(#crumb, #gcrumb) .step.now { flex: 0 1 auto; min-width: 3em; color: var(--ink); cursor: default; }
:is(#crumb, #gcrumb) .step.now.opens { text-decoration: underline; text-decoration-color: var(--door); text-decoration-thickness: 1px; text-underline-offset: .22em; }
:is(#crumb, #gcrumb) .step.now.opens:hover, :is(#crumb, #gcrumb) .step.now.opens.lit { text-decoration-color: var(--lit); cursor: pointer; }
:is(#crumb, #gcrumb) .step.now.lit { color: var(--on); }
:is(#crumb, #gcrumb) .step.root.lit { color: var(--on); }
:is(#crumb, #gcrumb) .place, :is(#crumb, #gcrumb) .trail { display: flex; align-items: center; gap: 7px; min-width: 0; }
/* how the reader came here stands spaced away from how here is placed, on the same line */
:is(#crumb, #gcrumb) .trail { flex: none; padding-left: 28px; gap: 3px; }
:is(#crumb, #gcrumb) .place { flex: 1 1 auto; overflow: hidden; }
:is(#crumb, #gcrumb) .modes { display: inline-flex; margin-left: 6px; opacity: 0; transition: opacity .2s; }
:is(#crumb, #gcrumb):hover .modes { opacity: 1; }
:is(#crumb, #gcrumb) .modes .pick { width: 22px; height: 20px; display: grid; place-items: center; border-radius: 5px; color: var(--muted); opacity: .6; }
:is(#crumb, #gcrumb) .modes .pick.on { opacity: 1; color: var(--ink); }
:is(#crumb, #gcrumb) .modes .pick:hover { background: var(--wash); opacity: 1; }
:is(#crumb, #gcrumb) .modes .icon { width: 13px; height: 13px; }
:is(#crumb, #gcrumb) .cell { width: 14px; height: 14px; display: grid; place-items: center; border-radius: 3px; color: var(--door); cursor: pointer; transition: color .15s, background .15s; }
:is(#crumb, #gcrumb) .cell svg { width: 10px; height: 10px; opacity: 1; }
:is(#crumb, #gcrumb) .cell.link svg { width: 11px; height: 11px; stroke-width: 1.5; }
:is(#crumb, #gcrumb) .cell:hover, :is(#crumb, #gcrumb) .cell.lit { color: var(--on); background: var(--wash); }
:is(#crumb, #gcrumb) .step.more { color: var(--faint); cursor: default; margin-right: 2px; }
:is(#crumb, #gcrumb) svg { flex: none; width: 7px; height: 7px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; opacity: .8; }
#header .notice { color: var(--lit); }
/* the pull's gauge: a hairline over the prose that fills from its middle out as the reader pulls past the top */
:is(#pull, #gpull) { position: absolute; z-index: 5; height: 2px; pointer-events: none; }
:is(#pull, #gpull) i { position: absolute; top: 0; height: 2px; left: 50%; width: calc(var(--pull, 0) * 100%); transform: translateX(-50%); border-radius: 1px; background: var(--muted); }
:is(#pull, #gpull).easing i { transition: width .25s ease-out; }
/* the one tooltip: on the page's own ground, lifted by a soft shadow and the rim an image keeps, never under the pointer */
#tip { position: fixed; z-index: 9; max-width: 320px; padding: 7px 10px 8px; border-radius: 8px; background: var(--ground); color: var(--muted); font-size: 12px; line-height: 1.35; box-shadow: 0 1px 2px rgb(0 0 0 / .06), 0 6px 20px rgb(0 0 0 / .12), 0 0 0 1px var(--rim); pointer-events: none; white-space: pre-line; }
#tip .what { display: block; color: var(--faint); margin-bottom: 1px; }
#tip .path { margin-bottom: 2px; }
#tip .name { display: block; color: var(--ink); font-weight: calc(500 - var(--thin)); }
#tip .name.plain { font-weight: calc(400 - var(--thin)); color: var(--ink); }
#tip .gloss { display: block; color: var(--muted); margin-top: 2px; }

/* each program stands where it is laid, those alone in a column at the page's height; where the lane stands alone
   there are no gaps to pull and no heads */
#areas { position: relative; flex: 1 1 auto; min-height: 0; }
#areas > [hidden] { display: none; }
#areas > :is(#scroll, #gscroll), #areas > :is(#canvas, #gcanvas), #areas > #dish { position: absolute; top: 0; bottom: 0; }
#areas > .host { right: auto; }
/* wide, a program starts just under its head, as the prose does, rather than centred in its box */
#areas:not(.alone) > :is(.host, #dish) { align-items: flex-start; }
#areas.alone > #seams, #areas.alone > #heads { display: none; }
/* wide, the way down clears the heads that stand along the top edge */
#areas:not(.alone) :is(#crumb, #gcrumb) { top: var(--way-top); height: ${WAY.height}px; }
/* wide, a level is cut only where it is long, so a short name keeps its whole width and every level stays */
#areas:not(.alone) :is(#crumb, #gcrumb) .step:not(.more) { flex: 0 0 auto; max-width: 16em; min-width: 0; }
#areas:not(.alone) :is(#crumb, #gcrumb) .step.now { max-width: 24em; }
/* a gap is taken hold of where it stands, and nothing is drawn for it but the pointer saying so */
#seams { position: absolute; inset: 0; z-index: 4; pointer-events: none; }
.seam { position: absolute; top: 0; bottom: 0; pointer-events: auto; cursor: col-resize; }
.seam.v { bottom: auto; cursor: row-resize; }
body.pulling, body.pulling * { cursor: col-resize !important; user-select: none; }
body.pulling-v, body.pulling-v * { cursor: row-resize !important; user-select: none; }
body.moving, body.moving * { cursor: grabbing !important; user-select: none; }
/* a head: the grip and the program's own settings along its top edge, quiet until the pointer comes near; leaving, it
   lingers a moment and fades, so a pointer on its way to it still finds it */
#heads { position: absolute; inset: 0; z-index: 6; pointer-events: none; }
/* each program's space, from its head to the foot of its box: lit a little while a program is moved, so the places
   are seen, and where its icon in the dock is pointed at, so the reader sees which program it is */
.lot { position: absolute; border-radius: 10px; background: transparent; transition: background-color .15s ease; pointer-events: none; }
body.moving .lot, .lot.lit { background: var(--wash); }
/* a canvas's rim is drawn here, above everything it holds, so nothing on its way out of the canvas crosses over it */
.lot.rim { box-shadow: inset 0 0 0 1px var(--rim); }
/* wide, the rim is drawn with the heads, and the canvas's top fades behind its head's icons as its foot does behind its acts */
#areas:not(.alone) :is(#canvas, #gcanvas)::after { inset: 1px 1px auto 1px; height: 48px; border-radius: 10px 10px 0 0; box-shadow: none; background: linear-gradient(to top, transparent, var(--ground) 62%); }
/* the rim is a faint line, and what passes under a faint line shows through it, so what a canvas holds stops inside it */
#areas:not(.alone) :is(#canvas, #gcanvas) { clip-path: inset(1px round 9px); }
.phead { position: absolute; height: ${HEAD_ROW}px; display: flex; align-items: center; gap: 0; pointer-events: none; font-family: var(--sans); font-size: 12px; }
.phead > .grip, .phead > .own, .phead > .depth { opacity: 0; transition: opacity .3s ease .45s; }
.phead.near > .grip, .phead.near > .own, .phead.near > .depth { pointer-events: auto; }
.phead.near > .grip, .phead.near > .own, .phead.near > .depth { opacity: 1; transition: opacity .12s ease 0s; }
.phead > .depth { margin-left: auto; align-items: center; }
.phead .depth .badge { padding: 0; gap: 0; border-radius: 5px; }
/* a program of git's keeps its grip standing, so git's mark always stands at its top edge */
.phead.git > .grip { opacity: .75; pointer-events: auto; }
/* the ink at a head's ends, not the boxes it stands in, stands on the program's edge, as the way down's text and the prose do */
.phead > .grip { margin-left: -7px; }
.phead > .depth { margin-right: -6px; }
.phead .grip { flex: none; width: 24px; height: 20px; display: grid; place-items: center; border-radius: 5px; color: var(--muted); cursor: grab; }
.phead .grip:hover { color: var(--ink); }
/* the room between a head's icons is the head's own, so a pointer crossing them keeps one cursor rather than flickering
   to whatever lies beneath */
.phead .own { display: flex; align-items: center; gap: 4px; min-width: 0; padding-left: 6px; cursor: pointer; }
.phead .pick { position: relative; width: 26px; height: 20px; display: grid; place-items: center; border-radius: 5px; color: var(--ink); opacity: .4; transition: opacity .15s; cursor: pointer; }
.phead .pick .icon { width: 14px; height: 14px; }
.phead .pick.deed { opacity: .7; color: var(--muted); }
.phead .pick.deed.off { opacity: .25; cursor: default; }
.phead .pick.on { opacity: .8; color: var(--muted); }
.phead .pick:hover { opacity: .7; background: var(--wash); }
.phead .pick.side-l::after, .phead .pick.side-r::after { content: ""; position: absolute; top: 50%; transform: translateY(-50%); width: 3px; height: 3px; border-radius: 50%; background: currentColor; }
.phead .pick.side-l::after { left: 2px; }
.phead .pick.side-r::after { right: 2px; }
.phead .badge { display: flex; align-items: center; gap: 5px; padding: 2px 7px; border-radius: 6px; color: var(--muted); cursor: pointer; white-space: nowrap; }
.phead .badge:hover { background: var(--wash); color: var(--ink); }
.phead .badge .sign { display: grid; place-items: center; }
.phead .badge .sign .icon { width: 13px; height: 13px; }
.phead .badge .label { color: inherit; }
/* git's mark stands beside the icon of each of git's programs, in the dock and as its grip */
.gicon { position: relative; display: grid; place-items: center; }
.gicon .gmark { position: absolute; right: -6px; bottom: -5px; width: 9px; height: 9px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }
/* git's status: how far the history is read, how much it holds, and what is selected in it */
.gstatus { width: 216px; display: flex; flex-direction: column; gap: 10px; }
.gstatus .read { color: var(--faint); }
.gstatus .read.busy { animation: busy 1s ease-in-out infinite alternate; }
.gstatus .count { color: var(--muted); }
.gstatus .sel { display: flex; flex-direction: column; gap: 1px; cursor: pointer; }
.gstatus .sel .of, .gstatus .sel .said { font-size: 11px; }
.gstatus .sel .name { color: var(--on); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
.gstatus .sel:hover .name, .gstatus .sel.lit .name { color: var(--lit); }
.lane > .waiting { margin: 0; color: var(--faint); }
#dish { display: flex; justify-content: center; align-items: center; min-width: 0; overflow: hidden; }
:is(#canvas, #gcanvas) { position: relative; overflow: hidden; min-width: 0; touch-action: none; user-select: none; cursor: grab; border-radius: 10px; }
/* taking the page whole it keeps no rim and no corners, and fades at its ends as the prose does; its sides are cut by
   the viewport, since a map is read by moving it rather than by seeing all of it at once */
:is(#canvas, #gcanvas).bleed { border-radius: 0; -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 var(--edge), #000 calc(100% - var(--edge)), transparent 100%); mask-image: linear-gradient(to bottom, transparent 0, #000 var(--edge), #000 calc(100% - var(--edge)), transparent 100%); }
:is(#canvas, #gcanvas).bleed::after { display: none; }
/* the rim lies over everything on the canvas, as a layer that takes no pointer, so no node paints over it */
:is(#canvas, #gcanvas)::after { content: ""; position: absolute; inset: 0; border-radius: 10px; box-shadow: inset 0 0 0 1px var(--rim); pointer-events: none; z-index: 3; }
/* the acts stand naked over the map, so the page's own ground rises behind them rather than a surface under them */
:is(#canvas, #gcanvas)::before { content: ""; position: absolute; left: 1px; right: 1px; bottom: 1px; height: 64px; border-radius: 0 0 10px 10px; background: linear-gradient(to bottom, transparent, var(--ground) 62%); pointer-events: none; z-index: 3; }
/* a rim is written at the weight it is drawn at and divided by the view, so every line on the map keeps one weight however far it is zoomed */
.stage { position: absolute; left: 0; top: 0; width: max-content; transform-origin: 0 0; will-change: transform; --hair: calc(1px / var(--k, 1)); --hair-on: calc(1.5px / var(--k, 1)); }
.stage.easing { transition: transform .35s cubic-bezier(.2,.7,.2,1); }
.edges { position: absolute; left: 0; top: 0; z-index: 1; overflow: visible; pointer-events: none; }
/* the lines lie behind the rows: the nesting of a file, and the opening from a row to the reading it named */
.edges path { fill: none; stroke: var(--track); stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
.edges path.open { stroke: var(--door); stroke-width: 1.5; }
/* the way from the root down to where the reader stands, in the branch's own ink over the grey of the rest */
.edges path.on { stroke: var(--on); stroke-width: 1.5; }
/* the map is laid on one grid: a row is one width, the room between rows is one gap, a level steps in by one, and a
   reading stands one across from the row that named it. Nothing in it is a number of its own */
.ccol { display: flex; flex-direction: column; align-items: flex-start; gap: var(--ngap); }
.cnode { display: flex; flex-direction: column; align-items: flex-start; }
/* an opening holds its row and the reading it opened side by side, the reading beginning level with the row */
.cnode.open { flex-direction: row; align-items: flex-start; gap: var(--across); }
.ckids { display: flex; flex-direction: column; align-items: flex-start; gap: var(--ngap); margin: var(--ngap) 0 0 var(--indent); }
/* a trunk: the root's rows stand side by side beneath it, each with its level hanging down, and the line along them drawn in the gap above */
.ckids.across { flex-direction: row; gap: calc(2 * var(--ngap)); margin: calc(2 * var(--ngap)) 0 0 0; }
.cbeside { display: flex; flex-direction: column; align-items: flex-start; }
/* a row is a thing to look at and to press, so it keeps its own edge. Its name stands on one line and its figure on
   the next, so the name is never squeezed by the figure and both begin at the row's own edge */
.crow { position: relative; z-index: 1; flex: none; display: flex; flex-direction: column; justify-content: center; gap: 6px; width: var(--node); padding: 8px 12px; border-radius: 8px; background: var(--ground); box-shadow: inset 0 0 0 var(--hair) var(--rim); font-family: var(--sans); font-size: calc(var(--body) * .78 * var(--kz, 1)); line-height: 1.35; color: var(--ink); cursor: pointer; transition: box-shadow .15s, background .15s; }
/* the name is given a width it fills rather than one it trails off in: two lines is what most names take here, and
   that is the room the node keeps, so a level of nodes reads as a set and none of them stands half empty */
/* a node takes the room its name needs and no more, since room on the map is what there is least of: one line where
   one line does, two where the name wants two, and past that the name is cut, which is what zooming out leaves anyway */
.crow .say { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: var(--lines, 2); line-clamp: var(--lines, 2); overflow: hidden; }
/* the foot of a node: where it stands in its reading, and what waits beneath it */
.crow .foot { display: flex; align-items: center; gap: 6px; height: 6px; }
.crow .title { color: var(--ink); transition: color .16s; }
/* a placement leads to a reading of its own, and says so as the lane's card does: its outline takes the branch's hue */
.crow.opens { box-shadow: inset 0 0 0 var(--hair) var(--door); }
/* the head of a column is the brief the file opens with, and it says so by its weight */
.crow.head .title { font-weight: calc(650 - var(--thin)); }
.crow.head { box-shadow: inset 0 0 0 var(--hair) var(--door); }
/* the depth strip stands in the way down, before the trail: a cell per level, the unfolded ones marked */
.depth { flex: none; margin-left: auto; display: flex; gap: 3px; font-size: 11px; color: var(--faint); cursor: ew-resize; user-select: none; }
.depth .dc { width: 18px; height: 18px; display: grid; place-items: center; border-radius: 4px; background: var(--wash); }
.depth .dc.on { background: var(--track); color: var(--ink); }
.depth .dc:hover { background: var(--muted); color: var(--ground); }
.crow .num { flex: none; font-size: .8em; line-height: 1; color: var(--faint); transition: color .16s; }
/* a row on the way from the root to where the reader stands says so in its own name, as the line that reaches it does */
.crow.on .num, .crow.on .title { color: var(--on); }
/* the root stands under no branch, so it takes no branch's ink, though the way to anywhere begins at it */
.crow[data-a=""] .title { color: var(--ink); }
/* what the reading stands on takes the branch's hue at full weight; what the reader has selected is filled as well,
   since the two are different things and a reader may have selected one while reading another */
.crow.here { box-shadow: inset 0 0 0 var(--hair-on) var(--on); }
.crow.picked { background: var(--wash); box-shadow: inset 0 0 0 var(--hair-on) var(--door); }
.crow.picked.here { box-shadow: inset 0 0 0 var(--hair-on) var(--on); }
.crow.lit, .crow:hover { box-shadow: inset 0 0 0 var(--hair-on) var(--lit); }
/* a rim that takes the branch's hue runs its slice across the box, drawn over the rim it covers */
.crow:is(.opens, .head, .picked, .here, .lit, :hover)::before { content: ""; position: absolute; inset: 0; border-radius: inherit; padding: var(--hair); pointer-events: none; background: ${roleRun("door")}; -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); }
.crow:is(.picked, .here, .lit, :hover)::before { padding: var(--hair-on); }
.crow.here::before { background: ${roleRun("on")}; }
.crow:is(.lit, :hover)::before { background: ${roleRun("lit")}; }
/* in text a row is its name alone on one line, in the face set for the prose: no rim, no ground and no width of its
   own, so a short name takes little room, and a long one is cut rather than wrapping, since one line is what text is for */
/* text is laid at its zoom, z, its type following it to a floor and held there, tz, and a long name cut shorter, cut,
   as the map shrinks; nothing is scaled as a picture, so it is laid without a layer of its own */
.stage.text { will-change: auto; --ngap: 4px; --indent: 16px; --across: 32px; --branch: 12px; }
.stage.text .crow { flex-direction: row; align-items: center; gap: .45em; width: auto; max-width: none; padding: .08em .45em; border-radius: .3em; background: none; box-shadow: none; font-family: var(--prose-face); font-size: calc(var(--body) * .78 * var(--tz, 1)); line-height: 1.3; }
.stage.text .crow .say { display: block; max-width: calc(22em * var(--cut, 1)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* a branch stands apart from the rows beside it, so where one level ends and the next row of the level above begins is seen */
.stage.text .ckids:not(.across) > .cnode:is(:has(> .ckids), .open):not(:first-child), .stage.text .ckids:not(.across) > .cnode:is(:has(> .ckids), .open) + .cnode { margin-top: var(--branch); }
.stage.text .crow .num { font-size: .78em; line-height: inherit; }
/* the figure keeps its language at half its length, so it says what waits without taking the room text was turned to for */
.stage.text .crow .marks { flex: none; gap: calc(2px * var(--tz, 1)); height: calc(6px * var(--tz, 1)); }
.stage.text .crow .marks i { width: calc(4px * var(--tz, 1)); height: calc(3px * var(--tz, 1)); }
.stage.text .crow .marks i.image { width: calc(5px * var(--tz, 1)); height: calc(5px * var(--tz, 1)); }
.stage.text .crow .marks .brief { width: calc(var(--w) / 2 * var(--tz, 1)); height: calc(3px * var(--tz, 1)); }
/* what the box said by its rim and ground the name says: a reading of its own is underlined in its hue, as the way down marks one */
.stage.text .crow.opens .title { text-decoration: underline; text-decoration-color: var(--door); text-decoration-thickness: 1px; text-underline-offset: .2em; }
.stage.text .crow.head { box-shadow: none; }
.stage.text .crow::before { content: none; }
.stage.text .crow.here { box-shadow: inset 0 0 0 var(--hair-on) var(--on); }
.stage.text .crow.picked { background: var(--wash); box-shadow: none; }
.stage.text .crow.picked.here { box-shadow: inset 0 0 0 var(--hair-on) var(--on); }
.stage.text .crow.lit, .stage.text .crow:hover { box-shadow: inset 0 0 0 var(--hair-on) var(--lit); }
/* a trunk in text stands its rows as far apart as a reading stands from the name that named it, since each carries a level of its own width */
.stage.text .ckids.across { gap: var(--across); margin-top: calc(3 * var(--ngap)); }
/* the figure: a bar per paragraph, a frame per image, and a tail as long as what waits beneath is heavy, on its own
   line and beginning at the row's own edge, so a level's figures read against each other */
.crow .marks { display: flex; align-items: center; gap: 3px; height: 6px; min-width: 0; overflow: hidden; }
.crow .marks i { display: block; flex: none; width: 8px; height: 3px; border-radius: 1.5px; background: var(--rest); }
.crow .marks i.image { width: 8px; height: 6px; border-radius: 2px; background: none; box-shadow: inset 0 0 0 1.2px var(--rest); }
/* the level beneath is bars of its own, a brief each, in the branch's hue a step stronger than the prose's, since the
   two are kinds of the same thing */
.crow .marks .brief { display: block; flex: none; width: var(--w); height: 3px; border-radius: 1.5px; background: var(--door); }
.crow .marks .sep { width: 4px; background: none; }
.crow .marks .more { flex: none; font-size: .72em; line-height: 1; color: var(--faint); background: none; }
/* what a commit changed outside the readings the body places: one quiet mark, since what it was is in the face */
.crow .marks i.other { width: 6px; height: 6px; border-radius: 3px; background: none; box-shadow: inset 0 0 0 1.2px var(--rest); }
/* a commit's face names the readings it touched, each in the hue it takes in the body */
.pickface .touched { display: flex; flex-wrap: wrap; gap: 3px 10px; margin-top: 2px; font-size: 12px; line-height: 1.4; }
.pickface .touched .reading { color: var(--on); }
.pickface .touched .also { color: var(--faint); }
/* a commit in the history's lane is an entry of the record, not a heading of a reading: its subject at the prose's size, who and when beneath it, and the readings it touched */
.brief.commit .head { font-size: var(--body); font-weight: 500; line-height: 1.35; margin: 0; }
.brief.commit .said { margin: 2px 0 0; font-size: 12px; color: var(--faint); }
.brief.commit .touched { display: flex; flex-wrap: wrap; gap: 3px 10px; margin-top: 4px; font-size: 12px; line-height: 1.4; }
.brief.commit .touched .reading { color: var(--on); }
.brief.commit .touched .also { color: var(--faint); }
/* the acts of what is selected stand naked within the canvas at its foot: no surface, no rim, nothing but the acts */
.field { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 4; display: flex; align-items: center; gap: 2px; font-family: var(--sans); font-size: 12px; }
.field .badge { display: flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: 7px; color: var(--muted); cursor: pointer; white-space: nowrap; }
.field .badge:hover { background: var(--wash); color: var(--ink); }
.field .badge .sign { position: static; flex: none; display: grid; place-items: center; width: 14px; height: 14px; }
.field .badge .sign .icon { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.3; }
.field .badge .chord { display: flex; align-items: center; }
/* tight: the glyph and the key alone, which is the badge's own answer to a room too narrow for its word */
.field.tight .badge .label { display: none; }
.field.tight .badge { gap: 3px; padding: 4px 6px; }
/* the face of what is selected: one fixed place at the top right of the canvas, a thing standing over the map, so it
   keeps its own edge; pressing it reads what it shows */
.pickface { position: absolute; top: 12px; right: 12px; z-index: 4; width: 264px; max-height: 42%; overflow: hidden; padding: 12px 14px; border-radius: 10px; background: var(--ground); box-shadow: inset 0 0 0 1px var(--rim), 0 1px 2px rgb(0 0 0 / .04), 0 8px 24px rgb(0 0 0 / .08); font-family: var(--sans); cursor: pointer; }
/* wide, the canvas holds its head inside its rim, so the face stands below the head */
#areas:not(.alone) .pickface { top: ${12 + HEADROOM + LOT_PAD.y}px; }
.pickface .path { display: block; margin-bottom: 3px; font-size: 11px; color: var(--faint); }
.pickface .path svg { width: 9px; height: 9px; vertical-align: -1px; fill: none; stroke: currentColor; stroke-width: 1.2; }
.pickface h3 { margin: 0 0 4px; font-family: var(--head-face); font-size: calc(var(--body) * .95); font-weight: calc(600 - var(--thin)); line-height: 1.25; color: var(--on); }
.pickface .stamp { display: block; margin-bottom: 6px; font-size: 11px; color: var(--faint); }
.pickface p { margin: 0; font-family: var(--prose-face); font-size: calc(var(--body) * .82); line-height: 1.5; color: var(--muted); }
.pickface::after { content: ""; position: absolute; left: 1px; right: 1px; bottom: 1px; height: 26px; border-radius: 0 0 10px 10px; background: linear-gradient(to bottom, transparent, var(--ground)); pointer-events: none; }
.slot { position: absolute; left: 0; right: 0; display: flex; align-items: safe center; justify-content: center; overflow-y: auto; overflow-x: hidden; scrollbar-width: none; }
.slot::-webkit-scrollbar { display: none; }
.slot > * { max-width: 100%; }
:is(#scroll, #gscroll) { overflow-y: auto; overflow-x: hidden; scrollbar-width: none;
  -webkit-mask-image: linear-gradient(to bottom, transparent max(var(--rim-crumb, 0px), calc(var(--rim-top) * var(--lift, 1))), black calc(max(var(--rim-crumb, 0px), calc(var(--rim-top) * var(--lift, 1))) + var(--edge) * var(--lift, 1)), black calc(100% - (var(--rim-foot) + var(--edge)) * var(--drop, 1)), transparent calc(100% - var(--rim-foot) * var(--drop, 1))); mask-image: linear-gradient(to bottom, transparent max(var(--rim-crumb, 0px), calc(var(--rim-top) * var(--lift, 1))), black calc(max(var(--rim-crumb, 0px), calc(var(--rim-top) * var(--lift, 1))) + var(--edge) * var(--lift, 1)), black calc(100% - (var(--rim-foot) + var(--edge)) * var(--drop, 1)), transparent calc(100% - var(--rim-foot) * var(--drop, 1))); }
:is(#scroll, #gscroll)::-webkit-scrollbar { display: none; }
:is(#scroll, #gscroll).off { position: absolute; left: 0; top: 0; bottom: 0; visibility: hidden; pointer-events: none; }
/* the room above and below the lane is set by the reading line's setting, each time the lane is laid */
:is(#content, #gcontent) { position: relative; display: grid; margin: 0 auto; padding: 50vh 0; }
.gutter { position: relative; }
:is(#lane, #glane) { min-width: 0; line-height: var(--leading); }

#strips { position: absolute; left: 0; right: 0; bottom: 0; height: 0; z-index: 8; pointer-events: none; }
/* one row, centred at the foot, holding every choice once: the panes, the adjuncts, the figures, three groups spaced
   apart by nothing but room. Four weights of ink: what cannot stand, what can, what is under the pointer, what is in use */
.strip { position: absolute; bottom: 10px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; pointer-events: auto; }
.strip .group { display: flex; gap: 7px; }
.strip .group + .group { margin-left: 20px; }
.strip .pick { position: relative; width: 30px; height: 24px; display: grid; place-items: center; border-radius: 6px; color: var(--ink); opacity: .2; transition: opacity .15s, color .15s; }
/* the whole row lifts a little while the pointer is on it, so what cannot be had is still seen when a reader looks */
.strip:hover .pick { opacity: .34; }
.strip .pick:hover { opacity: .6; }
.strip .pick.on, .strip:hover .pick.on { opacity: .9; color: var(--muted); }
/* asked for, but the width denies it: it stands between what is in use and what is not */
.strip .pick.on.denied, .strip:hover .pick.on.denied { opacity: .45; }
/* no room to add it: quieter than the rest, and a press says no with a small shake rather than taking anything away */
.strip .pick.full, .strip:hover .pick.full { opacity: .1; cursor: default; }
.strip .pick.refused { animation: refused .32s ease; }
@keyframes refused { 20%, 60% { transform: translateX(-2px); } 40%, 80% { transform: translateX(2px); } }
.strip .pick.on:hover { color: var(--ink); }
.strip .pick.fixed { cursor: default; }
/* the switch has no side and carries no dot; while the history is read it stands darkest, and while it is read in it breathes */
.strip .pick.mode.busy { animation: busy 1s ease-in-out infinite alternate; }
.strip .switch { position: relative; display: inline-flex; }
@keyframes busy { from { opacity: .2; } to { opacity: .6; } }
.icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; }
/* the dock down the left edge is the same row, standing; a drag over it lifts it, since letting go there takes the program away */
.strip.dock.left { position: fixed; left: 12px; bottom: auto; top: 50%; transform: translateY(-50%); flex-direction: column; }
.strip.dock.left .group { flex-direction: column; }
.strip.dock.left .group + .group { margin: 20px 0 0; }
.strip.dock .pick { touch-action: none; }
.strip.dock .pick.busy { animation: busy 1s ease-in-out infinite alternate; }
.strip.dock.taking .pick { opacity: .5; }

.opening { margin-bottom: 40px; }
.opening h1 { font-family: var(--head-face); font-size: var(--t); font-weight: calc(600 - var(--thin)); line-height: 1.12; letter-spacing: calc(-.014em * var(--head-tight)); margin: 6px 0 .56em; }
.record { margin: 4px 0 24px; }

.brief { position: relative; margin: 0; padding-bottom: var(--after, 36px); opacity: calc(1 - var(--dim)); transition: opacity .3s; }
.brief.here { opacity: 1; }
.surface p { margin-bottom: 12px; }
.act { display: flex; align-items: center; gap: 10px; color: var(--ink); cursor: pointer; margin: -4px -8px 0; padding: 4px 8px; border-radius: 6px; transition: color .15s; }
/* the card a mount raises: the brief on the other side, standing in the prose as a figure of its own rather than as
   more of this reading. It is inset and ruled in its branch's own hue, so meeting a boundary never looks like a fold
   within one, and it ends at its own act line, where the only way further is to open it */
/* a card stands in the prose as an image does, and is drawn as one: the same ground, the same hairline and the same
   corner, so a part presented in the reading reads as a figure rather than as more of the text. The hue arrives only
   under the pointer, as it does on a link */
/* a card is for looking at directly, not for reading through, so it never dims: the prose around it carries the
   reading's ink and the card carries its own. What says which card the reading stands on is its outline taking the
   branch's hue, which is as much as a thing meant to be scanned should ever change */
.brief .card { margin: 22px 0; padding: 16px 18px 12px; border-radius: 10px; background: var(--wash); outline: 1px solid var(--rim); outline-offset: -1px; cursor: pointer; transition: outline-color .16s; }
/* every card stands in the ink of the prose around it, and the one the reading stands on is told by its outline alone,
   which takes the branch's hue: a card quieter than the prose beside it read as faded */
.brief .card.here, .brief .card.lit { outline-color: var(--lit); }
/* that outline runs the card's slice across it, over the outline it covers, and comes and goes as the outline's hue does */
.brief .card { position: relative; }
.brief .card::before { content: ""; position: absolute; inset: 0; border-radius: inherit; padding: 1px; pointer-events: none; background: ${roleRun("lit")}; -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); opacity: 0; transition: opacity .15s; }
.brief .card.here::before, .brief .card.lit::before { opacity: 1; }
/* opening is the act a press on the card already does, so its badge stands only where a key reaches it: on the card the
   reading line is on, or the one under the pointer. Unfolding, which no press on the card gives, stands on every card */
/* it keeps its room where it is not shown, so pointing at a card moves nothing on its line and never makes it taller */
.brief .card .acts [data-act="scope"] { visibility: hidden; }
.brief .card.here .acts [data-act="scope"], .brief .card.lit .acts [data-act="scope"] { visibility: visible; }
/* a card whose file carries a drawing stands it first, above the title on the text's left edge and on the card's own
   ground, large enough to be seen as a drawing rather than an icon. Its keylines keep the ink five units of sixty-four
   inside its square, so it is drawn that far to the left and the widest ink stands on the text's edge, never past it */
.brief .card-drawing { margin: 4px 0 8px calc(-92px * 5 / 64); }
.brief .card-drawing svg { display: block; width: 92px; height: 92px; overflow: visible; }
.brief .card-body { min-width: 0; }
/* a card whose file carries an image is the image, whole at its own proportion, and only a portrait taller than most of
   a screen is cut, from the foot. Its words stand over its lower part on a veil of the page's ground: a blur that deepens
   downward, so the image goes soft before it goes pale, and over it a wash of the ground from nothing to nearly solid, so
   the title reads in the ink it has everywhere else, in either theme, whatever the image holds there */
.brief .card.pictured { padding: 0; overflow: hidden; isolation: isolate; }
.brief .card.pictured .card-picture { position: relative; }
/* an image within the bounds fills its frame exactly; one outside them stands whole in its frame on a blurred copy */
.picture { position: relative; width: 100%; overflow: hidden; background: var(--veil); }
.picture img.main { position: relative; display: block; width: 100%; height: 100%; object-fit: cover; }
.picture.fitted img.main { object-fit: contain; }
.picture img.fill { position: absolute; inset: -8%; width: 116%; height: 116%; object-fit: cover; filter: blur(28px) saturate(1.15); opacity: .85; }
.brief .card.pictured :is(.card-blur, .card-veil) { position: absolute; inset: auto 0 0 0; height: max(42%, 150px); pointer-events: none; }
.brief .card.pictured .card-blur { backdrop-filter: blur(16px) saturate(1.2); -webkit-backdrop-filter: blur(16px) saturate(1.2); -webkit-mask-image: linear-gradient(to top, #000 30%, transparent 85%); mask-image: linear-gradient(to top, #000 30%, transparent 85%); }
/* the wash is eased, many stops rather than two, so it has no edge where it begins */
.brief .card.pictured .card-veil { background: linear-gradient(to top, color-mix(in oklch, var(--ground) 95%, transparent) 0%, color-mix(in oklch, var(--ground) 92%, transparent) 14%, color-mix(in oklch, var(--ground) 84%, transparent) 28%, color-mix(in oklch, var(--ground) 70%, transparent) 42%, color-mix(in oklch, var(--ground) 50%, transparent) 56%, color-mix(in oklch, var(--ground) 28%, transparent) 70%, color-mix(in oklch, var(--ground) 10%, transparent) 84%, color-mix(in oklch, var(--ground) 0%, transparent) 100%); }
.brief .card.pictured .card-over { position: absolute; inset: auto 0 0 0; padding: 0 18px 12px; }
.brief .card.pictured .card-over .card-top { align-items: center; gap: 10px; margin-bottom: 0; }
.brief .card.pictured .card-over .ficon { width: 1.25em; height: 1.25em; margin-right: 0; }
.brief .card.pictured.whole > .card-body { padding: 16px 18px 0; }
.brief .card.pictured.whole > .act { padding: 0 18px 12px; }
/* the image would cover the card's rim, so the rim, and the hue it takes where the reading stands, are drawn over it */
.brief .card.pictured .card-picture::after { content: ""; position: absolute; inset: 0; box-shadow: inset 0 0 0 1px var(--rim); border-radius: inherit; pointer-events: none; }
.brief .card.pictured::before { z-index: 2; }
/* cards that follow one another stand as tiles, a grid as wide as the lane, each a column of its image or graphic, its
   title and stamp, three lines of its face and its count pinned to the foot so a row keeps one foot line */
.brief .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr)); gap: 14px; margin: 22px 0; }
.brief .tiles .card.tile { margin: 0; padding: 0; display: flex; flex-direction: column; overflow: hidden; isolation: isolate; }
.brief .tile .tile-drawing { padding: 16px 16px 0; }
.brief .tile .tile-drawing svg { display: block; width: 64px; height: 64px; margin-left: calc(-64px * 5 / 64); overflow: visible; }
.brief .tile .tile-picture .picture { border-bottom: 1px solid var(--rim); }
.brief .tile .tile-text { padding: 12px 16px 0; display: flex; flex-direction: column; gap: 4px; }
.brief .tile .card-head { font-size: 1.12em; margin: 0; }
.brief .tile .stamp { font-size: .8em; }
.brief .tile .tile-face { margin: 2px 0 0; font-size: .88em; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.brief .tile .act { margin: auto 0 0; padding: 10px 16px 12px; font-size: .9em; }
/* a tile with an image is the image card made small: the tile's whole room is the picture, the image whole at its top
   and its blurred copy carrying it down to the row's height, and the words over the foot on the same veil */
.brief .tiles .card.tile.pictured { padding: 0; }
.brief .tile.pictured .card-picture { position: relative; flex: 1; min-height: 260px; display: flex; }
.brief .tile.pictured .picture { position: absolute; inset: 0; height: 100%; border: 0; }
.brief .tile.pictured .picture img.main { object-fit: contain; object-position: top; }
.brief .tile.pictured .picture img.fill { inset: -10%; width: 120%; height: 120%; filter: blur(30px) saturate(1.2); opacity: .9; }
.brief .tile.pictured :is(.card-blur, .card-veil) { height: max(55%, 150px); }
.brief .tile.pictured .card-over { padding: 0 16px 10px; display: flex; flex-direction: column; gap: 2px; }
.brief .tile.pictured .card-over .card-head { font-size: 1.12em; }
.brief .tile.pictured .card-over .card-top { align-items: flex-start; }
.brief .tile.pictured .card-over .ficon { width: 1.1em; height: 1.1em; margin-top: .14em; }
.brief .tile.pictured .card-over .stamp { font-size: .8em; }
.brief .tile.pictured .card-over .act { padding: 6px 0 0; margin: 0; font-size: .9em; }
/* a related card stands outside the reading: drawn as a card, and quieter at its rim, since it is a door and not a part */
/* a related card is a door out of the reading: it says where it leads above its title, the mark of a relation and the
   way to it in its own hue, and its rim is its hue's rather than dashed */
.brief .card.related { outline-color: color-mix(in oklch, var(--door) 55%, var(--rim)); }
/* where a related brief lives stands where a card's stamp does, quiet, the file named with its icon and the number */
.brief .card-where { display: inline-flex; align-items: center; gap: 3px; min-width: 0; max-width: 55%; }
.brief .card-where .ficon { margin: 0 1px 0 2px; width: 1.1em; height: 1.1em; }
.brief .card-where .file { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.brief .card-where .num { flex: none; color: inherit; font-variant-numeric: tabular-nums; }
/* the mark of a relation follows the name it marks, at the name's height and in its hue */
svg.rel { display: inline-block; width: .72em; height: .72em; margin-left: .3em; vertical-align: .02em; fill: none; stroke: var(--on); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.tree .row.related svg.rel { flex: none; margin-left: -1px; width: 11px; height: 11px; }
/* the opening stands its file's image beneath the title, before the first prose */
.opening > .picture { margin: 0 0 1.2em; border-radius: 10px; outline: 1px solid var(--rim); outline-offset: -1px; }
.opening > .picture + .caption { margin: -.7em 0 1.4em; font-size: .82em; color: var(--muted); }
/* a related brief's row in the tree is a door: a slash in its hue where a fold mark would stand */
.tree .row.related { cursor: pointer; }
/* a related row is a door out of the tree, as a card's is: the mark of a relation in its own hue where a fold mark
   stands, and its name underlined in that hue, the way it lives told on pointing */
.tree .row.related .name { color: var(--on); }
.tree .row.related:is(:hover, .lit) .name { color: var(--on); }
/* a file's icon stands before its name wherever it is named in a line, a letter's size and sat on the line's baseline */
.ficon { display: inline-block; flex: none; width: 1.05em; height: 1.05em; margin-right: .38em; vertical-align: -.16em; }
.ficon svg { display: block; width: 100%; height: 100%; overflow: visible; }
/* a brief's icon is part of its name and stands on its baseline as a letter does: its drawing stands on the grid's line
   two units above its square's floor, so the square is set that far below the baseline, by a shift that holds in a line
   of text and in a row laid as flex alike; a step quieter than a file's, which stands for the file whole (practice 8.8.1) */
.bicon { display: inline-block; width: .94em; height: .94em; margin-right: .3em; vertical-align: baseline; position: relative; top: calc(.94em * 2 / 16); opacity: .78; }
.bicon svg { display: block; width: 100%; height: 100%; overflow: visible; }
.brief .card-top { display: flex; align-items: baseline; gap: 12px; margin-bottom: .5em; }
.brief .card-head { flex: 1; font-family: var(--head-face); font-size: var(--h2); font-weight: calc(600 - var(--thin)); line-height: 1.2; margin: 0; letter-spacing: calc(-.008em * var(--head-tight)); }
.brief .card .stamp { flex: none; white-space: nowrap; }
.brief .card p { margin-bottom: 10px; }
.brief .card p:last-of-type { margin-bottom: 0; }
.brief .card-act { margin: 12px -8px 0; }

.act:hover { color: var(--on); }
/* the badge: the key drawn as a cap, and what it does beside it. Its room is kept on every line, and it inks only on
   the brief the reading line stands on, which is the brief a key acts on, so nothing reflows as the reader moves */
.badge { display: inline-flex; align-items: center; gap: 6px; }
/* beside a brief a badge carries two caps in the same room: the key, on the brief the reading line stands on, since
   that is the brief a key acts on, and the pointer on every other, where a press is the only way to it */
.badge.aimed .cap.key { display: none; }
.brief.here .badge.aimed .cap.key { display: grid; }
.brief.here .badge.aimed .cap.pointer { display: none; }
/* while a brief is pointed at, the key moves to it: the pointed brief inks the key, and the focus goes back to the pointer's cap */
.pointing .brief.here:not(.lit) .badge.aimed .cap.key { display: none; }
.pointing .brief.here:not(.lit) .badge.aimed .cap.pointer { display: grid; }
.pointing .brief.lit .badge.aimed .cap.key { display: grid; }
.pointing .brief.lit .badge.aimed .cap.pointer { display: none; }
.badge .chord { display: inline-flex; gap: 2px; }
/* the acts stand together at the right of the line, so the figures of every line begin at one edge */
.act .acts { display: inline-flex; align-items: center; gap: 12px; margin-left: 2px; }
/* a card's tally: each count after its glyph, the glyphs drawn as the file icons are, a line and a quieter trace */
/* a line too narrow for all it says parts between its counts and acts, never inside one, so a time is never two lines */
.act { flex-wrap: wrap; row-gap: 4px; }
.act .tally { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; font-variant-numeric: tabular-nums; }
.act .tally > span { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.act .badge { white-space: nowrap; }
.act .tally-glyph { width: 13px; height: 13px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; }
.act .tally-glyph .t { opacity: .6; }
/* a line with nothing to fold is told, not pressed */
.act.still { cursor: default; }
.act.still:hover { color: var(--ink); }
/* the overview of the layouts: cards on a glass over the page, each the page a layout lays, drawn small */
#layouts { position: absolute; inset: 0; z-index: 7; display: grid; place-items: center; background: color-mix(in srgb, var(--ground) 62%, transparent); backdrop-filter: blur(18px) saturate(1.4); -webkit-backdrop-filter: blur(18px) saturate(1.4); }
.lgrid { display: grid; justify-content: center; align-content: center; }
.lslot { position: relative; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.lcard { position: relative; padding: 0; border: 0; border-radius: 10px; overflow: hidden; background: var(--ground); color: var(--ink); box-shadow: 0 0 0 1px var(--rim), 0 1px 2px rgb(0 0 0 / .05), 0 10px 28px rgb(0 0 0 / .12); cursor: pointer; transition: box-shadow .15s; }
.lcard:hover { box-shadow: 0 0 0 1px var(--faint), 0 1px 2px rgb(0 0 0 / .06), 0 14px 34px rgb(0 0 0 / .16); }
.lcard.on, .lcard.on:hover { box-shadow: 0 0 0 2px var(--muted), 0 1px 2px rgb(0 0 0 / .06), 0 14px 34px rgb(0 0 0 / .16); }
.lpage { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none; text-align: left; }
.lbox { position: absolute; overflow: hidden; }
.lbox.bare { border-radius: 24px; background: var(--wash); }
.lbox > .lane { line-height: var(--leading); }
.lmark { position: absolute; inset: 0; display: grid; place-items: center; color: var(--faint); }
.lmark .icon, .lmark .gicon { width: 96px; height: 96px; }
.lmark .gicon .icon { width: 100%; height: 100%; }
.lplus { display: grid; place-items: center; background: transparent; color: var(--faint); box-shadow: inset 0 0 0 1px var(--rim); }
.lplus:hover { color: var(--muted); box-shadow: inset 0 0 0 1px var(--faint); }
.lplus .icon { width: 28px; height: 28px; }
.ldrop { position: absolute; top: -9px; right: -9px; width: 22px; height: 22px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 50%; background: var(--ground); color: var(--muted); box-shadow: 0 0 0 1px var(--rim), 0 2px 6px rgb(0 0 0 / .12); cursor: pointer; opacity: 0; transition: opacity .15s; }
.ldrop .icon { width: 12px; height: 12px; }
.lslot:hover .ldrop { opacity: 1; }
.ldrop:hover { color: var(--ink); }
.lfoot { height: 16px; }
/* the layouts are a row of their digits, the first standing where every other key nearest its word stands */
.keys .row { display: flex; gap: 3px; padding-left: 22px; }
.keys .row .badge .chord { width: auto; }
.cap { width: 18px; height: 16px; display: grid; place-items: center; border-radius: 4px; background: var(--wash); color: var(--muted); transition: background .15s, color .15s; }
.cap svg { width: 12px; height: 12px; transform: none; fill: none; stroke: currentColor; stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; }
.badge .label { color: var(--ink); }
.act:hover .badge .cap, .badge:hover .cap { background: var(--track); color: var(--ink); }
.badge:hover .label { color: var(--on); }
/* a badge that cannot be taken keeps its room and goes quiet */
.badge.off { opacity: .35; pointer-events: none; }
.badge .held { color: var(--faint); font-size: 11px; }
/* the keys: the whole table in a wing, grouped by what each act works on, its caps always inked */
.keys { width: 216px; display: flex; flex-direction: column; gap: 14px; font-family: var(--sans); font-size: var(--small); }
.keys .group { display: flex; flex-direction: column; gap: 5px; align-items: flex-start; }
.keys .of { margin-bottom: 1px; }
.keys .badge { cursor: pointer; }
/* the caps are right-aligned in a fixed room, so every label in the column begins at one edge and the key nearest the
   word is always the one that names the act */
.keys .badge .chord { width: 40px; justify-content: flex-end; }
.keys .badge .cap { visibility: visible; }
.keys .badge:hover .cap { background: var(--track); color: var(--ink); }
/* on a strip the badge is its keys alone; two acts that share a modifier stand as one unit, the modifier drawn once */
.pair { display: inline-flex; align-items: center; gap: 1px; }
.pair .cap.lead { margin-right: 1px; }
.depth .badge, .pair .badge { cursor: pointer; }
.depth .pair { margin-left: 8px; }
.depth .cap, :is(#crumb, #gcrumb) .cap { width: 18px; height: 18px; border-radius: 5px; background: none; }
.depth .cap svg, :is(#crumb, #gcrumb) .cap svg { width: 13px; height: 13px; }
.depth .badge:hover .cap, :is(#crumb, #gcrumb) .badge:hover .cap { background: var(--track); color: var(--ink); }
/* widening the scope stands at the right of the placement, which is the run it acts on; undoing stands past the trail,
   which is the record of what it takes back */
:is(#crumb, #gcrumb) .place .badge { margin-left: 6px; }
:is(#crumb, #gcrumb) > .badge { flex: none; margin-left: 10px; }
/* the figure on the line: the paragraphs a press gives, then the level that waits beyond them */
svg.fig.marks { flex: none; overflow: visible; }
svg.fig.marks .para { fill: var(--rest); }
svg.fig.marks .image { fill: none; stroke: var(--rest); stroke-width: 1.1; }
svg.fig.marks .head { fill: var(--door); }
svg.fig.marks .hidden { fill: var(--grey); }
svg.fig.marks .more { fill: var(--faint); font-family: var(--sans); font-size: 10px; }
.act:hover svg.fig.marks .para, .act:hover svg.fig.marks .head { fill: var(--lit); }
.act:hover svg.fig.marks .image { stroke: var(--lit); }
.act.less { margin-top: -6px; }
.pointing .brief.here:not(.lit):not(.keep) { opacity: calc(1 - var(--dim)); }
.brief.lit, .brief.keep { opacity: 1; }
.head { position: relative; font-family: var(--head-face); display: flex; align-items: baseline; font-weight: calc(600 - var(--thin)); line-height: 1.2; letter-spacing: calc(-.012em * var(--head-tight)); margin: 0 0 .56em; transition: color .12s; }
.head.d1 { font-size: var(--h1); }
.head.d2 { font-size: var(--h2); }
.head.d3 { font-size: var(--h3); }
.head.d4 { font-size: var(--h4); }
.head .num { flex: 0 0 auto; margin-right: .4em; font-family: var(--sans); font-size: calc(.5em + 4px); font-weight: calc(500 - var(--thin)); letter-spacing: 0; color: var(--faint); }
.head .title { flex: 1 1 auto; }
.brief.lit .title { color: var(--on); }
/* where the headings already lean to their hue, a lit one leans as far again towards the lit tone */
.brief.lit .head .title { color: color-mix(in oklch, var(--lit) calc(var(--headk, 0) * 100%), var(--on)); }
.brief.on .num { color: var(--on); font-weight: calc(600 - var(--thin)); }
.brief.here .num { color: var(--lit); }
.mark { position: absolute; width: 16px; height: 16px; display: grid; place-items: center; color: var(--door); opacity: .7; transition: opacity .15s; }
.mark:hover { opacity: 1; color: var(--lit); }
.mark svg { width: 10px; height: 10px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; transition: transform .15s; }
.mark.whole svg { transform: rotate(90deg); }
.mark.leaf { visibility: hidden; }
.brief p, .brief li { margin: 0 0 12px; }
.brief li { margin-bottom: 8px; }
.brief ul, .brief ol { padding-left: 1.4rem; margin: 0 0 12px; }
.brief blockquote { margin: 0 0 12px; padding-left: 16px; border-left: 2px solid var(--rest); color: var(--muted); }
.brief pre { font-family: var(--mono); font-size: var(--small); line-height: 1.5; background: var(--wash); border-radius: 10px; padding: 12px 16px; overflow-x: auto; margin: 0 0 12px; }
.brief code { font-family: var(--mono); font-size: .92em; }
/* an image is rounded and carries a faint rim drawn inside its edge, over its own pixels, so a light image keeps an
   edge on a light ground; an inset shadow would lie beneath the pixels and never show */
/* an image or a sketch stands a little further from the prose than paragraphs stand from each other */
.brief figure.image { margin: 22px 0; }
.brief figure.image img { display: block; max-width: 100%; height: auto; border-radius: 10px; outline: 1px solid var(--rim); outline-offset: -1px; background: var(--wash); }
.brief figure.image.broken img { display: none; }
.brief figure.image.broken::before { content: attr(data-alt); color: var(--muted); }
/* the text beneath an image is set as the chrome is, quieter than the prose, since it belongs to the image */
.brief figure.image figcaption { margin-top: 8px; }
/* a sketch is drawn on the page's own ground, rounded and rimmed as an image is, at its width or the lane's */
.brief figure.image.sketch svg { display: block; max-width: 100%; height: auto; overflow: visible; border-radius: 10px; outline: 1px solid var(--rim); outline-offset: -1px; }
.brief figure.image.sketch svg .ground { fill: transparent; }
.brief figure.image.missing p { margin: 0; }
.brief .table { overflow-x: auto; margin: 0 0 12px; }
.brief table { border-collapse: collapse; font-family: var(--sans); font-size: var(--small); line-height: 1.4; }
.brief th { text-align: left; font-weight: calc(600 - var(--thin)); padding: 4px 12px 4px 0; border-bottom: 1px solid var(--rest); }
.brief td { padding: 4px 12px 4px 0; vertical-align: top; }
.brief em { font-style: italic; }
.brief hr { border: 0; border-top: 1px solid var(--rest); margin: 16px 0; }
.stray { color: var(--muted); }

.adjunct { position: absolute; left: 0; right: 0; padding: 0 12px 0 0; font-family: var(--sans); font-size: var(--small); line-height: 1.35; color: var(--muted); }
.gutter[data-area="gutterL"] .adjunct { padding: 0 0 0 12px; text-align: right; }
.adj { padding-left: 8px; border-left: 2px solid var(--rest); }
.gutter[data-area="gutterL"] .adj { border-left: 0; border-right: 2px solid var(--rest); padding: 0 8px 0 0; }
.adj.lit { border-color: var(--lit); }
/* a path is the titles above a brief with a chevron between, as the way down draws them, wrapping where it must */
.path { display: flex; flex-wrap: wrap; align-items: center; gap: 1px 5px; color: var(--faint); font-size: 11px; line-height: 1.3; }
.path svg { flex: none; width: 7px; height: 7px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; opacity: .8; }
.gutter[data-area="gutterL"] .path { justify-content: flex-end; }
.adj .path { margin-bottom: 1px; }
/* three sizes: the path smallest and faint, the name the largest, the opening words a step smaller and quieter */
.adj .name { display: block; color: var(--ink); font-weight: calc(500 - var(--thin)); cursor: pointer; }
.adj .name:hover, .adj .name.lit { color: var(--on); }
.adj .gloss { display: block; color: var(--muted); font-size: 12px; line-height: 1.35; margin-top: 1px; }
.adj.dim .gloss { color: var(--faint); }
.adj.foot { border-left-color: transparent; border-right-color: transparent; }
/* what points at a brief stands one name to a line, so the names never run together */
.adj.foot .name { display: block; }
.adj.foot .gloss { margin-bottom: 2px; }
/* the links figure, in a wing while the gutter has no room: the same adjuncts, stacked, under the brief's name */

/* the tree's one quiet ink for its lines, opaque, so no two strokes darken where they meet */
.tree { --line: color-mix(in oklch, var(--ground), var(--ink) 15%); --tick: 10px; position: relative; font-family: var(--sans); font-size: var(--small); line-height: 1.35; color: var(--muted); width: 100%; }
/* open, the rows stand apart and a long name wraps rather than being cut, the marks before it held to its first line */
.tree.open { --tick: 13px; line-height: 1.4; }
.tree.open .row { align-items: flex-start; min-height: 26px; padding-block: 3px; }
.tree.open .name { white-space: normal; overflow: visible; }
.tree.open .row > :is(.mark, .ring, .num) { margin-top: 2px; }
.tree.open .row > :is(.stamp, .through, .marks, .beside) { margin-top: 5px; }
/* the tree is drawn as a file tree is: a level steps in, and its line drops from beneath the mark of the row that holds
   it, each node beneath carrying its stretch of the line and the last only down to its own row */
/* a node holds its sprout's margin, so its stretch of the line reaches the next node's and never leaves a gap between */
.tree .node { position: relative; display: flow-root; }
.tree .kids { padding-left: 14px; }
/* the water: down the line of each level the way passes through, to the row it passes into, in the hue of the level;
   what is newly reached runs from the top down, a level after the one above it */
.tree .kids { position: relative; }
.tree .flow { position: absolute; z-index: 1; left: 7px; top: 0; width: 1px; height: 0; background: var(--on); transform-origin: top; pointer-events: none; }
/* the lines, drawn over the tree from its rows as laid: one width, whole pixels, and one opaque quiet ink */
.tree > svg.lines { position: absolute; top: 0; left: 0; overflow: visible; pointer-events: none; }
.tree > svg.lines path { fill: none; stroke-width: 1; stroke-linecap: square; }
/* an inked stroke fills from the line into its row as the way reaches it, and drains back as the way leaves it */
.tree > svg.lines path.ink { transition: stroke-dashoffset .26s ease-out, stroke .26s; }
@media (prefers-reduced-motion: reduce) { .tree > svg.lines path.ink { transition: none; } }
.tree > svg.lines path.quiet { stroke: var(--line); }
/* the tick into a row says what reaching it crosses: the branch's ink on the way to the focus, and the hue of the
   reading entered, a step stronger, at a file's boundary */
.tree .row { position: relative; display: flex; align-items: center; gap: 5px; min-height: 21px; padding: 0 6px 0 0; border-radius: 6px; }
.tree .row .mark { position: static; flex: none; width: 14px; height: 14px; }
.tree .ring { flex: none; width: 14px; height: 14px; display: grid; place-items: center; }
/* where the root carries the body's icon it stands in the ring's room, at a letter's size */
.tree .ring svg { width: 15px; height: 15px; overflow: visible; }
/* the wing holding a tree fades at an edge more of it stands beyond, as far as it stands, up to a row and a half */
.slot:has(> .tree) { -webkit-mask-image: linear-gradient(to bottom, transparent, #000 var(--fade-top, 0px), #000 calc(100% - var(--fade-foot, 0px)), transparent); mask-image: linear-gradient(to bottom, transparent, #000 var(--fade-top, 0px), #000 calc(100% - var(--fade-foot, 0px)), transparent); }
.tree .row > .ficon.lead { width: 14px; height: 14px; margin: 0; display: grid; place-items: center; }
.tree .row > .ficon.lead svg { width: 15px; height: 15px; flex: none; }
:is(#crumb, #gcrumb) .step.ring .ficon { width: 15px; height: 15px; margin: 0; }
:is(#crumb, #gcrumb) .step.ring .ficon svg { width: 100%; height: 100%; opacity: 1; }
.tree .row:hover, .tree .row.lit { background: var(--wash); }
.tree .name { cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; }
.tree .num { flex: none; text-align: right; margin-right: -1px; font-size: .86em; font-variant-numeric: tabular-nums; color: var(--faint); }
/* the way is told as the way down tells it: a reading bold, what stands above the reading open muted, the reading open
   in its branch's ink; the rows on the way to the focus take their branch's ink, and a card is underlined in its hue */
.tree .row.file .name { font-weight: calc(600 - var(--thin)); }
.tree .row:is(.above, .sib) .name { color: var(--muted); }
.tree .row:is(.open, .on) .name { color: var(--on); }
/* a file's name stands bold in its branch's own ink, which says it opens onto a reading of its own without a line under it */
.tree .row.card:not(.step) .name { color: var(--on); }
/* the row in focus and the one pointed at gain weight by a stroke round their letters rather than a bolder face, whose wider
   letters made the tree measure itself again and moved everything beside it */
.tree .row.here .name, .tree .row.lit .name { color: var(--on); -webkit-text-stroke: .4px currentColor; }
.pointing .tree .row.here:not(.lit) .name { color: var(--ink); font-weight: calc(500 - var(--thin)); }
/* what a row hides, at about half the length a box gives it, as text on the canvas draws it */
/* where a row is short of room its figure gives way first, then its status, and its name last */
.files { --fh: var(--figure, 4px); --fp: calc(var(--fh) + 3px); line-height: 0; }
.files .frow { position: relative; display: flex; align-items: center; gap: 1px; height: var(--fp); }
.files .frow i { flex: none; height: var(--fh); border-radius: calc(var(--fh) / 2); background: var(--door); opacity: .85; }
.files .frow i.q { opacity: .35; }
.files .fkids { padding-left: 9px; }
.files .fkids > .fnode { position: relative; }
.files .fkids > .fnode::before { content: ""; position: absolute; left: -6px; top: 0; bottom: 0; width: 1px; background: var(--line); }
.files .fkids > .fnode:last-child::before { bottom: auto; height: calc(var(--fp) / 2 + .5px); }
.files .fkids > .fnode > .frow::before { content: ""; position: absolute; left: -6px; top: calc(50% - .5px); width: 5px; height: 1px; background: var(--line); }
.tree .sprout { margin: 0 0 3px var(--under, 19px); cursor: pointer; }
.tree .row:is(:hover, .lit) + .sprout .frow i { opacity: 1; }
.tree .row:is(:hover, .lit) + .sprout .frow i.q { opacity: .5; }
.files.large { --fh: calc(var(--figure, 4px) * 2); }
.files.large .fnode { margin-top: 5px; }
.files.large .fname { display: block; font-family: var(--sans); font-size: var(--small); line-height: 1.3; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; padding-bottom: 1px; }
.files.large .fname:hover { color: var(--on); }
.files.large .fkids { padding-left: 14px; }
.files.large .fkids > .fnode::before { left: -8px; }
.files.large .fkids > .fnode > .frow::before { left: -8px; width: 6px; }
.files.large .fkids > .fnode:last-child::before { height: calc(1.3em + 1px + var(--fp) / 2); }
.tree .marks { display: flex; align-items: center; flex: 0 100 auto; min-width: 0; gap: 2px; height: 6px; overflow: hidden; }
/* the status takes only the room the name leaves: no width of its own to start from, growing to its whole width at most,
   so it is cut away entirely before the name gives up a letter */
.tree .row .stamp { flex: 1 1 0; max-width: max-content; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tree .marks i { display: block; flex: none; width: 4px; height: 3px; border-radius: 1.5px; background: var(--rest); }
.tree .marks i.image { width: 5px; height: 5px; border-radius: 2px; background: none; box-shadow: inset 0 0 0 1.2px var(--rest); }
.tree .marks .brief { display: block; flex: none; width: calc(var(--w) / 2); height: 3px; border-radius: 1.5px; background: var(--door); }
.tree .marks .sep { width: 3px; background: none; }
.tree .marks .more { flex: none; font-size: .72em; line-height: 1; color: var(--faint); background: none; }
.tree .beside { flex: none; margin-left: 1px; padding: 0 4px; border: 0; border-radius: 4px; background: none; font: inherit; font-size: .82em; line-height: 1.5; color: var(--faint); cursor: pointer; transition: color .15s, background .15s; }
.tree .beside:hover { color: var(--on); background: var(--track); }
.tree .beside.on { color: var(--ink); background: var(--track); }

svg.fig { display: block; overflow: visible; touch-action: none; user-select: none; }
svg.fig .cell { cursor: pointer; }
/* an image is a frame wherever a figure draws it, never a filled block that reads as prose */
svg.fig .image { fill: none; stroke: var(--door); stroke-width: 1; }
svg.fig .cell.here .image { stroke: var(--on); }
svg.fig .cell.lit .image { stroke: var(--lit); }

svg.shape .hit { fill: transparent; }
svg.shape .para { fill: var(--rest); }
svg.shape .head { fill: var(--door); }
svg.shape .cell.here .para { fill: var(--door); }
svg.shape .cell.here .head { fill: var(--on); }
svg.shape .cell.lit .para, svg.shape .cell.lit .head { fill: var(--lit); }
/* a card is not prose of this reading, so it is drawn as an outline rather than a filled block: the shape says where
   the lane stops before the reader reaches it, and a fold within one never looks like a crossing out of it */
svg.shape .card { fill: none; stroke: var(--door); stroke-width: 1; }
/* a card lights where the lane's card does, when the reading stands on it or the pointer is on it anywhere, since it
   carries the address of the reading beyond it; the brief that raises it lighting does not light it */
svg.shape .card.here, svg.shape .card.lit { stroke: var(--lit); stroke-width: 1.6; fill: var(--rest); fill-opacity: .45; }
/* only the region of a brief takes the pointer; the blocks drawn over it never do */
svg.shape .head, svg.shape .para, svg.shape .image, svg.shape .card { pointer-events: none; }
svg.shape .cursor { fill: var(--veil); pointer-events: none; }
/* under a finger the rail is taken hold of rather than aimed at, so the band the reader holds says so: a stronger fill
   with a rim around it, and a step darker while the finger is down */
body.touch svg.shape .cursor { fill: var(--wash); stroke: var(--track); stroke-width: 1; rx: 5; }
body.touch.scrubbing svg.shape .cursor { fill: var(--track); }
/* a scrub drags across the prose, and a drag over text is a selection unless the page says otherwise */
body.scrubbing, body.scrubbing :is(#lane, #glane) { user-select: none; -webkit-user-select: none; }
svg.shape { cursor: grab; overflow: visible; }
/* the shape draws its own height and never scrolls, so an unfolded brief's ghosts may reach out of it over the gap beside it */
.host:has(> svg.shape) { overflow: visible; }

/* a droplet is filled and stroked in one colour, the stroke giving back the size its round corners took. The plate's
   tones stand close together in the vivid register rather than across the range from grey to vivid, so every branch
   reads by its hue whatever its state: each tone's chroma sits just under what the weakest branch hue holds at its
   lightness, which is the blue at the darker tones and the red at the lighter, so no branch shouts over another. Light
   side, from the paled to the focus: 84% 0.075, 79% 0.1, 70% 0.115, 64% 0.11, 50% 0.085; the dark side mirrors them
   against its own ground */
svg.plate .cell, svg.plate .run path {
  --p-away: light-dark(oklch(86% calc(0.06 * var(--hk, 1)) var(--h)), oklch(40% calc(0.066 * var(--hk, 1)) var(--h)));
  --p-rest: light-dark(oklch(78% calc(0.095 * var(--hk, 1)) var(--h)), oklch(47% calc(0.08 * var(--hk, 1)) var(--h)));
  --p-on: light-dark(oklch(80% calc(0.1 * var(--hk, 1)) var(--h)), oklch(56% calc(0.095 * var(--hk, 1)) var(--h)));
  --p-lit: light-dark(oklch(84% calc(0.079 * var(--hk, 1)) var(--h)), oklch(65% calc(0.105 * var(--hk, 1)) var(--h)));
  --p-here: light-dark(oklch(88% calc(0.065 * var(--hk, 1)) var(--h)), oklch(82% calc(0.09 * var(--hk, 1)) var(--h)));
  --p-halo: light-dark(oklch(70% calc(0.119 * var(--hk, 1)) var(--h)), var(--c));
  --c: var(--p-rest);
}
svg.plate .cell > path { fill: var(--c); stroke: var(--c); stroke-linejoin: round; transition: fill .16s, stroke .16s; }
/* the glow comes and goes at once: eased from nothing, a shadow passes through black before it takes its hue */
/* a cell's run is drawn in the tone its state takes, each wedge in its own hue, and never stands in the pointer's way */
svg.plate .run { pointer-events: none; }
svg.plate .run path { fill: var(--c); transition: fill .16s; }
svg.plate .cell.centre { --c: var(--hub); }
/* what is not in the lane is a step paler, and still its branch's hue */
svg.plate .cell.away, svg.plate .cell.away .run path { --c: var(--p-away); }
/* the way to where the reader stands is marked cell by cell, and the way to what they point at lights, over the paling */
svg.plate .cell.on, svg.plate .cell.on .run path { --c: var(--p-on); }
svg.plate .cell.here, svg.plate .cell.here .run path { --c: var(--p-here); }
svg.plate .cell.trail, svg.plate .cell.lit, svg.plate .cell.trail .run path, svg.plate .cell.lit .run path { --c: var(--p-lit); }
/* what the reader stands on and what they point at glow, so a droplet too small to read is still one the eye finds */
svg.plate .cell.here > path, svg.plate .cell.lit > path { filter: drop-shadow(0 0 3px var(--p-halo)); }
svg.plate .cell.here > path { filter: drop-shadow(0 0 var(--lamp) var(--p-halo)); }
svg.plate .label { font-family: var(--sans); font-size: 11px; fill: var(--ink); pointer-events: none; }
svg.plate .cell.here .label { fill: light-dark(var(--ink), var(--ground)); }

.settings { width: 216px; display: flex; flex-direction: column; gap: 18px; padding: 4px 0 12px; }
.settings .group { display: flex; flex-direction: column; gap: 10px; }
.settings h4 { margin: 0; padding-bottom: 4px; border-bottom: 1px solid var(--track); font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--faint); }
.knobs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px 2px; }
.knob:focus-visible { outline: 1.5px solid var(--meter); outline-offset: 2px; border-radius: 6px; }
.knob { display: flex; flex-direction: column; align-items: center; gap: 1px; cursor: ns-resize; touch-action: none; user-select: none; color: var(--faint); }
.knob svg { width: 36px; height: 36px; display: block; }
.knob .track { fill: none; stroke: var(--track); stroke-width: 3; stroke-linecap: round; }
.knob .value { fill: none; stroke: var(--meter); stroke-width: 3; stroke-linecap: round; }
.knob .glyph { fill: none; stroke: var(--muted); stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; }
.knob .said { display: grid; width: 100%; font-family: var(--sans); font-size: 11px; line-height: 1.2; text-align: center; color: var(--faint); white-space: nowrap; }
.knob .said > * { grid-area: 1 / 1; transition: opacity .12s; }
.knob .said .v { opacity: 0; color: var(--ink); font-variant-numeric: tabular-nums; }
.knob:is(:hover, .turning) .said .n { opacity: 0; }
.knob:is(:hover, .turning) .said .v { opacity: 1; }
.switches { display: flex; flex-direction: column; gap: 7px; }
.switch { display: flex; flex-direction: column; gap: 3px; }
.switches .name { font-size: 12px; color: var(--faint); }
.switches .values { display: flex; flex-wrap: wrap; gap: 2px; align-self: flex-start; padding: 2px; border-radius: 8px; background: var(--wash); }
.switches .pick { padding: 2px 8px; border-radius: 6px; color: var(--muted); white-space: nowrap; }
.switches .pick.on { color: var(--ink); background: var(--ground); box-shadow: 0 0 0 1px var(--track); }
.switches .pick:not(.on):hover { color: var(--ink); }

/* where the lane stands alone the row folds into one round mark at the foot, and a press opens it as a wide pill: the
   same table in a second grain. Both stand on a glass of their own, a muted surface over whatever the prose is doing
   beneath, with a light rim and a soft shadow, since a translucent grey alone read as a fade rather than as a thing */
#strips { transition: transform .42s cubic-bezier(.22,.9,.24,1), opacity .3s ease; }
#strips.away { transform: translateY(150%) scale(.92); opacity: 0; }
/* the foot is one row: what stands in it follows what the reader has chosen */
.strip.foot { bottom: 22px; gap: 8px; }
.strip.dock.foot { bottom: ${DOCK_FOOT}px; }
.glass { background: var(--glass); border: 1px solid var(--bezel); box-shadow: 0 1px 2px rgb(0 0 0 / .05), 0 10px 28px rgb(0 0 0 / .12); backdrop-filter: blur(28px) saturate(1.8); -webkit-backdrop-filter: blur(28px) saturate(1.8); }
.strip .pill { display: flex; align-items: center; border-radius: 26px; padding: 3px; gap: 2px; animation: pill-in .26s cubic-bezier(.2,.9,.3,1); }
@keyframes pill-in { from { opacity: 0; transform: translateY(10px) scale(.92); } }
.strip .pill .pick { width: 40px; height: 40px; border-radius: 20px; opacity: .5; }
.strip .pill .pick.on, .strip .pill:hover .pick.on { opacity: 1; color: var(--ink); background: var(--wash); }
.strip .pill .pick:hover { opacity: .8; }
.strip .pill .pick .icon { width: 18px; height: 18px; }
/* an act in the row is a glyph in the same round button a choice stands in, and inks as one in use does */
.strip .pill .pick[data-act] { opacity: .85; color: var(--ink); }
.strip .pill .pick[data-act]:active { background: var(--wash); }

/* the card at the foot: what the reader chose on the canvas, told as the lane tells it, on the same glass the foot
   stands on. It is anchored to the foot and grows upward, and the row of acts stands over the room it keeps beneath */
#card { position: absolute; left: 0; right: 0; bottom: 0; z-index: 4; overflow: hidden; border-radius: 18px 18px 0 0; touch-action: none; }
#card .hold { height: 100%; overflow: hidden; padding: 16px var(--gap) 80px; }
#card .said { font-family: var(--sans); }
#card .path { display: block; margin-bottom: 2px; }
#card h3 { margin: 0 0 6px; font-family: var(--head-face); font-size: var(--h4); font-weight: calc(600 - var(--thin)); line-height: 1.2; color: var(--ink); }
#card .surface, #card p { font-family: var(--prose-face); font-size: calc(var(--body) * .94); line-height: 1.5; color: var(--muted); margin: 0 0 10px; }
/* a hairline at the top says the card is a thing that can be drawn up, without a handle standing for it */
#card::before { content: ""; position: absolute; top: 7px; left: 50%; transform: translateX(-50%); width: 36px; height: 4px; border-radius: 2px; background: var(--track); }

/* a figure opened whole over the reading, where there is no wing to stand it in: it takes the band the prose reads in,
   on the page's own ground, and the reading stands where it stood beneath it */
#sheet { position: absolute; left: 0; right: 0; z-index: 3; background: var(--ground); display: flex; justify-content: center; }
#sheet .slot { position: static; width: 100%; height: 100%; padding: 0 var(--gap); }
/* taking the page whole it keeps the foot's room clear beneath, since the row of choices stands over it */
#sheet.bleed { z-index: 6; }
#sheet.bleed .slot { padding-bottom: 88px; }

/* A touch reading. A finger is a fatter pointer, so everything it presses is given room it can find, near the forty-four
   pixels a hand asks for; a badge carries its word alone, in a target of its own; and nothing waits on hovering */
body.touch .tree .row { padding-top: 9px; padding-bottom: 9px; }
/* the chevron that folds a row is the one small target in the outline, so a finger is given the room around it */
body.touch .tree .row .mark { width: 30px; height: 34px; }
body.touch .switches .pick { padding: 9px 8px; }
/* the depth strip is scrubbed rather than aimed at, so its cells grow for a finger without taking the whole line */
body.touch .depth { gap: 4px; }
body.touch .depth .dc { width: 28px; height: 28px; font-size: 12px; }
/* the rail and the canvas take their gestures whole, so the page does not scroll under a finger that is scrubbing the
   one or panning the other */
svg.shape, :is(#canvas, #gcanvas) { touch-action: none; }
/* the tooltip in a touch grain: the callout beside the thumb, on the side away from the edge the rail stands on */
#tip.callout { max-width: 210px; padding: 9px 12px 10px; }
body.touch .act { min-height: 44px; padding: 8px; margin: -4px -8px 0; }
body.touch .act .acts { gap: 2px; margin-right: -10px; }
/* a press with no key to draw is a word alone, so under a finger it is given a surface and reads as the button it is */
body.touch .badge.worded { padding: 9px 13px; border-radius: 9px; background: var(--wash); }
body.touch .badge.worded .label { color: var(--ink); }
body.touch .badge.worded.off { background: none; }
/* and the acts take a row of their own beneath the figure, since sharing the line with it left neither room to read */
body.touch .act { flex-wrap: wrap; row-gap: 9px; padding-bottom: 12px; }
body.touch .act .acts { flex-basis: 100%; margin-left: 0; gap: 10px; }
body.touch .badge.worded .label { color: var(--muted); }
body.touch :is(#crumb, #gcrumb) { gap: 2px; }
body.touch :is(#crumb, #gcrumb) .step { padding: 10px 5px; }
body.touch :is(#crumb, #gcrumb) .place { gap: 2px; }
`;

// The run, last, so that everything it calls stands above it.
if (import.meta.main) run();
