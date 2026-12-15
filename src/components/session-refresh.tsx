"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Refresh the current route when the browser restores it from the
 * back/forward cache. A restored page can predate a login, logout, or session
 * revocation, and its server-rendered identity would otherwise be shown again.
 * Normal navigations are not affected.
 */
export function SessionRefresh() {
  const router = useRouter();

  useEffect(() => {
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) {
        router.refresh();
      }
    }
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [router]);

  return null;
}
