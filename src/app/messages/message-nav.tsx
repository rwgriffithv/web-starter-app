import Link from "next/link";
import { MESSAGE_TAB_HREFS, type MessageTabKey } from "./pagination";

export type MessageNavActive = MessageTabKey;

const TABS: Array<{ key: MessageTabKey; label: string }> = [
  { key: "inbox", label: "Inbox" },
  { key: "archived", label: "Archived" },
  { key: "outbox", label: "Outbox" },
  { key: "conversations", label: "Conversations" },
  { key: "send", label: "Send" },
  { key: "settings", label: "Settings" },
];

export function MessageNav({ active }: { active: MessageNavActive }) {
  return (
    <nav className="message-nav" aria-label="Message sections">
      {TABS.map((tab) => {
        const isActive = tab.key === active;
        return (
          <Link
            key={tab.key}
            href={MESSAGE_TAB_HREFS[tab.key]}
            className={isActive ? "message-nav-link is-active" : "message-nav-link"}
            aria-current={isActive ? "page" : undefined}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
