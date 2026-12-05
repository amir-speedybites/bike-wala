// Bike Wala — Owner PIN auth (standalone deploy).
//
// Speedy Bites deploy/server/owner-auth.ts ka 1:1 pattern, sirf cookie
// naam alag hai (bw_owner) taake dono apps aik hi browser mein hon to
// bhi cookies takraayein nahi.
//
// Simple PIN gate: Owner PIN sirf OWNER_PIN env var se aata hai — code
// mein koi default PIN nahi hai. PIN milne par server aik random token
// issue karta hai jo HttpOnly cookie (bw_owner, 7 din) mein lagta hai;
// Owner wali actions sirf us cookie ke saath chalti hain. Token sirf
// server ki memory mein rehta hai — restart par dobara PIN dena parta hai.
//
// Ye bank-grade security nahi hai — test deployment ke liye kaafi hai. PIN
// mazboot rakhein (4-6 hindse, aasan sequence nahi), aur OWNER_PIN kabhi
// git/repo mein commit na karein.

import { randomUUID } from "node:crypto";

const COOKIE_NAME = "bw_owner";
const COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 din
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000; // 5 minute

const validTokens = new Set<string>();
const failedAttempts = new Map<string, { count: number; lockedUntil: number }>();

export function isPinConfigured(): boolean {
  return Boolean(process.env.OWNER_PIN);
}

export function checkPin(pin: string): boolean {
  const configured = process.env.OWNER_PIN ?? "";
  if (!configured) return false;
  return pin === configured;
}

export function issueOwnerToken(): string {
  const token = randomUUID();
  validTokens.add(token);
  return token;
}

export function isOwnerToken(token: string | null | undefined): boolean {
  return typeof token === "string" && token.length > 0 && validTokens.has(token);
}

export function parseOwnerToken(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE_NAME) return decodeURIComponent(rest.join("="));
  }
  return null;
}

export function ownerCookieHeader(token: string): string {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_SECONDS}`;
}

/** Brute-force rok: aik IP se 5 ghalat PIN ke baad 5 minute lock. */
export function pinAttemptAllowed(ip: string): boolean {
  const rec = failedAttempts.get(ip);
  if (!rec) return true;
  if (rec.lockedUntil > Date.now()) return false;
  if (rec.count >= MAX_FAILED_ATTEMPTS && Date.now() >= rec.lockedUntil) {
    failedAttempts.delete(ip);
  }
  return true;
}

export function recordPinFailure(ip: string): void {
  const rec = failedAttempts.get(ip) ?? { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= MAX_FAILED_ATTEMPTS) rec.lockedUntil = Date.now() + LOCKOUT_MS;
  failedAttempts.set(ip, rec);
}

export function recordPinSuccess(ip: string): void {
  failedAttempts.delete(ip);
}
