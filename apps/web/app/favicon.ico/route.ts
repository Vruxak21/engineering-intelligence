const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="14" fill="#182132"/><path d="M19 14h18l11 11v25a3 3 0 0 1-3 3H19a3 3 0 0 1-3-3V17a3 3 0 0 1 3-3Z" stroke="#E2E8F0" stroke-width="3.2" stroke-linejoin="round"/><path d="M37 14v11h11" stroke="#94A3B8" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M27 25v18M27 33c0-3 3.5-5 8.5-5H37" stroke="#6C8EFF" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="27" cy="24" r="3.4" fill="#6C8EFF"/><circle cx="27" cy="43" r="3.4" fill="#E2E8F0"/><circle cx="38.5" cy="28" r="3.4" fill="#6C8EFF"/></svg>`;

export function GET() {
  return new Response(icon, {
    headers: {
      "content-type": "image/svg+xml",
      "cache-control": "public, max-age=0",
    },
  });
}
