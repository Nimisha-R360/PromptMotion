/**
 * One-off backfill (unifying the studio and AI films, step 3): give every existing AI film or picture set a project
 * in which each of its shots is a slide (lib/film/project-link.ts). The films themselves are not changed or copied:
 * they keep working in the Films screen, and the slides show their chosen pictures and clips. Safe to run again:
 * films that already have a project are skipped, and no shot gets a second slide.
 *
 *   npm run films:link -- --dry-run     report what would be linked, change nothing
 *   npm run films:link                  link them
 */
import { getFilm } from "@/lib/film/data";
import { filmProjectId, syncFilmSlides, unlinkedFilms } from "@/lib/film/project-link";

const dryRun = process.argv.includes("--dry-run");

async function main() {
  const films = await unlinkedFilms();
  console.log(`${films.length} film${films.length === 1 ? "" : "s"} without a project${dryRun ? " (dry run: nothing is changed)" : ""}`);
  let linked = 0;
  let skipped = 0;
  for (const f of films) {
    const film = await getFilm(f.id);
    const shots = film?.plan?.shots ?? [];
    const chosen = film ? shots.filter((s) => film.items.some((i) => i.chosen && i.target === s.id && (i.kind === "clip" || i.kind === "frame"))).length : 0;
    if (!shots.length) {
      skipped++;
      console.log(`  - ${f.id} "${f.title}": no shots yet, skipped (it is linked when its shot list is written)`);
      continue;
    }
    console.log(`  ${dryRun ? "would link" : "linking"} ${f.id} "${f.title}" (${film!.kind}): ${shots.length} shot slide${shots.length === 1 ? "" : "s"}, ${chosen} with a chosen picture or clip`);
    if (dryRun) continue;
    try {
      await syncFilmSlides(f.id);
      console.log(`    → project ${await filmProjectId(f.id)}`);
      linked++;
    } catch (e) {
      console.log(`    ✗ failed: ${(e as Error).message}`);
    }
  }
  console.log(dryRun ? "dry run done" : `done: ${linked} linked, ${skipped} skipped`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
