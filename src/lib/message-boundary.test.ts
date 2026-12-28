import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  toConversationMessageRowView,
  toFanoutJobView,
  toGroupMemberRowView,
  toGroupView,
  toInboxDetailView,
  toInboxListRowView,
  toOutboxDetailView,
  toOutboxListRowView,
  toThreadView,
} from "@/app/messages/format";
import {
  makeDelivery,
  makeMessage,
} from "@/test/message-fixtures";

const ROOT = process.cwd();
const SRC = path.resolve(ROOT, "src");

const SERVER_ONLY_MODULES = [
  "src/lib/message-client.ts",
  "src/lib/message-capabilities.ts",
  "src/lib/message-contract.ts",
  "src/lib/auth-client.ts",
  "src/lib/app-origin.ts",
  "src/lib/message-recipients.ts",
  "src/lib/message-labels.ts",
  "src/lib/message-groups.ts",
  "src/lib/message-broadcasts.ts",
  "src/lib/message-audiences.ts",
  "src/lib/message-content-crypto.ts",
  "src/lib/message-crypto-store.ts",
  "src/lib/message-server.ts",
  "src/app/messages/labels.ts",
  "src/app/messages/conversation-form.ts",
];

const BANNED_CLIENT_MODULE_PATHS = new Set(SERVER_ONLY_MODULES);

const BANNED_CLIENT_REFERENCES: Array<[RegExp, string]> = [
  [/\bMESSAGE_API_TOKEN\b/, "MESSAGE_API_TOKEN"],
  [/\bMESSAGE_CURSOR_KEY\b/, "MESSAGE_CURSOR_KEY"],
  [/\bMESSAGE_SERVICE_URL\b/, "MESSAGE_SERVICE_URL"],
  [/\bAUTH_API_TOKEN\b/, "AUTH_API_TOKEN"],
  [/\bPUBLIC_ORIGIN\b/, "PUBLIC_ORIGIN"],
  [/\bmintCapability\b/, "mintCapability"],
  [/\/message\/api/, "/message/api"],
  [/\bauthSub\b/, "authSub"],
  [/\bsenderPrincipal\b/, "senderPrincipal"],
  [/\bsenderAuthSub\b/, "senderAuthSub"],
  [/\brecipientAuthSub\b/, "recipientAuthSub"],
  [/\bauth_sub\b/, "auth_sub"],
  [
    /\b(listInbox|getInboxItem|updateInboxState|deleteInboxItem|listOutbox|getOutboxItem|sendMessage|getAddress|putAddress|confirmAddress|deleteAddress|setForwarding|getMessageStats|getMessageSettings|updateMessageSettings|runMessageGc|mintMessageReadCapability|mintMessageSendCapability|mintMessageAddressCapability|updateOwnProfile|findUserByUsername|parseAppOrigin|getAppOrigin|normalizeMessageUsername|usernameMatches|isMessageEligibleUser|resolveUserLabels|normalizeAuthError|logMessageFailure|isMessageConfigured)\b/,
    "management helper",
  ],
];

function sourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function rel(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function isClientComponent(source: string): boolean {
  const firstStatement = source
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstStatement === '"use client";' || firstStatement === "'use client';";
}

function resolveLocalImport(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".") && !specifier.startsWith("@/")) return null;
  const base = specifier.startsWith("@/")
    ? path.join(SRC, specifier.slice(2))
    : path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

interface ImportDeclaration {
  specifier: string;
  typeOnly: boolean;
}

function importsOf(source: string): ImportDeclaration[] {
  const out: ImportDeclaration[] = [];
  const fromImport = /\bimport\s+(type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/g;
  let match: RegExpExecArray | null;
  while ((match = fromImport.exec(source)) !== null) {
    let typeOnly = Boolean(match[1]);
    if (!typeOnly) {
      const rest = (match[2] ?? "").trim();
      if (rest.startsWith("{") && rest.endsWith("}")) {
        const parts = rest
          .slice(1, -1)
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean);
        typeOnly = parts.length > 0 && parts.every((part) => part.startsWith("type "));
      }
    }
    out.push({ specifier: match[3] ?? "", typeOnly });
  }
  const sideEffect = /\bimport\s+["']([^"']+)["']/g;
  while ((match = sideEffect.exec(source)) !== null) {
    out.push({ specifier: match[1] ?? "", typeOnly: false });
  }
  return out;
}

const ALL_FILES = sourceFiles(SRC);
const CLIENT_FILES = ALL_FILES.filter((file) =>
  isClientComponent(fs.readFileSync(file, "utf8")),
);

