import type { Metadata } from "next";
import Link from "next/link";
import { defaultSiteName, SITE_DESCRIPTION } from "@/lib/config";
import { getSiteConfig } from "@/lib/site-config";
import { getCurrentUser } from "@/lib/auth";
import { SignOutButton } from "@/components/sign-out-button";
import { SessionRefresh } from "@/components/session-refresh";
import "./globals.css";

// Metadata is request-time because the site name is an admin-editable setting.
// Reading the same source as the header/footer keeps the tab title and visible
// brand in sync after a rename.
export async function generateMetadata(): Promise<Metadata> {
  return {
    title: getSiteConfig("site_name") || defaultSiteName(),
    description: SITE_DESCRIPTION,
  };
}

interface RootLayoutProps {
  children: React.ReactNode;
}

export default async function RootLayout({ children }: RootLayoutProps) {
  const siteName = getSiteConfig("site_name") || defaultSiteName();
  const user = await getCurrentUser();

  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <div className="container">
            <div className="brand">
              <Link href="/" className="brand-name">
                {siteName}
              </Link>
            </div>
            <nav>
              <Link href="/">Home</Link>
              <Link href="/features">Features</Link>
              <Link href="/about">About</Link>
              {user ? <Link href="/messages">Messages</Link> : null}
              {user ? (
                <SignOutButton />
              ) : (
                <Link href="/login" className="btn btn-outline" style={{ textDecoration: "none" }}>
                  Sign In
                </Link>
              )}
            </nav>
          </div>
        </header>
        <div className="site-body">
          {children}
          {user && (
            <div className="user-overlay">
              <div className="container">
                <span className="user-marker">
                  User: <strong>{user.username}</strong>
                </span>
              </div>
            </div>
          )}
        </div>
        <footer>
          <div className="container">
            &copy; {new Date().getFullYear()} {siteName}. All rights reserved.
          </div>
        </footer>
        <SessionRefresh />
      </body>
    </html>
  );
}
