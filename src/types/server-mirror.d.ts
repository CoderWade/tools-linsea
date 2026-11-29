// Type declarations for the server-side mirror module.
//
// server/mirror.mjs is plain Node ESM: it runs inside the container and is not
// part of the Vite bundle. The unit tests import it directly, so TypeScript
// needs a shape for it. The pattern matches the module specifier as written by
// the importer (src/lib/__tests__/ + ../../../server/mirror.mjs).

declare module "*/server/mirror.mjs" {
  export const MIRROR_FEEDS: Record<string, string>;
  export function ratesFromMirror(payload: unknown): Record<string, number>;
  export function fetchMirrorFeed(
    feed: "visa" | "mastercard" | "unionpay" | "jcb",
  ): Promise<{ date: string; rates: Record<string, number>; count: number; ageDays: number }>;
  export function beijingDay(date?: Date): string;
  export function daysBetween(from: string, to: string): number;
}
