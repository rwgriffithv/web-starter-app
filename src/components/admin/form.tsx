/** Shared pieces for admin forms: action state, error message, input style. */

export interface ActionState {
  success: boolean;
  error?: string;
}

export const inputStyle = {
  width: "100%",
  boxSizing: "border-box",
  padding: "0.4rem 0.6rem",
  border: "1px solid var(--color-border)",
  borderRadius: "var(--radius)",
  fontSize: "0.85rem",
} as const;

interface ActionMessageProps {
  state: ActionState | null;
  /** Rendered on success; omitted means success shows nothing. */
  successText?: string;
}

export function ActionMessage({
  state,
  successText,
}: ActionMessageProps) {
  if (!state) return null;
  if (state.success) {
    return successText ? (
      <p style={{ fontSize: "0.8rem", color: "#1d7a3a", marginTop: "0.5rem" }}>{successText}</p>
    ) : null;
  }
  return (
    <p style={{ fontSize: "0.8rem", color: "#c0392b", marginTop: "0.5rem" }}>{state.error}</p>
  );
}
