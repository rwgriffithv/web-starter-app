import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  isMessageConfigured,
  listGroups,
  logMessageFailure,
  MessageServiceError,
  type GroupReadScope,
} from "@/lib/message-client";
import { resolveGroupLabelView, validateGroupCreatePolicy } from "@/lib/message-groups";
import {
  getMessageLabelCatalog,
  MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT,
} from "@/lib/message-labels";
import { INVALID_PAGE_LINK_MESSAGE } from "../error-message";
import {
  MESSAGE_PAGE_LIMIT,
  cursorStackHref,
  nextCursorHref,
  parseCursorStack,
  previousCursorHref,
  topCursor,
} from "../pagination";
import { MessageNav } from "../message-nav";
import { toGroupView, groupKindLabel, memberVisibilityLabel, postPolicyLabel } from "../format";
import { GroupCreateForm, type GroupCreateOption } from "./create-group-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const GROUPS_PATH = "/messages/groups";

interface MessageGroupsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function PageFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className="page">
      <div className="container message-container">
        <h1>Groups</h1>
        <MessageNav active="groups" />
        {children}
      </div>
    </main>
  );
}

export default async function MessageGroupsPage({ searchParams }: MessageGroupsPageProps) {
  const params = await searchParams;
  const parsed = parseCursorStack(params.cursor);

  const user = await getCurrentUser();
  if (!user) {
    return (
      <PageFrame>
        <p>Sign in to view your groups.</p>
        <Link href="/login" className="btn btn-primary">
          Sign in
        </Link>
      </PageFrame>
    );
  }

  if (!isMessageConfigured()) {
    return (
      <PageFrame>
        <p>Messages are not configured for this deployment.</p>
      </PageFrame>
    );
  }

  if (!parsed.valid) {
    return (
      <PageFrame>
        <p>{INVALID_PAGE_LINK_MESSAGE}</p>
        <Link href={GROUPS_PATH}>Start over</Link>
      </PageFrame>
    );
  }

  const token = await getSessionToken();
  if (!token) {
    return (
      <PageFrame>
        <p>Sign in to view your groups.</p>
        <Link href="/login" className="btn btn-primary">
          Sign in
        </Link>
      </PageFrame>
    );
  }

  const scope: GroupReadScope = user.role === "admin" ? "all" : "member";
  const cursor = topCursor(parsed.stack);
  let data;
  try {
    data = await listGroups(token, {
      scope,
      limit: MESSAGE_PAGE_LIMIT,
      ...(cursor === undefined ? {} : { cursor }),
    });
  } catch (error) {
    if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
      return (
        <PageFrame>
          <p>{INVALID_PAGE_LINK_MESSAGE}</p>
          <Link href={GROUPS_PATH}>Start over</Link>
        </PageFrame>
      );
    }
    logMessageFailure("group list", error);
    return (
      <PageFrame>
        <p>Groups are unavailable right now.</p>
        <Link href={cursorStackHref(GROUPS_PATH, parsed.stack)}>Reload</Link>
      </PageFrame>
    );
  }

  const catalog = getMessageLabelCatalog();
  const rows = data.groups.map((group) =>
    toGroupView(group, resolveGroupLabelView(group.label, catalog).displayName),
  );
  const createOptions: GroupCreateOption[] = catalog.groups
    .filter((config) => validateGroupCreatePolicy(user.role, config.label, catalog))
    .map((config) => ({
      label: config.label,
      displayName: config.displayName,
      kindLabel: groupKindLabel(config.kind),
      postPolicyLabel: postPolicyLabel(config.postPolicy),
      memberVisibilityLabel: memberVisibilityLabel(config.memberVisibility),
      defaultMemberLimit: config.memberLimit ?? MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT,
    }));
  const nextHref = nextCursorHref(GROUPS_PATH, parsed.stack, data.nextCursor);
  const previousHref = previousCursorHref(GROUPS_PATH, parsed.stack);
  const startOverHref = cursorStackHref(GROUPS_PATH, []);

  return (
    <PageFrame>
      <section aria-labelledby="groups-heading" className="message-section">
        <h2 id="groups-heading">Your groups</h2>
        {rows.length === 0 ? (
          <p className="message-empty">No groups yet.</p>
        ) : (
          <ul className="message-list">
            {rows.map((row) => (
              <li key={row.id} className="message-card">
                <Link href={`/messages/groups/${encodeURIComponent(row.id)}`} className="message-card-link">
                  <span className="message-meta">
                    <span className="message-sender">{row.displayName}</span>
                    <span className="badge badge-guest">{row.kindLabel}</span>
                    {row.deleted ? <span className="badge badge-guest">Deleted</span> : null}
                  </span>
                  <span className="message-meta-line">
                    {row.postPolicyLabel} · {row.memberVisibilityLabel}
                    {row.memberCount === undefined ? "" : ` · ${row.memberCount} members`}
                    {row.roleLabel ? ` · ${row.roleLabel}` : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {(nextHref || previousHref) && (
          <nav className="message-pagination" aria-label="Pagination">
            {previousHref ? <Link href={previousHref}>Previous</Link> : null}
            {nextHref ? <Link href={nextHref}>Next</Link> : null}
            {parsed.stack.length > 0 ? <Link href={startOverHref}>Start over</Link> : null}
          </nav>
        )}
      </section>

      <section aria-labelledby="create-group-heading" className="message-section">
        <h2 id="create-group-heading">Create group</h2>
        <GroupCreateForm options={createOptions} />
      </section>
    </PageFrame>
  );
}
