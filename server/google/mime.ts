import { randomBytes } from "node:crypto";

/** Plain-text email in RFC 2822 form, as the Gmail API takes it (base64url). */

export interface OutgoingEmail {
  to: string;
  toName?: string | null;
  subject: string;
  text: string;
}

/** Removes line breaks and control characters from a header value. */
export function headerText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
}

/** RFC 2047 encoded words (UTF-8, base64), split so each stays under 76 characters. */
export function encodeHeader(value: string): string {
  const clean = headerText(value);
  if (/^[\x20-\x7e]*$/u.test(clean) && !clean.includes("=?")) return clean;
  const words: string[] = [];
  let chunk = "";
  for (const char of clean) {
    if (Buffer.byteLength(chunk + char, "utf8") > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word, "utf8").toString("base64")}?=`).join("\r\n ");
}

/** "Name" <address>: plain names quoted, others as encoded words. */
function mailbox(email: string, name?: string | null): string {
  const display = name ? headerText(name) : "";
  if (!display) return `<${email}>`;
  if (/^[\x20-\x7e]*$/u.test(display) && !display.includes("=?")) return `"${display.replace(/["\\]/gu, "\\$&")}" <${email}>`;
  return `${encodeHeader(display)} <${email}>`;
}

/** The whole message, base64url encoded for the Gmail API. */
export function mimeMessage(from: { email: string; name?: string | null }, email: OutgoingEmail, date: Date = new Date()): string {
  const body = Buffer.from(email.text.replace(/\r?\n/gu, "\r\n"), "utf8")
    .toString("base64")
    .replace(/.{76}/gu, "$&\r\n");
  const domain = from.email.split("@")[1] ?? "dwello.local";
  const lines = [
    `From: ${mailbox(from.email, from.name)}`,
    `To: ${mailbox(email.to, email.toName)}`,
    `Subject: ${encodeHeader(email.subject)}`,
    `Date: ${date.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomBytes(12).toString("hex")}@${domain}>`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    body,
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}
