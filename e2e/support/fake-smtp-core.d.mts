export const MAX_MESSAGE_BYTES: number;
export const MAX_STORED_MESSAGES: number;
export const DATA_OK_REPLY: string;
export const DATA_TOO_LARGE_REPLY: string;
export function dataCompletionReply(sizeBytes: number, maxBytes?: number): string;
export function dotUnstuff(raw: string): string;
export function decodeQuotedPrintable(input: string): string;
export function parseMailHeaders(raw: string): Map<string, string>;
export function mailBody(raw: string): string;
export function mailBodyText(raw: string): string;
export function extractMailRecipients(raw: string): string[];
export function extractMailSubject(raw: string): string;
export function extractLinks(raw: string): string[];
export function extractConfirmLink(
  raw: string,
  appOrigin: string,
): { link: string; token: string } | null;
export function appendStoredMessage<T>(store: T[], message: T, maxStored?: number): T[];
export function parseSmtpPath(argument: string): string;
export function decodeSmtpDataLine(line: Buffer): string;
