"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";

const DESKTOP_MEDIA = "(min-width: 900px)";

const ADMIN_LINKS = [
  { href: "/admin", label: "Dashboard" },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/sessions", label: "Sessions" },
  { href: "/admin/auth", label: "Auth" },
  { href: "/admin/media", label: "Media" },
  { href: "/admin/media/library", label: "Library" },
  { href: "/admin/speech", label: "Speech" },
  { href: "/admin/settings", label: "Settings" },
] as const;

function subscribeToDesktop(callback: () => void): () => void {
  const media = window.matchMedia(DESKTOP_MEDIA);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function getIsDesktop(): boolean {
  return window.matchMedia(DESKTOP_MEDIA).matches;
}

function getServerIsDesktop(): boolean {
  return false;
}

/**
 * Admin chrome: a collapsible sidebar (inline on desktop, overlay drawer on
 * mobile) around the page content. `open` stays null until the operator
 * toggles it so CSS owns the breakpoint default without a hydration mismatch.
 */
export function AdminShell({ children }: { children: React.ReactNode }) {
  const isDesktop = useSyncExternalStore(subscribeToDesktop, getIsDesktop, getServerIsDesktop);
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? isDesktop;
  const drawerOpen = expanded && !isDesktop;

  function closeOnNavigate(): void {
    if (!isDesktop) setOpen(false);
  }

  return (
    <div className="admin-layout">
      <div className="admin-drawer">
        {drawerOpen && (
          <button
            type="button"
            className="admin-scrim"
            aria-label="Dismiss admin menu"
            onClick={() => setOpen(false)}
          />
        )}
        <aside
          id="admin-sidebar"
          className="admin-sidebar"
          data-open={open === null ? undefined : open}
          aria-label="Admin panel"
        >
          <div className="admin-sidebar-head">
            <h2>Admin Panel</h2>
            <button
              type="button"
              className="admin-sidebar-close"
              aria-label="Close admin menu"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
          </div>
          <Link className="admin-sidebar-back" href="/" onClick={closeOnNavigate}>
            ← Back to Site
          </Link>
          <nav className="admin-sidebar-nav" aria-label="Admin sections">
            {ADMIN_LINKS.map((link) => (
              <Link key={link.href} href={link.href} onClick={closeOnNavigate}>
                {link.label}
              </Link>
            ))}
          </nav>
        </aside>
      </div>
      <main className="admin-main" inert={drawerOpen || undefined}>
        <button
          type="button"
          className="btn btn-outline admin-sidebar-toggle"
          aria-expanded={expanded}
          aria-controls="admin-sidebar"
          onClick={() => setOpen(!expanded)}
        >
          <span aria-hidden="true">☰</span> Admin menu
        </button>
        {children}
      </main>
    </div>
  );
}
