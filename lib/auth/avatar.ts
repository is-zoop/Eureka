export function safeAvatarUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value || value.length > 512_000) return null;
  if (/^https?:\/\//i.test(value)) return value;
  return /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(value) ? value : null;
}
