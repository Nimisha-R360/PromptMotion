import "server-only";
import { exec, one } from "@/lib/db";
import { apiError } from "@/lib/api";
import { userFromRequest, type PublicUser } from "@/lib/users";
import { currentAdmin } from "@/lib/admin/auth";

/**
 * API layer · authentication and ownership (AgentDesign/09 · Access). Every project route needs a signed-in user, and
 * a project with an owner is only for that user. A project without one (made before accounts, not claimed yet) is
 * reachable by a signed-in user who has its unguessable id, so it can be claimed. "Not yours" answers 404, so a
 * project's existence isn't revealed.
 *
 * The session comes from `Authorization: Bearer` (fetch calls) or, for files the browser loads directly (preview
 * iframe, media, export download), the HttpOnly `pm_session` cookie, which is accepted on GET / HEAD only
 * (lib/users.ts): a cross-site form or script can't use it to change anything.
 */

/** The project's owner (null: none yet), or undefined when the project doesn't exist. */
export async function projectOwnerId(projectId: string): Promise<string | null | undefined> {
  const row = await one<{ user_id: string | null }>(`SELECT user_id FROM projects WHERE id = $1 AND deleted_at IS NULL`, [projectId]);
  return row ? row.user_id : undefined;
}

/** Whether this request may use the project: a signed-in user, and the project is theirs or not owned yet. */
export async function canAccessProject(req: Request, projectId: string): Promise<boolean> {
  return (await denyProject(req, projectId)) === null;
}

/** null when the request may use the project; else the error response (401 signed out · 404 missing or not yours). */
export async function denyProject(req: Request, projectId: string): Promise<Response | null> {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorised", "Sign in to continue.");
  const owner = await projectOwnerId(projectId);
  if (owner === undefined || (owner !== null && owner !== user.id)) return apiError(404, "not_found", "Project not found");
  return null;
}

/** The signed-in user, or the 401 response to return. */
export async function requireUser(req: Request): Promise<PublicUser | Response> {
  return (await userFromRequest(req)) ?? apiError(401, "unauthorised", "Sign in to continue.");
}

/** For app-wide routes the studio and the admin console both use: a signed-in user or an admin. */
export async function requireUserOrAdmin(req: Request): Promise<Response | null> {
  if (await userFromRequest(req)) return null;
  if (await currentAdmin(req).catch(() => null)) return null;
  return apiError(401, "unauthorised", "Sign in to continue.");
}

/** Whether a film may be used by this user: theirs, or (made before films had owners) not owned yet. */
export async function denyFilm(req: Request, filmId: string): Promise<{ user: PublicUser } | Response> {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorised", "Sign in to continue.");
  const row = await one<{ user_id: string | null }>(`SELECT user_id FROM films WHERE id = $1`, [filmId]);
  if (!row || (row.user_id !== null && row.user_id !== user.id)) return apiError(404, "not_found", "Film not found");
  // a film from before films had owners becomes the first signed-in user's who opens it
  if (row.user_id === null) await exec(`UPDATE films SET user_id = $1 WHERE id = $2 AND user_id IS NULL`, [user.id, filmId]);
  return { user };
}