describe("message client/server boundary", () => {
  it("finds the message client leaves to scan", () => {
    expect(CLIENT_FILES.length).toBeGreaterThan(0);
    const rels = CLIENT_FILES.map(rel);
    expect(rels).toContain("src/app/messages/inbox/[id]/inbox-actions.tsx");
    expect(rels).toContain("src/app/messages/new/send-form.tsx");
    expect(rels).toContain("src/app/messages/settings/confirm/confirm-form.tsx");
    expect(rels).toContain("src/app/admin/messages/message-settings-form.tsx");
    expect(rels).toContain("src/app/messages/create-conversation-form.tsx");
    expect(rels).toContain("src/app/messages/crypto/secure-message-form.tsx");
    expect(rels).toContain("src/app/messages/crypto/e2ee-message-content.tsx");
    expect(rels).toContain("src/app/messages/crypto/e2ee-group-setup.tsx");
    expect(rels).toContain("src/app/messages/settings/crypto-settings.tsx");
    expect(rels).toContain("src/app/messages/settings/preferences-forms.tsx");
    expect(rels).toContain("src/app/admin/messages/broadcast/broadcast-controls.tsx");
    expect(rels).toContain("src/app/admin/messages/label-catalog-form.tsx");
  });

  it("server-only modules never import a client component", () => {
    const violations: string[] = [];
    for (const modulePath of SERVER_ONLY_MODULES) {
      const file = path.resolve(ROOT, modulePath);
      const source = fs.readFileSync(file, "utf8");
      for (const declaration of importsOf(source)) {
        const resolved = resolveLocalImport(file, declaration.specifier);
        if (resolved && CLIENT_FILES.includes(resolved)) {
          violations.push(`${modulePath} -> ${rel(resolved)}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("client components never runtime-import server message/auth modules", () => {
    const violations: string[] = [];
    for (const file of CLIENT_FILES) {
      const source = fs.readFileSync(file, "utf8");
      for (const declaration of importsOf(source)) {
        if (declaration.typeOnly) continue;
        const resolved = resolveLocalImport(file, declaration.specifier);
        if (resolved && BANNED_CLIENT_MODULE_PATHS.has(rel(resolved))) {
          violations.push(`${rel(file)} imports ${declaration.specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("client components never reference tokens, service config, capabilities, or internal identity fields", () => {
    const authSubAllowlist = new Set([
      "src/app/messages/crypto/e2ee-group-setup.tsx",
      "src/app/messages/settings/crypto-settings.tsx",
    ]);
    const violations: string[] = [];
    for (const file of CLIENT_FILES) {
      const source = fs.readFileSync(file, "utf8");
      for (const [pattern, label] of BANNED_CLIENT_REFERENCES) {
        if (
          (label === "authSub" || label === "recipientAuthSub") &&
          authSubAllowlist.has(rel(file))
        ) {
          continue;
        }
        if (pattern.test(source)) {
          violations.push(`${rel(file)} references ${label}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps the confirm token hidden input as the sole client-side secret exception", () => {
    const messageClientFiles = CLIENT_FILES.filter((file) => {
      const pathFromRoot = rel(file);
      return (
        pathFromRoot.startsWith("src/app/messages/") ||
        pathFromRoot.startsWith("src/app/admin/messages/")
      );
    });
    const filesWithHiddenToken = messageClientFiles
      .filter((file) => /\bname=["']token["']/.test(fs.readFileSync(file, "utf8")))
      .map(rel);
    expect(filesWithHiddenToken).toEqual([
      "src/app/messages/settings/confirm/confirm-form.tsx",
    ]);
    const confirmForm = fs.readFileSync(
      path.resolve(ROOT, "src/app/messages/settings/confirm/confirm-form.tsx"),
      "utf8",
    );
    expect(confirmForm).toMatch(/<input\s+type="hidden"\s+name="token"/);
    const confirmPage = fs.readFileSync(
      path.resolve(ROOT, "src/app/messages/settings/confirm/page.tsx"),
      "utf8",
    );
    expect(confirmPage).toContain("<ConfirmAddressForm token={token} />");
  });

  it("view-model mappers strip internal fields before props or rendering", () => {
    const message = makeMessage({
      senderPrincipal: "user:sub-sender",
      senderAuthSub: "sub-sender",
      idempotencyKey: "secret-idempotency-key",
    });
    const delivery = makeDelivery({ recipientAuthSub: "sub-recipient" });
    const labels = new Map([
      [
        "sub-sender",
        { label: "Sender", admin: false, canReply: true, username: "sender" },
      ],
      [
        "sub-recipient",
        { label: "Recipient", admin: false, canReply: true, username: "recipient" },
      ],
    ]);

    const inboxList = JSON.stringify(
      toInboxListRowView({ delivery, message }, labels),
    );
    const inboxDetail = JSON.stringify(toInboxDetailView({ delivery, message }, labels));
    const outboxList = JSON.stringify(toOutboxListRowView(message));
    const outboxDetail = JSON.stringify(
      toOutboxDetailView(
        {
          message,
          deliveries: [delivery],
          recipientLimit: 1,
          deliveriesHasMore: false,
          group: {
            id: "g1",
            label: "team",
            displayName: "Team",
            contentProtection: "plaintext",
            postPolicy: "owners",
            memberVisibility: "owners",
          },
          thread: { id: "t1", label: "topic", rootMessageId: message.id },
          fanout: {
            state: "failed",
            audienceKind: "explicit",
            recipientLimit: 1,
            targetCount: 1,
            deliveredCount: 0,
            attempts: 1,
            lastError: "failed",
            failedAt: 1_700_000_005,
          },
        },
        labels,
        { group: "Team", thread: "Topic" },
      ),
    );
    const groupView = JSON.stringify(
      toGroupView(
        {
          id: "g1",
          label: "team",
          displayName: "Team",
          contentProtection: "plaintext",
          postPolicy: "owners",
          memberVisibility: "owners",
          memberLimit: 10,
          memberCount: 2,
          membershipVersion: 1,
          role: "owner",
          createdAt: 1_700_000_000,
          updatedAt: 1_700_000_000,
        },
        "Team",
      ),
    );
    const memberRow = JSON.stringify(
      toGroupMemberRowView(
        { authSub: "sub-sender", role: "owner", addedAt: 1_700_000_000 },
        labels,
      ),
    );
    const conversationRow = JSON.stringify(
      toConversationMessageRowView(
        {
          message: { ...message, replyToMessageId: "m2" },
          delivery: {
            id: "d1",
            state: "unread",
            createdAt: 1_700_000_000,
            updatedAt: 1_700_000_000,
          },
          thread: {
            id: "t1",
            label: "topic",
            rootMessageId: message.id,
            contentProtection: "plaintext",
            replyCount: 1,
          },
        },
        labels,
        { threadDisplayName: "Topic" },
      ),
    );
    const threadView = JSON.stringify(
      toThreadView(
        {
          id: "t1",
          label: "topic",
          rootMessageId: message.id,
          createdAt: 1_700_000_000,
          updatedAt: 1_700_000_000,
        },
        "Topic",
      ),
    );
    const fanoutJob = JSON.stringify(
      toFanoutJobView({
        messageId: message.id,
        audienceKind: "group",
        groupId: "g1",
        state: "failed",
        membershipVersion: 1,
        targetCount: 1,
        deliveredCount: 0,
        attempts: 1,
        createdAt: 1_700_000_000,
        updatedAt: 1_700_000_000,
      }),
    );

    const forbidden = [
      "sub-sender",
      "sub-recipient",
      "secret-idempotency-key",
      "senderPrincipal",
      "senderAuthSub",
      "recipientAuthSub",
      "authSub",
      "leasedUntil",
      "idempotencyKey",
    ];
    for (const serialized of [
      inboxList,
      inboxDetail,
      outboxList,
      outboxDetail,
      groupView,
      memberRow,
      conversationRow,
      threadView,
      fanoutJob,
    ]) {
      for (const field of forbidden) {
        expect(serialized).not.toContain(field);
      }
    }
    expect(outboxDetail).not.toContain("deliveryId");
    expect(outboxList).not.toContain("senderKind");
  });

  it("passes only the broadcast id from the server page to broadcast client controls", () => {
    const page = fs.readFileSync(
      path.resolve(ROOT, "src/app/admin/messages/broadcast/page.tsx"),
      "utf8",
    );
    expect(page).toContain("<AdvanceBroadcastForm broadcastId={current.broadcastId} />");
    expect(page).toContain("<AbandonBroadcastForm broadcastId={current.broadcastId} />");
    expect(page).not.toMatch(
      /<(Advance|Abandon)BroadcastForm[^>]*\b(record|authCursor|layout|lastError|eligibleCount|label|groupId)/,
    );
    expect(page).not.toMatch(/<BroadcastAutoRunner[^>]*\b(record|authCursor|lastError|eligibleCount|label|groupId)/);
    const controls = fs.readFileSync(
      path.resolve(ROOT, "src/app/admin/messages/broadcast/broadcast-controls.tsx"),
      "utf8",
    );
    for (const name of [
      "BroadcastAutoRunnerProps",
      "AdvanceBroadcastFormProps",
      "AbandonBroadcastFormProps",
    ]) {
      const match = controls.match(new RegExp(`interface ${name} \\{([^}]*)\\}`));
      expect(match, `missing ${name}`).not.toBeNull();
      expect(match![1]).toContain("broadcastId: string");
      expect(match![1]).not.toMatch(
        /\b(record|authCursor|layout|lastError|eligibleCount|label|groupId)\b/,
      );
    }
  });
});
