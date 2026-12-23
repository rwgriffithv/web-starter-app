"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { MessageWrapFields } from "@/lib/message-crypto-protocol";
import {
  assertE2eeSupport,
  createGroupKeyAndWraps,
  loadLocalIdentity,
  unwrapGroupKey,
} from "@/lib/message-crypto-browser";
import {
  loadGroupWrapSetupContextAction,
  submitInitialGroupWrapsAction,
  submitWrapRepairsAction,
} from "@/app/messages/conversations/actions";

export interface E2eeGroupSetupProps {
  groupId: string;
  viewerAuthSub: string;
  isOwner: boolean;
  coverageComplete: boolean;
  ownWrap: MessageWrapFields | null;
  autoStart?: boolean;
}

export function E2eeGroupSetup({
  groupId,
  viewerAuthSub,
  isOwner,
  coverageComplete,
  ownWrap,
  autoStart = false,
}: E2eeGroupSetupProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const attempted = useRef(false);

  const runSetup = useCallback(async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await assertE2eeSupport();
      const local = await loadLocalIdentity(viewerAuthSub);
      if (!local) {
        setError("Set up or restore your encryption identity in Message settings first.");
        return;
      }
      const context = await loadGroupWrapSetupContextAction(groupId);
      if (!context.ok) {
        setError(context.error);
        return;
      }
      if (context.members.every((member) => member.hasWrap)) {
        if (!coverageComplete) {
          setError(
            "Conversation encryption keys are stale for one or more members. Start a new encrypted conversation; old keys are not replaced automatically.",
          );
          return;
        }
        setMessage("Conversation keys are ready.");
        router.refresh();
        return;
      }
      const missing = context.members.filter((member) => !member.hasWrap);
      if (context.existingWrapCount === 0) {
        if (!isOwner) {
          setError("Ask a conversation owner to finish encryption setup.");
          return;
        }
        const recipients = context.members.map((member) => ({
          recipientAuthSub: member.participantSubject,
          publicIdentity: member.publicIdentityJson,
        }));
        const created = await createGroupKeyAndWraps({
          groupId,
          creatorAuthSub: viewerAuthSub,
          recipients,
        });
        const saved = await submitInitialGroupWrapsAction({
          groupId,
          wraps: created.wraps,
        });
        if (!saved.ok) {
          setError(saved.error ?? "Encryption setup could not be saved.");
          return;
        }
        setMessage("Encryption keys created for this conversation.");
        router.refresh();
        return;
      }
      if (!ownWrap) {
        setError(
          "Your key for this conversation is missing on this account. Restore your identity or ask a member to repair your key.",
        );
        return;
      }
      const groupKey = await unwrapGroupKey(ownWrap, local.privateIdentity);
      const recipients = missing.map((member) => ({
        recipientAuthSub: member.participantSubject,
        publicIdentity: member.publicIdentityJson,
      }));
      const created = await createGroupKeyAndWraps({
        groupId,
        creatorAuthSub: viewerAuthSub,
        recipients,
        groupKey,
      });
      const saved = await submitWrapRepairsAction({ groupId, wraps: created.wraps });
      if (!saved.ok) {
        setError(saved.error ?? "Encryption key repair could not be saved.");
        return;
      }
      setMessage("Missing conversation keys repaired.");
      router.refresh();
    } catch {
      setError("Encryption setup could not finish on this device. Reload and try again.");
    } finally {
      setBusy(false);
    }
  }, [coverageComplete, groupId, isOwner, ownWrap, router, viewerAuthSub]);

  useEffect(() => {
    if (autoStart && !attempted.current && isOwner) {
      attempted.current = true;
      void runSetup();
    }
  }, [autoStart, isOwner, runSetup]);

  if (coverageComplete) {
    return <p className="message-notice">End-to-end encryption keys are ready for all members.</p>;
  }

  return (
    <section className="message-section" aria-label="Encryption setup">
      <h2>Finish encryption setup</h2>
      <p className="message-help">
        This encrypted conversation needs one group key wrapped for every member before a message
        can be sent. Missing and stale keys block sends; no plaintext fallback is offered.
      </p>
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={() => void runSetup()}
      >
        {busy ? "Finishing setup..." : "Create or repair conversation keys"}
      </button>
      {error ? (
        <p className="message-error" role="alert">
          {error}
        </p>
      ) : message ? (
        <p className="message-status" role="status">
          {message}
        </p>
      ) : null}
    </section>
  );
}
