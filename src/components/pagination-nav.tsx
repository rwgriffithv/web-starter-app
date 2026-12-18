import Link from "next/link";

interface PaginationNavProps {
  page: number;
  totalPages: number;
  from: number;
  to: number;
  total: number;
  basePath: string;
  itemLabel: string;
}

export function PaginationNav({
  page,
  totalPages,
  from,
  to,
  total,
  basePath,
  itemLabel,
}: PaginationNavProps) {
  const href = (target: number) => (target === 1 ? basePath : `${basePath}?page=${target}`);
  return (
    <nav
      aria-label="Pagination"
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem 1rem", marginTop: "1rem" }}
    >
      {page > 1 ? (
        <Link href={href(page - 1)} className="btn btn-outline">Previous</Link>
      ) : (
        <span className="btn btn-outline" aria-disabled="true">Previous</span>
      )}
      <span style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
        Page {page} of {totalPages} · Showing {from}–{to} of {total} {itemLabel}
      </span>
      {page < totalPages ? (
        <Link href={href(page + 1)} className="btn btn-outline">Next</Link>
      ) : (
        <span className="btn btn-outline" aria-disabled="true">Next</span>
      )}
    </nav>
  );
}
