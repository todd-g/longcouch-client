/*
 * Who's here, for the dojo's admin-only routes (Jev in production):
 * the signed-in account's Clerk session bearer, the one credential the admin
 * API checks (next-app/lib/admin/auth.ts). Clerk loads only where the server
 * hands over <meta name="n65-clerk"> (sign-in configured), from the instance's
 * Frontend API host the page's CSP allows, the way web/static/lc-account.js
 * does. No sign-in configured (local dev): no bearer, and the routes that
 * need one simply answer no.
 */

interface ClerkSession {
  getToken(): Promise<string | null>;
}
interface ClerkLike {
  load(options?: { telemetry?: boolean }): Promise<void>;
  session?: ClerkSession | null;
}

declare global {
  interface Window {
    Clerk?: ClerkLike;
  }
}

const CLERK_JS = 'npm/@clerk/clerk-js@6/dist/clerk.browser.js';
const WAIT_MS = 8000;

const meta = (): HTMLMetaElement | null => document.querySelector<HTMLMetaElement>('meta[name="n65-clerk"]');

/** Sign-in is configured on this server. */
export const signInConfigured = (): boolean => !!meta()?.dataset.frontendApi;

let loading: Promise<ClerkLike | null> | null = null;

function loadClerk(): Promise<ClerkLike | null> {
  const tag = meta();
  const host = tag?.dataset.frontendApi;
  if (!tag || !host) return Promise.resolve(null);
  loading ||= new Promise<ClerkLike | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), WAIT_MS);
    const done = (clerk: ClerkLike | null): void => {
      clearTimeout(timer);
      resolve(clerk);
    };
    const script = document.createElement('script');
    script.src = `https://${host}/${CLERK_JS}`;
    script.crossOrigin = 'anonymous';
    script.async = true;
    script.dataset.clerkPublishableKey = tag.content;
    script.onerror = () => done(null);
    script.onload = () => {
      const clerk = window.Clerk;
      if (!clerk) return done(null);
      // Dev instances report to clerk-telemetry.com, which the CSP doesn't allow.
      clerk.load({ telemetry: false }).then(
        () => done(clerk),
        () => done(null),
      );
    };
    document.head.append(script);
  });
  return loading;
}

/** The signed-in session's bearer (Clerk caches and renews it), or null. */
export async function bearer(): Promise<string | null> {
  try {
    return (await (await loadClerk())?.session?.getToken()) ?? null;
  } catch {
    return null;
  }
}

export async function authHeaders(): Promise<Record<string, string>> {
  const token = await bearer();
  return token ? { Authorization: `Bearer ${token}` } : {};
}
