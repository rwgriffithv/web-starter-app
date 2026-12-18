import Link from "next/link";
import { getUserRoles, getVerifiedIdentities } from "@/lib/db";
import { getAuthConfig, listUsers } from "@/lib/auth-client";
import { getCurrentUser } from "@/lib/auth";
import { logServerFailure } from "@/lib/observability";
import { Header } from "@/components/header";
import { BanControls, CreateUserForm, RemoveUserForm, VerificationLinkForm } from "./user-forms";
import { PaginationNav } from "@/components/pagination-nav";
import { clampPage, offsetForPage, pageCount, parsePageParam, USERS_PAGE_SIZE } from "./pagination";

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] | undefined }>;
}) {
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
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
        <Link href="/admin/users/deleted">Deleted accounts →</Link>
      </p>
      <CreateUserForm passwordMinLength={passwordMinLength} />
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
                  <td data-label="Name">{u.name}</td>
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
