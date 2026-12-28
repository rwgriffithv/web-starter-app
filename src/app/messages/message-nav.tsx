import Link from "next/link";

interface MessageNavProps {
  back?: boolean;
}

/**
 * Secondary message shortcuts. The conversation list at `/messages` is the
 * primary UI; the flat inbox/outbox/send service views stay available as a
 * deliberately low-key "under the hood" entry point instead of peer tabs.
 */
export function MessageNav({ back = false }: MessageNavProps) {
  return (
    <nav className="message-shortcuts" aria-label="Message shortcuts">
      {back ? <Link href="/messages">← Messages</Link> : null}
      <Link href="/messages/settings">Settings</Link>
      <span className="message-shortcuts-label">Under the hood:</span>
      <Link href="/messages/inbox">Inbox</Link>
      <Link href="/messages/outbox">Outbox</Link>
      <Link href="/messages/new">Send form</Link>
    </nav>
  );
}
