const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#171717"/><path d="M20 16h24v8H28v24h-8V16zm16 16h8v16h-8V32z" fill="#ffffff"/></svg>`;

export function GET() {
  return new Response(icon, {
    headers: {
      "content-type": "image/svg+xml",
      "cache-control": "public, max-age=0",
    },
  });
}
