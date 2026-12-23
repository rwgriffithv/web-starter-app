"use client";

import { useEffect, useState } from "react";
import type { MessageWrapFields } from "@/lib/message-crypto-protocol";
import {
  decryptE2eeEnvelope,
  loadLocalIdentity,
  unwrapGroupKey,
} from "@/lib/message-crypto-browser";

export interface E2eeMessageContentProps {
  envelope: string;
  sourceApp: string;
  groupId?: string | undefined;
  rootMessageId?: string | undefined;
  viewerAuthSub: string;
  ownWrap?: MessageWrapFields | null | undefined;
}

interface DecryptedContent {
  subject: string;
  body: string;
  actionUrl?: string;
  data?: unknown;
}

function safeLink(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username !== "" || url.password !== "") return null;
    return raw;
  } catch {
    return null;
  }
}

export function E2eeMessageContent({
  envelope,
  sourceApp,
  groupId,
  rootMessageId,
  viewerAuthSub,
  ownWrap,
}: E2eeMessageContentProps) {
  const [content, setContent] = useState<DecryptedContent | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      if (!ownWrap || !groupId) {
        setError("Encrypted message — no conversation key is available for your account here.");
        return;
      }
      try {
        const local = await loadLocalIdentity(viewerAuthSub);
        if (!local) {
          setError(
            "Encrypted message — restore your encryption identity on this device to view it.",
          );
          return;
        }
        const groupKey = await unwrapGroupKey(ownWrap, local.privateIdentity);
        const payload = await decryptE2eeEnvelope(envelope, groupKey, {
          sourceApp,
          groupId,
          ...(rootMessageId === undefined ? {} : { rootMessageId }),
        });
        if (!cancelled) {
          setContent({
            subject: payload.subject,
            body: payload.body,
            ...(payload.actionUrl === undefined ? {} : { actionUrl: payload.actionUrl }),
            ...(payload.data === undefined ? {} : { data: payload.data }),
          });
        }
      } catch {
        if (!cancelled) {
          setError("Encrypted message — unable to decrypt with the available key on this device.");
        }
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [envelope, sourceApp, groupId, rootMessageId, viewerAuthSub, ownWrap]);

  if (error) return <p className="message-notice">{error}</p>;
  if (!content) return <p className="message-meta">Decrypting encrypted message...</p>;
  const link = safeLink(content.actionUrl);
  return (
    <>
      <h3>{content.subject}</h3>
      <div className="message-body">{content.body}</div>
      {link ? (
        <p>
          <a href={link} rel="noopener noreferrer" target="_blank">
            Open link
          </a>
        </p>
      ) : null}
      {content.data !== undefined ? (
        <pre className="message-data">{JSON.stringify(content.data, null, 2)}</pre>
      ) : null}
    </>
  );
}
