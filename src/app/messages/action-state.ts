export interface MessageFormActionState {
  success: boolean;
  error?: string;
  message?: string;
  regenerateKey?: boolean;
  threadId?: string;
  /** Client-side destination for a created conversation that needs setup. */
  redirectTo?: string;
  groupId?: string;
}
