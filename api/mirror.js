/* SIGNAL — backup mirror: R2 -> Vercel Blob
 *
 * Copies every R2 file that playlist.json points at into the Vercel Blob
 * store "signage-backup", under the SAME path. So
 *   https://pub-...r2.dev/UP1/R1A.mp4
 * is backed up as
 *   https://<store>.public.blob.vercel-storage.com/UP1/R1A.mp4
 * and the player can swap one origin for the other if R2 goes down.
 *
 * Runs daily via Vercel Cron (vercel.json). Safe to run any time: a file
 * already in Blob at the same size is skipped, so a normal run copies
 * nothing and costs a single list call.
 *
 * Only files named in playlist.json are copied. If an html piece loads
 * extra files of its own from R2 (scripts, audio, images), those are NOT
 * known here — add them to EXTRA_PATHS below.
 *
 * Auth: Vercel Cron sends "Authorization: Bearer $CRON_SECRET". A manual
 * run can pass ?key=$CRON_SECRET instead. With no CRON_SECRET set, the
 * endpoint refuses everything.
 */
import { readFileSync } from "node:fs";
import { list, put } from "@vercel/blob";

const R2_ORIGIN = "https://pub-48fbe1aeec8c4eb8bbc14b2744fe6725.r2.dev";

// Extra R2 paths to back up that aren't playlist items, e.g. "DL1/audio.mp3"
const EXTRA_PATHS = [];

// Files above this go up in parallel parts (needed for large videos).
const MULTIPART_OVER = 50 * 1024 * 1024;

function authorized(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  if (request.headers.get("authorization") === `Bearer ${secret}`) return true;
  return new URL(request.url).searchParams.get("key") === secret;
}

function r2Paths() {
  const playlist = JSON.parse(
    readFileSync(new URL("../playlist.json", import.meta.url), "utf8")
  );
  const paths = new Set(EXTRA_PATHS);
  for (const item of playlist.items || []) {
    if (!item || typeof item.src !== "string") continue;
    if (!item.src.startsWith(R2_ORIGIN + "/")) continue;
    paths.add(decodeURIComponent(new URL(item.src).pathname.slice(1)));
  }
  return [...paths];
}

async function existingBlobs() {
  const sizes = new Map();
  let cursor;
  do {
    const page = await list({ cursor, limit: 1000 });
    for (const b of page.blobs) sizes.set(b.pathname, b.size);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return sizes;
}

export async function GET(request) {
  if (!authorized(request)) {
    return new Response("unauthorized", { status: 401 });
  }

  const started = Date.now();
  const have = await existingBlobs();
  const report = [];
  let backupBase = null;

  for (const path of r2Paths()) {
    const src = `${R2_ORIGIN}/${path.split("/").map(encodeURIComponent).join("/")}`;
    try {
      // HEAD first so an unchanged file costs nothing to check.
      const probe = await fetch(src, { method: "HEAD" });
      if (!probe.ok) {
        report.push({ path, status: "r2-error", http: probe.status });
        continue;
      }
      const size = Number(probe.headers.get("content-length")) || null;

      if (size !== null && have.get(path) === size) {
        report.push({ path, status: "unchanged", bytes: size });
        continue;
      }

      const res = await fetch(src);
      if (!res.ok || !res.body) {
        report.push({ path, status: "r2-error", http: res.status });
        continue;
      }
      const blob = await put(path, res.body, {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: res.headers.get("content-type") || undefined,
        cacheControlMaxAge: 24 * 60 * 60,
        multipart: size === null || size > MULTIPART_OVER,
      });
      backupBase = backupBase || blob.url.slice(0, blob.url.length - path.length - 1);
      report.push({ path, status: have.has(path) ? "updated" : "copied", bytes: size });
    } catch (err) {
      report.push({ path, status: "failed", error: String(err && err.message || err) });
    }
  }

  const totalBytes = report.reduce((n, r) => n + (r.bytes || 0), 0);
  const failed = report.filter((r) => r.status === "failed" || r.status === "r2-error");
  const body = {
    ok: failed.length === 0,
    seconds: Math.round((Date.now() - started) / 1000),
    totalMB: Math.round(totalBytes / 1048576),
    backupBase,
    files: report,
  };
  if (failed.length) console.error("[mirror] failures", JSON.stringify(failed));
  else console.log("[mirror] ok", JSON.stringify({ totalMB: body.totalMB, files: report.length }));

  return Response.json(body, { status: failed.length ? 500 : 200 });
}
