"use client";

interface ErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function Error({ error, reset }: ErrorProps) {
  return (
    <main className="page">
      <div className="container" style={{ textAlign: "center", padding: "4rem 0" }}>
        <h1 style={{ fontSize: "2rem", fontWeight: 700, marginBottom: "0.5rem" }}>Something went wrong</h1>
        <p style={{ color: "var(--color-muted)", marginBottom: "2rem" }}>
          An unexpected error occurred. Please try again; if it continues, contact the site administrator.
        </p>
        {error.digest && (
          <p style={{ color: "var(--color-muted)", fontSize: "0.8rem", marginBottom: "1rem" }}>
            Reference: {error.digest}
          </p>
        )}
        {process.env.NODE_ENV !== "production" && error.message && (
          <details style={{ textAlign: "left", marginBottom: "1rem" }}>
            <summary style={{ cursor: "pointer" }}>Error details (development only)</summary>
            <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.8rem" }}>{error.message}</pre>
          </details>
        )}
        <button onClick={reset} className="btn btn-primary">Try Again</button>
      </div>
    </main>
  );
}
