import type { ShopState } from '../types';
import { hashPin as hashPinPbkdf2, verifyPinFlexible } from './passwordHash.ts';

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function hashPin(pin: string): Promise<string> {
  return hashPinPbkdf2(pin);
}

export { verifyPinFlexible };

export function exportStateAsJson(state: ShopState): void {
  const sanitizedAccounts = (state.accounts ?? []).map((a) => ({
    ...a,
    passwordHash: '',
    pinHash: '',
  }));
  const payload = {
    schemaVersion: 2,
    exportedAt: Date.now(),
    source: 'MR_SHOP_WEB',
    data: {
      ...state,
      accounts: sanitizedAccounts,
    },
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `mr-shop-backup-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function safeFiniteNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

const MAX_BACKUP_JSON_BYTES = 25 * 1024 * 1024;

function parseJsonSafe(rawText: string): Record<string, unknown> {
  if (rawText.length > MAX_BACKUP_JSON_BYTES) {
    throw new Error('Backup file exceeds safe size limit (25 MB)');
  }
  return JSON.parse(rawText, (key, value) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return undefined;
    }
    return value;
  }) as Record<string, unknown>;
}

function sanitizeWebUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim();
  return /^https?:\/\//i.test(clean) ? clean : '';
}

export function parsePlainBackupJson(rawText: string): Partial<ShopState> {
  const parsed = parseJsonSafe(rawText);
  const root = (parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed) as Record<string, unknown>;

  const rawSaleItems = Array.isArray(root.saleItems)
    ? (root.saleItems as Array<Record<string, unknown>>)
    : [];
  const itemsBySaleUuid = new Map<string, ShopState['sales'][number]['items']>();
  for (const rawItem of rawSaleItems) {
    const saleUuid = typeof rawItem.saleUuid === 'string' ? rawItem.saleUuid : '';
    if (!saleUuid) continue;
    const list = itemsBySaleUuid.get(saleUuid) ?? [];
    list.push({
      uuid: typeof rawItem.uuid === 'string' && rawItem.uuid ? rawItem.uuid : `${saleUuid}_item_${list.length}`,
      saleUuid,
      productUuid: typeof rawItem.productUuid === 'string' ? rawItem.productUuid : '',
      productName: typeof rawItem.productName === 'string' ? rawItem.productName : 'Product',
      sku: typeof rawItem.sku === 'string' ? rawItem.sku : '',
      quantity: safeFiniteNumber(rawItem.quantity, 1),
      unitPrice: safeFiniteNumber(rawItem.unitPrice, 0),
      purchasePrice: safeFiniteNumber(rawItem.purchasePrice, 0),
      discount: safeFiniteNumber(rawItem.discount, 0),
      lineTotal: safeFiniteNumber(rawItem.lineTotal, 0),
      lineProfit: safeFiniteNumber(rawItem.lineProfit, 0),
      warrantyPeriod: typeof rawItem.warrantyPeriod === 'string' ? rawItem.warrantyPeriod : '',
      serialOrImei: typeof rawItem.serialOrImei === 'string' ? rawItem.serialOrImei : '',
      returnedQuantity: safeFiniteNumber(rawItem.returnedQuantity, 0),
    });
    itemsBySaleUuid.set(saleUuid, list);
  }

  const normalizedSales = Array.isArray(root.sales)
    ? (root.sales as Array<Record<string, unknown>>).map((rawSale) => {
        const saleUuid = typeof rawSale.uuid === 'string' ? rawSale.uuid : '';
        const attachedItems = Array.isArray(rawSale.items)
          ? (rawSale.items as ShopState['sales'][number]['items'])
          : (itemsBySaleUuid.get(saleUuid) ?? []);
        return {
          ...(rawSale as unknown as ShopState['sales'][number]),
          subtotal: safeFiniteNumber(rawSale.subtotal, 0),
          discountAmount: safeFiniteNumber(rawSale.discountAmount, 0),
          grandTotal: safeFiniteNumber(rawSale.grandTotal, 0),
          paidAmount: safeFiniteNumber(rawSale.paidAmount, 0),
          dueAmount: safeFiniteNumber(rawSale.dueAmount, 0),
          totalPurchaseCost: safeFiniteNumber(rawSale.totalPurchaseCost, 0),
          grossProfit: safeFiniteNumber(rawSale.grossProfit, 0),
          items: attachedItems,
        };
      })
    : undefined;

  const rawCashBook = Array.isArray(root.cashBook)
    ? root.cashBook
    : Array.isArray(root.cashBookEntries)
      ? root.cashBookEntries
      : undefined;

  const normalizedTallyEntries = Array.isArray(root.tallyEntries)
    ? (root.tallyEntries as ShopState['tallyEntries']).map((e) => ({
        ...e,
        amount: safeFiniteNumber(e.amount, 0),
      }))
    : undefined;

  const normalizedTallyPersons = Array.isArray(root.tallyPersons)
    ? (root.tallyPersons as ShopState['tallyPersons']).map((p) => {
        const personEntries = normalizedTallyEntries
          ? normalizedTallyEntries.filter((e) => e.personUuid === p.uuid)
          : [];
        const totalGiven =
          personEntries.length > 0
            ? personEntries.filter((e) => e.entryType === 'GIVEN').reduce((s, e) => s + e.amount, 0)
            : safeFiniteNumber(p.totalGiven, 0);
        const totalReceived =
          personEntries.length > 0
            ? personEntries.filter((e) => e.entryType === 'RECEIVED').reduce((s, e) => s + e.amount, 0)
            : safeFiniteNumber(p.totalReceived, 0);
        const maxDate =
          personEntries.length > 0
            ? personEntries.reduce((m, e) => Math.max(m, safeFiniteNumber(e.entryDate, 0)), 0)
            : safeFiniteNumber(p.lastEntryAt, 0);
        return {
          ...p,
          phone: p.phone ?? '',
          address: p.address ?? '',
          photoData: p.photoData ?? '',
          notes: p.notes ?? '',
          totalGiven,
          totalReceived,
          netBalance: totalGiven - totalReceived,
          lastEntryAt: maxDate > 0 ? maxDate : safeFiniteNumber(p.lastEntryAt, 0),
        };
      })
    : undefined;

  return {
    products: Array.isArray(root.products) ? (root.products as ShopState['products']) : undefined,
    customers: Array.isArray(root.customers) ? (root.customers as ShopState['customers']) : undefined,
    suppliers: Array.isArray(root.suppliers) ? (root.suppliers as ShopState['suppliers']) : undefined,
    sales: normalizedSales,
    payments: Array.isArray(root.payments) ? (root.payments as ShopState['payments']) : undefined,
    expenses: Array.isArray(root.expenses) ? (root.expenses as ShopState['expenses']) : undefined,
    stockMovements: Array.isArray(root.stockMovements)
      ? (root.stockMovements as ShopState['stockMovements'])
      : undefined,
    cashBook: rawCashBook as ShopState['cashBook'] | undefined,
    tallyPersons: normalizedTallyPersons,
    tallyEntries: normalizedTallyEntries,
    settings:
      root.settings && typeof root.settings === 'object'
        ? (() => {
            const s = root.settings as Record<string, unknown>;
            const safeRasterLogo = /^data:image\/(png|jpe?g|webp|gif);base64,/i;
            const logoRaw =
              typeof s.shopLogoData === 'string' && safeRasterLogo.test(s.shopLogoData)
                ? s.shopLogoData
                : typeof s.shopLogoUri === 'string' && safeRasterLogo.test(s.shopLogoUri)
                  ? s.shopLogoUri
                  : '';
            return {
              shopName: typeof s.shopName === 'string' ? s.shopName : 'MR Shop Electronics',
              shopNameBn: typeof s.shopNameBn === 'string' ? s.shopNameBn : '',
              shopPhone: typeof s.shopPhone === 'string' ? s.shopPhone : '',
              shopPhoneBn: typeof s.shopPhoneBn === 'string' ? s.shopPhoneBn : '',
              shopAddress: typeof s.shopAddress === 'string' ? s.shopAddress : '',
              shopAddressBn: typeof s.shopAddressBn === 'string' ? s.shopAddressBn : '',
              shopLogoData: logoRaw,
              facebookPageUrl: sanitizeWebUrl(s.facebookPageUrl),
              invoiceLanguage: s.invoiceLanguage === 'en' ? 'en' : 'bn',
              settingsUpdatedAt: safeFiniteNumber(s.settingsUpdatedAt, 0),
              language: s.language === 'en' ? 'en' : 'bn',
              appsScriptUrl: '',
              spreadsheetId: '',
              pinEnabled: false,
              pinHash: '',
              operatorName: 'Admin',
              lastCloudSyncAt: 0,
              defaultMinStockThreshold: safeFiniteNumber(s.defaultMinStockThreshold, 5),
              useGlobalMinStockThreshold: Boolean(s.useGlobalMinStockThreshold),
              notifyLowStock: s.notifyLowStock !== false,
              dismissedLowStockSignature: '',
              shopOwnerUid: '',
              shopOwnerEmail: '',
              shopCode: '',
              cloudMemberRole: '',
              cloudDeviceStatus: 'ACTIVE',
              cloudAccessDocId: '',
              cloudDeviceName: '',
              firebaseConnectedUid: '',
              firebaseConnectedEmail: '',
            };
          })()
        : undefined,
  };
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Supports decrypting Android MRSHOP_ENC_V2 backups using an exported MRSHOP_KEY_V1 recovery key.
 */
export async function decryptAndroidBackupEnvelope(
  rawText: string,
  recoveryKeyInput: string
): Promise<Partial<ShopState>> {
  const env = parseJsonSafe(rawText) as {
    format?: string;
    iv?: string;
    ciphertext?: string;
  };
  if (env.format !== 'MRSHOP_ENC_V2' || !env.iv || !env.ciphertext) {
    throw new Error('Not a valid MRSHOP_ENC_V2 encrypted backup envelope');
  }
  const cleanKeyB64 = recoveryKeyInput.replace('MRSHOP_KEY_V1:', '').trim();
  const keyBytes = decodeBase64(cleanKeyB64);
  const rawKeyBuffer = new Uint8Array(keyBytes.byteLength);
  rawKeyBuffer.set(keyBytes);
  const cryptoKey = await crypto.subtle.importKey('raw', rawKeyBuffer.buffer, 'AES-GCM', false, ['decrypt']);

  const ivBytes = decodeBase64(env.iv);
  const cipherBytes = decodeBase64(env.ciphertext);
  const ivCopy = new Uint8Array(ivBytes.byteLength);
  ivCopy.set(ivBytes);
  const cipherCopy = new Uint8Array(cipherBytes.byteLength);
  cipherCopy.set(cipherBytes);

  const plainBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: ivCopy },
    cryptoKey,
    cipherCopy.buffer
  );
  const plainText = new TextDecoder().decode(plainBuffer);
  return parsePlainBackupJson(plainText);
}
