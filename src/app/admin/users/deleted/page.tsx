import Link from "next/link";
import { Header } from "@/components/header";
import { listDeletedUsers } from "@/lib/auth-client";
import { PermanentlyDeleteUserForm } from "../user-forms";
import { PaginationNav } from "@/components/pagination-nav";
import { clampPage, offsetForPage, pageCount, parsePageParam, USERS_PAGE_SIZE } from "../pagination";

export default async function DeletedUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] | undefined }>;
}) {
  const requestedPage = parsePageParam((await searchParams).page);
  const firstFetch = await listDeletedUsers(USERS_PAGE_SIZE, offsetForPage(requestedPage));
  const total = firstFetch.total;
  const page = clampPage(requestedPage, total);
  const users =
    page === requestedPage
      ? firstFetch
      : await listDeletedUsers(USERS_PAGE_SIZE, offsetForPage(page));
  const totalPages = pageCount(total);
  const from = total === 0 ? 0 : offsetForPage(page) + 1;
  const to = offsetForPage(page) + users.items.length;

  return (
    <>
      <Header
        title="Deleted accounts"
        description="Removed accounts keep their username reserved until they are deleted permanently."
      />
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
        <Link href="/admin/users">← Back to users</Link>
      </p>
      {users.items.length === 0 ? (
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
          No deleted accounts. Removing a user from the users page moves it here.
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Username</th>
              <th>Name</th>
              <th>Deleted</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.items.map((u) => (
              <tr key={u.sub}>
                <td>
                  {u.username}
                  <span className="badge" style={{ marginLeft: "0.4rem", background: "#f3f4f6", color: "#4b5563" }}>
                    deleted
                  </span>
                </td>
                <td>{u.name}</td>
                <td>{u.deletedAt ? new Date(u.deletedAt).toLocaleString() : "—"}</td>
                <td>
                  <PermanentlyDeleteUserForm sub={u.sub} username={u.username} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <PaginationNav
        page={page}
        totalPages={totalPages}
        from={from}
        to={to}
        total={total}
        basePath="/admin/users/deleted"
        itemLabel="deleted accounts"
      />
    </>
  );
}
