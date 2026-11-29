export const API: string =
  (import.meta as any).env?.VITE_API_URL ?? "http://localhost:3000";

export async function api(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<{ status: number; data: any }> {
  const method = options.method ?? "GET";
  const res = await fetch(API + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(options.body ?? {}),
  });
  return { status: res.status, data: await res.json() };
}