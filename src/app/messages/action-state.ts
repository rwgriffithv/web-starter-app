export interface MessageFormActionState {
  success: boolean;
  error?: string;
  message?: string;
  regenerateKey?: boolean;
  threadId?: string;
}
