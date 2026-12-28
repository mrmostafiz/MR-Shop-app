import type { SyncQueueEvent } from '../types';

export interface PingResult {
  success: boolean;
  message: string;
  spreadsheetName?: string;
}

export function formatSheetsHttpError(status: number, bodyText: string): string {
  if (status === 401 || status === 403) {
    return `Google Sheets HTTP ${status} — Apps Script Deploy-এ 'Who has access: Anyone' সেট করুন`;
  }
  const trimmed = bodyText.trimStart();
  if (/^<!doctype|^<html/i.test(trimmed)) {
    return `Google Sheets HTTP ${status || 401} — Apps Script 'Who has access: Anyone' চেক করুন`;
  }
  return `Google Sheets HTTP ${status}`;
}

function validateAppsScriptUrl(webAppUrl: string): string | null {
  const cleanUrl = webAppUrl.trim();
  if (!cleanUrl || !cleanUrl.toLowerCase().startsWith('https://')) {
    return 'Invalid Apps Script HTTPS URL';
  }
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return 'Invalid Apps Script HTTPS URL';
  }
  if (parsed.username || parsed.password) {
    return 'Credentials are not allowed in Apps Script URL';
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host === '0.0.0.0' || host === '::1' || host === '[::1]') {
    return 'Invalid Apps Script host';
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const isPrivate =
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168);
    if (isPrivate) {
      return 'Private network URLs are not allowed for Apps Script';
    }
  }
  if (/\/dev(\?|$)/.test(cleanUrl)) {
    return 'Use deployed /exec URL instead of /dev';
  }
  return null;
}

export async function pingAppsScript(webAppUrl: string, spreadsheetId: string): Promise<PingResult> {
  const cleanUrl = webAppUrl.trim();
  const validationError = validateAppsScriptUrl(cleanUrl);
  if (validationError) {
    return { success: false, message: validationError };
  }
  try {
    const res = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'ping', spreadsheetId: spreadsheetId.trim() }),
    });
    const text = await res.text();
    if (!res.ok) {
      return { success: false, message: formatSheetsHttpError(res.status, text) };
    }
    let json: { ok?: boolean; message?: string; spreadsheetName?: string; error?: string };
    try {
      json = JSON.parse(text);
    } catch {
      return { success: false, message: formatSheetsHttpError(res.status, text) };
    }
    if (json.ok) {
      return {
        success: true,
        message: json.message || 'Connected',
        spreadsheetName: json.spreadsheetName || '',
      };
    }
    return { success: false, message: json.error || 'Apps Script returned an error' };
  } catch (err) {
    return {
      success: false,
      message: err instanceof Error ? err.message : 'Network/CORS error connecting to Apps Script',
    };
  }
}

export async function syncBatchToAppsScript(
  webAppUrl: string,
  spreadsheetId: string,
  events: SyncQueueEvent[]
): Promise<{ success: boolean; acceptedUuids: string[]; error?: string }> {
  if (events.length === 0) return { success: true, acceptedUuids: [] };
  const cleanUrl = webAppUrl.trim();
  const validationError = validateAppsScriptUrl(cleanUrl);
  if (validationError) {
    return { success: false, acceptedUuids: [], error: validationError };
  }

  try {
    const payload = {
      action: 'syncBatch',
      spreadsheetId: spreadsheetId.trim(),
      events: events.map((ev) => ({
        eventUuid: ev.eventUuid,
        entityType: ev.entityType,
        entityUuid: ev.entityUuid,
        operation: ev.operation,
        payload: safeJsonParse(ev.payloadJson),
        userId: ev.userId,
        createdAt: ev.createdAt,
        updatedAt: ev.updatedAt,
      })),
    };
    const res = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    if (!res.ok) {
      return {
        success: false,
        acceptedUuids: [],
        error: formatSheetsHttpError(res.status, text),
      };
    }
    let json: { ok?: boolean; acceptedUuids?: string[]; error?: string };
    try {
      json = JSON.parse(text);
    } catch {
      return {
        success: false,
        acceptedUuids: [],
        error: formatSheetsHttpError(res.status, text),
      };
    }
    if (!json.ok) {
      return { success: false, acceptedUuids: [], error: json.error || 'Sync rejected by Apps Script' };
    }
    return {
      success: true,
      acceptedUuids: json.acceptedUuids || events.map((e) => e.eventUuid),
    };
  } catch (err) {
    return {
      success: false,
      acceptedUuids: [],
      error: err instanceof Error ? err.message : 'Connection failed',
    };
  }
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
