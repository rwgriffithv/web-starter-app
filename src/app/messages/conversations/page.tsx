import { redirect } from "next/navigation";

/** The conversation list moved to the messages home; keep old links working. */
export default function ConversationsRedirect(): never {
  redirect("/messages");
}
