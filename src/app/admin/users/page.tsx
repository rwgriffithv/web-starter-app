import Link from "next/link";
import { getUserRoles, getVerifiedIdentities } from "@/lib/db";
import { getAuthConfig, listUsers } from "@/lib/auth-client";
import { getCurrentUser } from "@/lib/auth";
import { logServerFailure } from "@/lib/observability";
import { Header } from "@/components/header";
import {
  BanControls,
  CreateUserForm,
  MessageModerationControls,
  RemoveUserForm,
  VerificationLinkForm,
} from "./user-forms";
import {
  getModerationSummaries,
  isMessageConfigured,
  logMessageFailure,
  type ModerationUserSummary,
} from "@/lib/message-client";
import { messageActionErrorMessage } from "@/app/messages/error-message";
import { PaginationNav } from "@/components/pagination-nav";
import { clampPage, offsetForPage, pageCount, parsePageParam, USERS_PAGE_SIZE } from "./pagination";

interface AdminUsersPageProps {
  searchParams: Promise<{ page?: string | string[] | undefined }>;
}

export default async function AdminUsersPage({
  searchParams,
}: AdminUsersPageProps) {
  const requestedPage = parsePageParam((await searchParams).page);
  const currentUser = await getCurrentUser();

  const firstFetch = await listUsers(USERS_PAGE_SIZE, offsetForPage(requestedPage));
  const total = firstFetch.total;
  const page = clampPage(requestedPage, total);
  const users =
    page === requestedPage
      ? firstFetch
      : await listUsers(USERS_PAGE_SIZE, offsetForPage(page));
  const visibleSubs = users.items.map((user) => user.sub);
  const roles = getUserRoles(visibleSubs);
  const verified = getVerifiedIdentities(visibleSubs);
  const messageConfigured = isMessageConfigured();
  let moderationBySub = new Map<string, ModerationUserSummary>();
  let moderationError: string | null = null;
  if (messageConfigured && visibleSubs.length > 0) {
    try {
      const result = await getModerationSummaries(visibleSubs);
      moderationBySub = new Map(result.users.map((summary) => [summary.authSub, summary]));
    } catch (error) {
      logMessageFailure("admin moderation summaries", error);
      moderationError = messageActionErrorMessage(error, "admin");
    }
  }
  const totalPages = pageCount(total);
  const from = total === 0 ? 0 : offsetForPage(page) + 1;
  const to = offsetForPage(page) + users.items.length;

  let passwordMinLength: number | null = null;
  try {
    passwordMinLength = (await getAuthConfig()).passwordMinLength;
  } catch (error) {
    // The auth service enforces the policy; without it, omit the local hint.
    logServerFailure("auth config read", error);
  }

  return (
    <>
      <Header title="Users" description="Create and remove user accounts." />
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem", display: "flex", gap: "1rem", flexWrap: "wrap" }}>
        <Link href="/admin/users/deleted">Deleted accounts →</Link>
        <Link href="/admin/messages/moderation">Message moderation directory →</Link>
      </p>
      <CreateUserForm passwordMinLength={passwordMinLength} />
      {moderationError ? (
        <p className="message-error" role="alert">
          {moderationError}
        </p>
      ) : null}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Username</th>
              <th>Name</th>
              <th>Role</th>
              <th>Joined</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.items.map((u) => {
              const role = roles[u.sub] ?? "guest";
              const isSelf = u.sub === currentUser?.sub;
              // eslint-disable-next-line react-hooks/purity -- server component renders once per request
              const isBanned = u.bannedUntil !== null && u.bannedUntil > Math.floor(Date.now() / 1000);
              const moderation = moderationBySub.get(u.sub);
              return (
                <tr key={u.sub}>
                  <td data-label="Username">
                    {u.username}
                    {verified[u.sub] && (
                      <span className="badge" style={{ marginLeft: "0.4rem", background: "#dcfce7", color: "#166534" }}>
                        verified
                      </span>
                    )}
                  </td>
                  <td data-label="Name">
                    {u.name}
                    {moderation?.activeBan || (moderation?.unacknowledgedWarnings ?? 0) > 0 ? (
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: "0.3rem",
                          marginTop: "0.25rem",
                        }}
                      >
                        {moderation?.activeBan ? (
                          <span
                            className="badge"
                            style={{ background: "#fef3c7", color: "#92400e" }}
                          >
                            Messaging restricted
                          </span>
                        ) : null}
                        {(moderation?.unacknowledgedWarnings ?? 0) > 0 ? (
                          <span className="badge badge-guest">
                            {moderation?.unacknowledgedWarnings} unacknowledged warning
                            {(moderation?.unacknowledgedWarnings ?? 0) === 1 ? "" : "s"}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  <td data-label="Role"><span className={`badge badge-${role}`}>{role}</span></td>
                  <td data-label="Joined">{new Date(u.createdAt).toLocaleDateString()}</td>
                  <td data-label="Actions">
                    <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                      <Link
                        className="btn btn-outline"
                        href={`/admin/users/${encodeURIComponent(u.sub)}/sessions`}
                      >
                        Sessions
                      </Link>
                      <BanControls
                        sub={u.sub}
                        username={u.username}
                        bannedUntil={u.bannedUntil}
                        isBanned={isBanned}
                        isSelf={isSelf}
                      />
                      {messageConfigured ? (
                        <MessageModerationControls
                          sub={u.sub}
                          username={u.username}
                          activeBan={moderation?.activeBan ?? null}
                          unacknowledgedWarnings={moderation?.unacknowledgedWarnings ?? 0}
                          totalWarnings={moderation?.totalWarnings ?? 0}
                          isSelf={isSelf}
                        />
                      ) : null}
                      <VerificationLinkForm sub={u.sub} />
                      <RemoveUserForm sub={u.sub} username={u.username} isSelf={isSelf} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <PaginationNav
        page={page}
        totalPages={totalPages}
        from={from}
        to={to}
        total={total}
        basePath="/admin/users"
        itemLabel="users"
      />
    </>
  );
}
