export const BASE = import.meta.env.BASE_URL; // "/quest/"

export interface Player {
  id: number;
  username: string;
}

export interface ApiResult<T> {
  status: number;
  /** Parsed JSON body, or null when the server could not be reached or sent no JSON. */
  data: (T & { error?: string; message?: string; field?: string }) | null;
}

/** status 0 means the request never reached the server. */
export async function api<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${BASE}api/${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data: ApiResult<T>['data'] = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data };
  } catch {
    return { status: 0, data: null };
  }
}

export const OFFLINE_MESSAGE = 'Could not reach Quest. Check your connection and try again.';
