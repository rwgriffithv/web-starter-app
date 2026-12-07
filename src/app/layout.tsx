import type { Metadata } from "next";
import Link from "next/link";
import { defaultSiteName, SITE_DESCRIPTION } from "@/lib/config";
import { getSiteConfig } from "@/lib/site-config";
import { getCurrentUser } from "@/lib/auth";
import { UserNav } from "@/components/user-nav";
import "./globals.css";

export const metadata: Metadata = {
  title: defaultSiteName(),
  description: SITE_DESCRIPTION,
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const siteName = getSiteConfig("site_name") || defaultSiteName();
  const user = await getCurrentUser();

  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <div className="container">
            <Link href="/" style={{ fontWeight: 700, fontSize: "1.125rem", color: "var(--color-text)" }}>
              {siteName}
            </Link>
            <nav>
              <Link href="/">Home</Link>
              <Link href="/features">Features</Link>
              <Link href="/about">About</Link>
              {user ? (
                <UserNav username={user.username} />
              ) : (
                <Link href="/login" className="btn btn-outline" style={{ textDecoration: "none" }}>
                  Sign In
                </Link>
              )}
            </nav>
          </div>
        </header>
        {children}
        <footer>
          <div className="container">
            &copy; {new Date().getFullYear()} {siteName}. All rights reserved.
          </div>
        </footer>
      </body>
    </html>
  );
}
