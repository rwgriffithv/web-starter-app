import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getModerationStatus,
  isMessageConfigured,
  logMessageFailure,
  type ModerationStatus,
} from "@/lib/message-client";
import { ModerationBanner } from "./moderation-banner";

interface MessagesLayoutProps {
  children: React.ReactNode;
}

export default async function MessagesLayout({ children }: MessagesLayoutProps) {
  let status: ModerationStatus | null = null;
  try {
    if (isMessageConfigured()) {
      const user = await getCurrentUser();
      const token = await getSessionToken();
      if (user && token) status = await getModerationStatus(token);
    }
  } catch (error) {
    // Metadata-only failure log; the banner is advisory and sends remain authoritative.
    logMessageFailure("moderation status", error);
  }
  return (
    <>
      {status !== null && (status.activeBan !== null || status.warnings.length > 0) ? (
        <div className="moderation-banner-wrap">
          <div className="container message-container">
            <ModerationBanner
              activeBan={status.activeBan}
              warnings={status.warnings}
            />
          </div>
        </div>
      ) : null}
      {children}
    </>
  );
}
