"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  abandonBroadcastAction,
  advanceBroadcastAction,
  startBroadcastAction,
  type BroadcastActionState,
} from "./actions";

const runningBroadcastIds = new Set<string>();
const RUNNER_MAX_ITERATIONS = 100;
const RUNNER_BACKOFF_MS = 250;

async function startBroadcastWithFallbackKey(
  previousState: BroadcastActionState | null,
  formData: FormData,
): Promise<BroadcastActionState> {
  const existing = formData.get("broadcastId");
  if (typeof existing !== "string" || existing === "") {
    formData.set("broadcastId", globalThis.crypto.randomUUID());
  }
  return startBroadcastAction(previousState, formData);
}

export function StartBroadcastForm() {
  const [broadcastId, setBroadcastId] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [state, action, pending] = useActionState<BroadcastActionState | null, FormData>(
    startBroadcastWithFallbackKey,
    null,
  );
  const rotateBroadcastId = () => setBroadcastId(globalThis.crypto.randomUUID());

  return (
    <form action={action} className="message-form">
      <input type="hidden" name="broadcastId" value={broadcastId} />
      <div className="form-group">
        <label htmlFor="broadcast-subject">Subject</label>
        <input
          id="broadcast-subject"
          name="subject"
          type="text"
          value={subject}
          onChange={(event) => {
            setSubject(event.target.value);
            rotateBroadcastId();
          }}
          required
        />
      </div>
      <div className="form-group">
        <label htmlFor="broadcast-body">Message</label>
        <textarea
          id="broadcast-body"
          name="body"
          rows={5}
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
            rotateBroadcastId();
          }}
          required
        />
        <p className="message-help">
          Subject 1–200 UTF-8 bytes, message 1–16,384 UTF-8 bytes. Sent as an explicit plaintext
          envelope to all eligible non-sender users; recipient notification preferences and
          mutes decide whether a metadata-only email is queued.
        </p>
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Starting..." : "Start new broadcast"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending
          ? "Starting a new broadcast and staging its explicit audience..."
          : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}

interface BroadcastAutoRunnerProps {
  broadcastId: string;
  status: string;
  ownsCurrent: boolean;
}

export function BroadcastAutoRunner({
  broadcastId,
  status,
  ownsCurrent,
}: BroadcastAutoRunnerProps) {
  const router = useRouter();
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!ownsCurrent || status !== "scanning") return;
    if (runningBroadcastIds.has(broadcastId)) return;
    runningBroadcastIds.add(broadcastId);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let iterations = 0;
    let unchangedProgress = 0;
    let lastProgressKey = "";

    async function tick() {
      if (cancelled) return;
      if (iterations >= RUNNER_MAX_ITERATIONS) {
        setNotice("Broadcast runner paused at its iteration limit; reload or continue manually.");
        runningBroadcastIds.delete(broadcastId);
        return;
      }
      iterations += 1;
      const formData = new FormData();
      formData.set("broadcastId", broadcastId);
      let result: BroadcastActionState;
      try {
        result = await advanceBroadcastAction(null, formData);
      } catch {
        if (!cancelled) {
          setNotice("The broadcast runner stopped after a network error; reload to retry.");
          runningBroadcastIds.delete(broadcastId);
        }
        return;
      }
      if (cancelled) {
        runningBroadcastIds.delete(broadcastId);
        return;
      }
      if (result.error) {
        setNotice(result.error);
        runningBroadcastIds.delete(broadcastId);
        router.refresh();
        return;
      }
      if (result.progress) {
        const key = `${result.progress.entryCount}:${result.progress.eligibleCount}`;
        if (key === lastProgressKey) {
          unchangedProgress += 1;
        } else {
          unchangedProgress = 0;
          lastProgressKey = key;
        }
        if (unchangedProgress >= 2) {
          setNotice("Broadcast runner paused after two calls with unchanged progress; reload to retry.");
          runningBroadcastIds.delete(broadcastId);
          return;
        }
      }
      router.refresh();
      if (result.continue === true && result.status === "scanning") {
        setNotice(
          result.message ??
            `Scanning... ${result.progress?.entryCount ?? 0} recipient(s) staged.`,
        );
        timer = setTimeout(() => {
          void tick();
        }, RUNNER_BACKOFF_MS);
        return;
      }
      setNotice(result.message ?? "");
      runningBroadcastIds.delete(broadcastId);
    }

    void tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      runningBroadcastIds.delete(broadcastId);
    };
  }, [broadcastId, status, ownsCurrent, router]);

  if (!ownsCurrent || status !== "scanning") return null;
  return (
    <p className="message-status" aria-live="polite">
      {notice || "Broadcast runner is scanning auth users in bounded windows..."}
    </p>
  );
}

interface AdvanceBroadcastFormProps {
  broadcastId: string;
}

export function AdvanceBroadcastForm({ broadcastId }: AdvanceBroadcastFormProps) {
  const [state, action, pending] = useActionState<BroadcastActionState | null, FormData>(
    advanceBroadcastAction,
    null,
  );
  return (
    <form action={action} className="message-form">
      <input type="hidden" name="broadcastId" value={broadcastId} />
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Scanning..." : "Continue scanning manually"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending
          ? "Scanning bounded auth window and staging the explicit audience..."
          : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}

interface AbandonBroadcastFormProps {
  broadcastId: string;
}

export function AbandonBroadcastForm({ broadcastId }: AbandonBroadcastFormProps) {
  const [state, action, pending] = useActionState<BroadcastActionState | null, FormData>(
    abandonBroadcastAction,
    null,
  );
  return (
    <form
      action={action}
      className="message-form"
      onSubmit={(event) => {
        if (
          !window.confirm(
            "Abandon this broadcast? It will not send or resume and cleanup will retry before the next broadcast.",
          )
        ) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="broadcastId" value={broadcastId} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Abandoning..." : "Abandon broadcast"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Abandoning broadcast..." : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}
