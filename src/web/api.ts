export class OfflineError extends Error {
  constructor() {
    super('offline');
  }
}

export interface Me {
  user: { id: number; name: string };
  householdTz: string;
}

/** JSON fetch. A network failure becomes OfflineError so the UI can say "changes not saved". */
export async function api<T>(
  path: string,
  body?: unknown,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = body === undefined ? 'GET' : 'POST',
): Promise<{ status: number; data: T }> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new OfflineError();
  }
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}
