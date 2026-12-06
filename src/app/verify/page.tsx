import { VerifyForm } from "./verify-form";

interface VerifyPageProps {
  searchParams: Promise<{ token?: string | string[] | undefined }>;
}

export default async function VerifyPage({ searchParams }: VerifyPageProps) {
  const raw = (await searchParams).token;
  const token = Array.isArray(raw) ? raw[0] : raw;

  return (
    <main className="page">
      <div className="container" style={{ maxWidth: "32rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700, marginBottom: "0.5rem" }}>
          Verify your account
        </h1>
        {token ? (
          <VerifyForm token={token} />
        ) : (
          <p style={{ color: "var(--color-muted)" }}>This link is missing its token.</p>
        )}
      </div>
    </main>
  );
}
