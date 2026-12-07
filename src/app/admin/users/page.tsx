import Link from "next/link";
import { getAllUserRoles, getVerifiedIdentities } from "@/lib/db";
import { getAuthConfig, listUsers } from "@/lib/auth-client";
import { getCurrentUser } from "@/lib/auth";
import { Header } from "@/components/header";
import { BanControls, CreateUserForm, RemoveUserForm, VerificationLinkForm } from "./user-forms";
import { clampPage, offsetForPage, pageCount, parsePageParam, USERS_PAGE_SIZE } from "./pagination";

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] | undefined }>;
}) {
  const requestedPage = parsePageParam((await searchParams).page);
  const currentUser = await getCurrentUser();
  const roles = getAllUserRoles();
  const verified = getVerifiedIdentities();

  const firstFetch = await listUsers(USERS_PAGE_SIZE, offsetForPage(requestedPage));
  const total = firstFetch.total;
  const page = clampPage(requestedPage, total);
  const users =
    page === requestedPage
      ? firstFetch
      : await listUsers(USERS_PAGE_SIZE, offsetForPage(page));
  const totalPages = pageCount(total);
  const from = total === 0 ? 0 : offsetForPage(page) + 1;
  const to = offsetForPage(page) + users.items.length;

  let passwordMinLength: number | null = null;
  try {
    passwordMinLength = (await getAuthConfig()).passwordMinLength;
  } catch {
    // The auth service enforces the policy; without it, omit the local hint.
  }

  return (
    <>
      <Header title="Users" description="Create and remove user accounts." />
      <CreateUserForm passwordMinLength={passwordMinLength} />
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
                <td>
                  {u.username}
                  {verified[u.sub] && (
                    <span className="badge" style={{ marginLeft: "0.4rem", background: "#dcfce7", color: "#166534" }}>
                      verified
                    </span>
                  )}
                </td>
                <td>{u.name}</td>
                <td><span className={`badge badge-${role}`}>{role}</span></td>
                <td>{new Date(u.createdAt).toLocaleDateString()}</td>
                <td>
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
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
      <nav
        aria-label="Users pages"
        style={{ display: "flex", alignItems: "center", gap: "1rem", marginTop: "1rem" }}
      >
        {page > 1 ? (
          <Link href={`/admin/users?page=${page - 1}`} className="btn btn-outline">Previous</Link>
        ) : (
          <span className="btn btn-outline" aria-disabled="true">Previous</span>
        )}
        <span style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
          Page {page} of {totalPages} · Showing {from}–{to} of {total} users
        </span>
        {page < totalPages ? (
          <Link href={`/admin/users?page=${page + 1}`} className="btn btn-outline">Next</Link>
        ) : (
          <span className="btn btn-outline" aria-disabled="true">Next</span>
        )}
      </nav>
    </>
  );
}
