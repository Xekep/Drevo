const prefix = "drevo_last_archive_";
const archiveIdPattern = /^[A-Za-z0-9][A-Za-z0-9-]{2,63}$/;

function cookieName(accountId: string) {
  return prefix + encodeURIComponent(accountId).replace(/[()]/g, char =>
    "%" + char.charCodeAt(0).toString(16));
}

export function archiveChoiceCookie(accountId: string, archiveId: string, secure: boolean) {
  if (!accountId || !archiveIdPattern.test(archiveId)) return "";
  return `${cookieName(accountId)}=${archiveId}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export async function preferredArchive(
  cookies: string | undefined,
  account: () => Promise<string | null>,
  hasAccess: (accountId: string, archiveId: string) => Promise<boolean>,
) {
  if (!cookies?.includes(prefix)) return;
  const id = await account();
  if (!id) return;
  const name = cookieName(id) + "=";
  const archiveId = cookies.split(";").map(part => part.trim())
    .find(part => part.startsWith(name))?.slice(name.length);
  if (archiveId && archiveIdPattern.test(archiveId) && await hasAccess(id, archiveId))
    return archiveId;
}
