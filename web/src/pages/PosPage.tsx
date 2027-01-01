import { Suspense, lazy, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Languages,
  Minus,
  Plus,
  Printer,
  ScanBarcode,
  Trash2,
  X,
} from 'lucide-react';
import { InvoiceModal } from '../components/InvoiceModal';
import {
  formatDateTime,
  localizeDigits,
  localizeInvoiceCustomerName,
  localizePaymentMethod,
  resolveShopDisplayInfo,
  type WebStrings,
} from '../i18n/strings';
import type { LanguageCode, Product, Sale, ShopAccount, ShopState } from '../types';
import { attachHardwareBarcodeScanner, queryHidScannerSupport } from '../utils/hardwareScanner';
import { getDefaultWebDeviceName, getWebAppVersion } from '../sync/cloudAccessHelpers';
import { isProductBelowThreshold } from '../utils/inventoryAlerts';
import { hasPermission } from '../utils/rolePermissions';
import {
  findProductByScan,
  findProductByScanCandidates,
  normalizeBarcodeInput,
} from '../utils/barcodeMatch';

const LazyBarcodeScannerModal = lazy(() =>
  import('../components/BarcodeScannerModal').then((m) => ({ default: m.BarcodeScannerModal }))
);

interface CartLine {
  product: Product;
  quantity: number;
  unitPrice: number;
}

interface HeldBill {
  id: string;
  slot: number;
  heldAt: number;
  wholesaleMode: boolean;
  customerUuid: string;
  walkInName: string;
  discountInput: string;
  paidInput: string;
  paymentMethod: string;
  customMethod: string;
  notes: string;
  items: Array<{ productUuid: string; quantity: number; unitPrice: number }>;
}

const HELD_BILLS_STORAGE_KEY = 'mr_shop_pos_held_bills_v1';
const PAYMENT_METHODS = ['CASH', 'BKASH', 'NAGAD', 'ROCKET', 'BANK', 'CARD', 'CUSTOM'] as const;

function formatDecimal(amount: number, lang: LanguageCode): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = safe.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return lang === 'bn' ? localizeDigits(formatted, 'bn') : formatted;
}

function loadHeldBills(): HeldBill[] {
  try {
    const raw = window.localStorage.getItem(HELD_BILLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (b): b is HeldBill =>
          Boolean(
            b &&
              typeof b === 'object' &&
              typeof (b as HeldBill).id === 'string' &&
              Array.isArray((b as HeldBill).items)
          )
      )
      .map((b, idx) => ({
        ...b,
        slot: typeof b.slot === 'number' && Number.isFinite(b.slot) ? b.slot : idx + 1,
      }))
      .slice(0, 10);
  } catch {
    return [];
  }
}

function persistHeldBills(bills: HeldBill[]) {
  try {
    window.localStorage.setItem(HELD_BILLS_STORAGE_KEY, JSON.stringify(bills.slice(0, 10)));
  } catch {
    // Ignore storage quota errors
  }
}

interface Props {
  state: ShopState;
  currentAccount: ShopAccount | null;
  t: WebStrings;
  onSetInvoiceLanguage: (lang: LanguageCode) => void;
  onCompleteSale: (params: {
    cart: CartLine[];
    customerUuid: string;
    walkInCustomerName?: string;
    discountAmount: number;
    paidAmount: number;
    paymentMethod: string;
    customPaymentMethod: string;
    notes: string;
  }) => Sale | null;
  onExit?: () => void;
}

export function PosPage({
  state,
  currentAccount,
  t,
  onSetInvoiceLanguage,
  onCompleteSale,
  onExit,
}: Props) {
  const lang: LanguageCode = state.settings.language;
  const isBn = lang === 'bn';
  const canCreateSales = hasPermission(currentAccount, 'CREATE_SALES');
  const canViewAllSales = hasPermission(currentAccount, 'VIEW_ALL_SALES');

  const shopDisplay = resolveShopDisplayInfo(state.settings, lang);
  const appVersion = useMemo(() => getWebAppVersion().replace(/-(web|desktop)$/i, ''), []);
  const terminalLabel = useMemo(() => getDefaultWebDeviceName(), []);
  const hasLogo = Boolean(
    state.settings.shopLogoData &&
      /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(state.settings.shopLogoData)
  );

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const barcodeInputRef = useRef<HTMLInputElement | null>(null);

  const [wholesaleMode, setWholesaleMode] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const cartRef = useRef<CartLine[]>(cart);
  cartRef.current = cart;
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});
  const [customerUuid, setCustomerUuid] = useState('');
  const [walkInName, setWalkInName] = useState('');
  const [discountInput, setDiscountInput] = useState('0');
  const [paidInput, setPaidInput] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [customMethod, setCustomMethod] = useState('');
  const [notes, setNotes] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [cartBanner, setCartBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastAddedUuid, setLastAddedUuid] = useState<string | null>(null);
  const [activeInvoice, setActiveInvoice] = useState<Sale | null>(null);
  const [reprintModalOpen, setReprintModalOpen] = useState(false);
  const [hidDeviceNames, setHidDeviceNames] = useState<string[]>([]);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [heldBills, setHeldBills] = useState<HeldBill[]>(() => loadHeldBills());
  const [selectedHeldId, setSelectedHeldId] = useState<string>('');
  const scanCallbackRef = useRef<(codes: string[], keepOpen?: boolean) => void>(() => undefined);

  useEffect(() => {
    persistHeldBills(heldBills);
    if (heldBills.length === 0) {
      setSelectedHeldId('');
    } else if (!heldBills.some((b) => b.id === selectedHeldId)) {
      setSelectedHeldId(heldBills[0].id);
    }
  }, [heldBills, selectedHeldId]);

  useEffect(() => {
    if (!lastAddedUuid) return;
    const id = window.setTimeout(() => setLastAddedUuid(null), 1600);
    return () => window.clearTimeout(id);
  }, [lastAddedUuid, cart]);

  useEffect(() => {
    if (!cartBanner) return;
    const id = window.setTimeout(() => setCartBanner(null), 2600);
    return () => window.clearTimeout(id);
  }, [cartBanner]);

  useEffect(() => {
    if (!confirmVoid) return;
    const id = window.setTimeout(() => setConfirmVoid(false), 3200);
    return () => window.clearTimeout(id);
  }, [confirmVoid]);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      const target = e.target as Node;
      if (searchWrapRef.current && !searchWrapRef.current.contains(target)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  useEffect(() => {
    let active = true;
    void queryHidScannerSupport().then((info) => {
      if (active && info.deviceNames.length > 0) {
        setHidDeviceNames(info.deviceNames);
      }
    });
    const cleanup = attachHardwareBarcodeScanner({
      enabled: canCreateSales && !scannerOpen && !reprintModalOpen && !activeInvoice,
      onBarcode: (code) => {
        scanCallbackRef.current([code], true);
      },
    });
    return () => {
      active = false;
      cleanup();
    };
  }, [canCreateSales, scannerOpen, reprintModalOpen, activeInvoice]);

  const savedCustomers = useMemo(
    () => state.customers.filter((c) => !c.isDefault),
    [state.customers]
  );

  // Suggestions appear only when user types in Item Code/Barcode input
  const searchSuggestions = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) return [];
    return state.products
      .filter((p) => {
        if (p.status !== 'ACTIVE') return false;
        return (
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q) ||
          p.brand.toLowerCase().includes(q)
        );
      })
      .slice(0, 12);
  }, [state.products, deferredSearch]);

  useEffect(() => {
    setActiveSuggestionIdx(0);
  }, [deferredSearch]);

  const effectiveSavedCustomerUuid = useMemo(() => {
    if (customerUuid && savedCustomers.some((c) => c.uuid === customerUuid)) {
      return customerUuid;
    }
    return '';
  }, [customerUuid, savedCustomers]);

  const selectedCustomerObj = useMemo(
    () => savedCustomers.find((c) => c.uuid === effectiveSavedCustomerUuid) ?? null,
    [savedCustomers, effectiveSavedCustomerUuid]
  );

  const totalUnits = cart.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = cart.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const rawDiscount = Number(discountInput);
  const discount = Math.max(0, Math.min(subtotal, Number.isFinite(rawDiscount) ? rawDiscount : 0));
  const grandTotal = Math.max(0, subtotal - discount);
  const rawPaid = Number(paidInput);
  const cashReceived =
    paidInput === '' ? grandTotal : Math.max(0, Number.isFinite(rawPaid) ? rawPaid : 0);
  const paidAmount = Math.min(grandTotal, cashReceived);
  const dueAmount = Math.max(0, grandTotal - paidAmount);
  const changeAmount = Math.max(0, cashReceived - grandTotal);

  const visibleSales = useMemo(() => {
    if (canViewAllSales || !currentAccount) return state.sales.slice(0, 25);
    const idCandidates = new Set(
      [currentAccount.fullName, currentAccount.username, state.settings.operatorName]
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean)
    );
    return state.sales
      .filter((s) => idCandidates.has((s.userId || '').trim().toLowerCase()))
      .slice(0, 25);
  }, [state.sales, canViewAllSales, currentAccount, state.settings.operatorName]);

  const lastSale = visibleSales[0] ?? null;

  function addToCartChecked(prod: Product): { ok: boolean; text: string } {
    if (!canCreateSales) {
      const fb = { ok: false, text: t.permissionRestrictedNotice };
      setCartBanner(fb);
      return fb;
    }
    if (prod.currentStock <= 0) {
      const fb = { ok: false, text: `${t.outOfStockMsg}: ${prod.name}` };
      setCartBanner(fb);
      return fb;
    }
    const currentCart = cartRef.current;
    const existing = currentCart.find((i) => i.product.uuid === prod.uuid);
    if (existing && existing.quantity >= prod.currentStock) {
      const fb = {
        ok: false,
        text: `${t.stockLimitReachedMsg}: ${prod.name} (${prod.currentStock})`,
      };
      setCartBanner(fb);
      return fb;
    }
    const nextQty = (existing?.quantity ?? 0) + 1;
    const price = wholesaleMode && prod.wholesalePrice > 0 ? prod.wholesalePrice : prod.sellingPrice;
    const updatedCart = existing
      ? currentCart.map((i) =>
          i.product.uuid === prod.uuid ? { ...i, product: prod, unitPrice: price, quantity: nextQty } : i
        )
      : [...currentCart, { product: prod, quantity: 1, unitPrice: price }];
    cartRef.current = updatedCart;
    setCart(updatedCart);
    setQtyDrafts((prev) => {
      if (!(prod.uuid in prev)) return prev;
      const next = { ...prev };
      delete next[prod.uuid];
      return next;
    });
    setLastAddedUuid(prod.uuid);
    setConfirmVoid(false);
    const fb = {
      ok: true,
      text: `${t.addedToCartPrefix}: ${prod.name} (×${localizeDigits(nextQty, lang)})`,
    };
    setCartBanner(fb);
    return fb;
  }

  function selectProductFromSearch(prod: Product) {
    addToCartChecked(prod);
    setSearch('');
    setDropdownOpen(false);
    barcodeInputRef.current?.focus();
  }

  function setCartQuantity(
    productUuid: string,
    targetQty: number,
    maxStock: number
  ): { applied: number; clamped: boolean } {
    const safeMax = Math.max(1, maxStock);
    const truncated = Math.trunc(targetQty);
    const clamped = truncated > safeMax;
    const applied = Math.max(1, Math.min(safeMax, truncated));
    setCart((prev) => {
      const next = prev.map((i) => (i.product.uuid === productUuid ? { ...i, quantity: applied } : i));
      cartRef.current = next;
      return next;
    });
    return { applied, clamped };
  }

  function handleBarcodeMatchCandidates(codes: string[], keepOpen = false) {
    const match = findProductByScanCandidates(state.products, codes, true);
    if (match) {
      const feedback = addToCartChecked(match);
      setScanFeedback(feedback);
      setSearch('');
      setDropdownOpen(false);
    } else {
      const cleanCode = normalizeBarcodeInput(codes[0] ?? '');
      const feedback = { ok: false, text: `${t.productNotFoundMsg}: ${cleanCode}` };
      setScanFeedback(feedback);
      setCartBanner(feedback);
      if (!keepOpen) {
        setSearch(cleanCode);
        setDropdownOpen(true);
      }
    }
    if (!keepOpen) {
      setScannerOpen(false);
    }
  }
  scanCallbackRef.current = handleBarcodeMatchCandidates;

  function resetCurrentBill() {
    cartRef.current = [];
    setCart([]);
    setQtyDrafts({});
    setCustomerUuid('');
    setWalkInName('');
    setDiscountInput('0');
    setPaidInput('');
    setNotes('');
    setCustomMethod('');
    setConfirmVoid(false);
  }

  function handleVoidBill() {
    if (cart.length === 0) return;
    if (!confirmVoid) {
      setConfirmVoid(true);
      return;
    }
    resetCurrentBill();
    setCartBanner({
      ok: true,
      text: isBn ? 'বর্তমান বিল বাতিল করা হয়েছে।' : 'Current invoice voided.',
    });
    barcodeInputRef.current?.focus();
  }

  function handleHoldBill() {
    if (cart.length === 0) return;
    const nextSlot = heldBills.reduce((m, b) => Math.max(m, b.slot), 0) + 1;
    const newBill: HeldBill = {
      id: `hold-${Date.now()}`,
      slot: nextSlot,
      heldAt: Date.now(),
      wholesaleMode,
      customerUuid: effectiveSavedCustomerUuid,
      walkInName,
      discountInput,
      paidInput,
      paymentMethod,
      customMethod,
      notes,
      items: cart.map((line) => ({
        productUuid: line.product.uuid,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
      })),
    };
    setHeldBills((prev) => [newBill, ...prev].slice(0, 10));
    setSelectedHeldId(newBill.id);
    resetCurrentBill();
    setCartBanner({
      ok: true,
      text: isBn
        ? `বিল #${localizeDigits(nextSlot, lang)} হোল্ড করা হয়েছে।`
        : `Invoice #${nextSlot} placed on hold.`,
    });
  }

  function handleRecallSelected() {
    const bill = heldBills.find((b) => b.id === selectedHeldId) ?? heldBills[0];
    if (!bill) return;
    const productMap = new Map(state.products.map((p) => [p.uuid, p]));
    const restored: CartLine[] = [];
    let skipped = 0;
    for (const item of bill.items) {
      const prod = productMap.get(item.productUuid);
      if (!prod || prod.status !== 'ACTIVE' || prod.currentStock <= 0) {
        skipped += 1;
        continue;
      }
      restored.push({
        product: prod,
        quantity: Math.max(1, Math.min(prod.currentStock, item.quantity)),
        unitPrice: item.unitPrice,
      });
    }
    cartRef.current = restored;
    setCart(restored);
    setQtyDrafts({});
    setWholesaleMode(bill.wholesaleMode);
    setCustomerUuid(bill.customerUuid);
    setWalkInName(bill.walkInName);
    setDiscountInput(bill.discountInput);
    setPaidInput(bill.paidInput);
    setPaymentMethod(bill.paymentMethod);
    setCustomMethod(bill.customMethod);
    setNotes(bill.notes);
    setHeldBills((prev) => prev.filter((b) => b.id !== bill.id));
    setCartBanner({
      ok: restored.length > 0,
      text:
        skipped > 0
          ? isBn
            ? `হোল্ড বিল ফেরত আনা হয়েছে (${localizeDigits(skipped, lang)}টি পণ্য স্টকে নেই)।`
            : `Held invoice recalled (${skipped} item(s) unavailable).`
          : isBn
            ? `বিল #${localizeDigits(bill.slot, lang)} ফেরত আনা হয়েছে।`
            : `Invoice #${bill.slot} recalled.`,
    });
    barcodeInputRef.current?.focus();
  }

  function handleCheckout() {
    if (!canCreateSales || cart.length === 0) return;
    const sale = onCompleteSale({
      cart,
      customerUuid: effectiveSavedCustomerUuid,
      walkInCustomerName: effectiveSavedCustomerUuid ? undefined : walkInName,
      discountAmount: discount,
      paidAmount,
      paymentMethod,
      customPaymentMethod: paymentMethod === 'CUSTOM' ? customMethod : '',
      notes,
    });
    if (sale) {
      resetCurrentBill();
      setActiveInvoice(sale);
    }
  }

  // Keep enough blank ruled lines inside the table for the authentic register sheet look
  const fillerRowsCount = Math.max(0, 8 - cart.length);

  return (
    <div className="space-y-2">
      {!canCreateSales && (
        <div className="border border-amber-400 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
          {t.permissionRestrictedNotice}
        </div>
      )}

      {/* Classic Desktop Supermarket POS Frame — Exact Screenshot 9 Layout */}
      <div className="overflow-visible border border-[#8A8E96] bg-[#DBDDDF] shadow-md">
        {/* TOP FULL-WIDTH METALLIC HEADER BAR */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#7F838B] bg-gradient-to-b from-[#D2D4D8] via-[#C6C8CD] to-[#B7BAC0] px-2.5 py-1.5 text-[#1A1D24]">
          {/* Left Logo / Brand Block */}
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-11 min-w-[78px] shrink-0 items-center justify-center overflow-hidden border border-[#7F838B] bg-[#C62828] px-2 shadow-inner">
              {hasLogo ? (
                <img
                  src={state.settings.shopLogoData}
                  alt={shopDisplay.name}
                  className="max-h-9 max-w-[72px] bg-white/95 object-contain p-0.5"
                />
              ) : (
                <span className="text-center text-sm font-black tracking-tight text-white">
                  MR<span className="text-[#FFE066]">SHOP</span>
                </span>
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold leading-tight text-[#1A1D24] sm:text-base">
                {isBn ? 'দোকান' : 'Outlet'} : {shopDisplay.name}
              </p>
              <p className="text-[10px] font-semibold text-[#3B3F47]">
                {isBn ? 'ভার্সন' : 'Version'} : {localizeDigits(appVersion, lang)}
                {wholesaleMode && (
                  <span className="ml-2 rounded bg-[#232F7A] px-1.5 py-0.5 text-[9px] font-bold text-[#FFE066]">
                    {t.wholesaleMode}
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* Right User / Terminal / Last Invoice Box */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-right">
            <div>
              <p className="text-xs font-extrabold leading-tight text-[#1A1D24]">
                {isBn ? 'ব্যবহারকারী' : 'User'} :{' '}
                {currentAccount?.fullName || state.settings.operatorName || 'Admin'}
              </p>
              <p className="text-[10px] font-semibold text-[#3B3F47]">
                {isBn ? 'সর্বশেষ ইনভয়েস #' : 'Last Invoice #'}
              </p>
            </div>
            <div>
              <p className="text-xs font-extrabold leading-tight text-[#1A1D24]">
                {isBn ? 'টার্মিনাল' : 'Terminal'} : {terminalLabel.replace(/\s+/g, '').slice(0, 12).toUpperCase()}
              </p>
              <button
                type="button"
                disabled={!lastSale}
                onClick={() => {
                  if (lastSale) setActiveInvoice(lastSale);
                }}
                className="mt-0.5 min-w-[146px] border border-[#111827] bg-[#1F2735] px-2.5 py-0.5 text-center font-mono-num text-[11px] font-bold tracking-wider text-white hover:bg-[#0D2B5C] disabled:opacity-70"
                title={lastSale ? (isBn ? 'সর্বশেষ ইনভয়েস খুলুন' : 'Open last invoice') : undefined}
              >
                {lastSale ? localizeDigits(lastSale.invoiceNumber, lang) : '—'}
              </button>
            </div>
          </div>
        </div>

        {/* MAIN 2-COLUMN BODY (Left ~71% Register Grid, Right ~29% Checkout Sidebar) */}
        <div className="grid grid-cols-1 items-stretch gap-2 p-2 lg:grid-cols-12">
          {/* LEFT PANEL */}
          <div className="flex min-w-0 flex-col gap-1.5 lg:col-span-8 xl:col-span-9">
            {/* TOP ROYAL-BLUE LABEL BAR + RECESSED INPUTS (Exact Screenshot 9 Style) */}
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-12">
              {/* Item Code / Barcode */}
              <div ref={searchWrapRef} className="relative col-span-2 sm:col-span-5">
                <div className="rounded-t-[3px] border border-[#1D286B] bg-gradient-to-b from-[#3E4FB5] to-[#24307B] px-2 py-0.5 text-center text-[10px] font-bold text-white shadow-xs">
                  {isBn ? 'পণ্য কোড / বারকোড' : 'Item Code/Barcode'}
                </div>
                <div className="flex items-center border border-t-0 border-[#7E8289] bg-white shadow-inner">
                  <input
                    ref={barcodeInputRef}
                    type="text"
                    autoFocus
                    data-pos-barcode-input="true"
                    value={search}
                    onFocus={() => {
                      if (search.trim()) setDropdownOpen(true);
                    }}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSearch(val);
                      setDropdownOpen(Boolean(val.trim()));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' && searchSuggestions.length > 0) {
                        e.preventDefault();
                        setDropdownOpen(true);
                        setActiveSuggestionIdx((idx) => (idx + 1) % searchSuggestions.length);
                        return;
                      }
                      if (e.key === 'ArrowUp' && searchSuggestions.length > 0) {
                        e.preventDefault();
                        setDropdownOpen(true);
                        setActiveSuggestionIdx(
                          (idx) => (idx - 1 + searchSuggestions.length) % searchSuggestions.length
                        );
                        return;
                      }
                      if (e.key === 'Escape') {
                        setDropdownOpen(false);
                        return;
                      }
                      if (e.key === 'Enter' && search.trim()) {
                        e.preventDefault();
                        const exact = findProductByScan(state.products, search, true);
                        if (exact) {
                          selectProductFromSearch(exact);
                          return;
                        }
                        const candidate =
                          searchSuggestions[activeSuggestionIdx] ?? searchSuggestions[0];
                        if (candidate) {
                          selectProductFromSearch(candidate);
                        } else {
                          setCartBanner({
                            ok: false,
                            text: `${t.productNotFoundMsg}: ${search.trim()}`,
                          });
                        }
                      }
                    }}
                    placeholder={t.searchProductsOrBarcode}
                    className="w-full min-w-0 bg-transparent px-2 py-1.5 text-xs font-semibold text-gray-900 placeholder:font-normal placeholder:text-gray-400 focus:bg-[#FFFDE7] focus:outline-none"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setDropdownOpen(false);
                        barcodeInputRef.current?.focus();
                      }}
                      aria-label="Clear search"
                      className="px-1 text-gray-400 hover:text-gray-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setScanFeedback(null);
                      setScannerOpen(true);
                    }}
                    title={t.cameraScan}
                    aria-label={t.cameraScan}
                    className="border-l border-gray-300 bg-[#FFC400] px-2 py-1.5 text-[#0D2B5C] hover:bg-[#E5AE00]"
                  >
                    <Camera className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Floating Search Suggestions Dropdown (table stays completely empty otherwise) */}
                {dropdownOpen && search.trim().length > 0 && (
                  <div className="absolute left-0 right-0 top-[calc(100%+2px)] z-40 max-h-72 overflow-y-auto border border-[#24307B] bg-white shadow-2xl">
                    {searchSuggestions.length === 0 ? (
                      <div className="px-3 py-3 text-center text-xs font-medium text-gray-500">
                        {isBn ? 'কোনো পণ্য পাওয়া যায়নি' : 'No matching products'}
                      </div>
                    ) : (
                      <ul role="listbox" className="divide-y divide-gray-200">
                        {searchSuggestions.map((p, idx) => {
                          const displayPrice =
                            wholesaleMode && p.wholesalePrice > 0 ? p.wholesalePrice : p.sellingPrice;
                          const outOfStock = p.currentStock <= 0;
                          const isLow = isProductBelowThreshold(p, state.settings);
                          const isActive = idx === activeSuggestionIdx;
                          return (
                            <li key={p.uuid}>
                              <button
                                type="button"
                                disabled={outOfStock || !canCreateSales}
                                onMouseEnter={() => setActiveSuggestionIdx(idx)}
                                onClick={() => selectProductFromSearch(p)}
                                className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-xs ${
                                  outOfStock
                                    ? 'cursor-not-allowed bg-gray-100 opacity-60'
                                    : isActive
                                      ? 'bg-[#CFE9C8] text-[#111827]'
                                      : 'hover:bg-[#F4FAF2]'
                                }`}
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="truncate font-bold text-[#111827]">{p.name}</p>
                                  <p className="truncate font-mono-num text-[10px] text-gray-600">
                                    {[p.barcode || p.sku, p.brand].filter(Boolean).join(' • ') || '—'}
                                  </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-2">
                                  <span
                                    className={`px-1.5 py-0.5 font-mono-num text-[10px] font-bold ${
                                      outOfStock
                                        ? 'bg-red-100 text-red-700'
                                        : isLow
                                          ? 'bg-amber-100 text-amber-800'
                                          : 'bg-emerald-100 text-emerald-800'
                                    }`}
                                  >
                                    {localizeDigits(p.currentStock, lang)}
                                  </span>
                                  <span className="font-mono-num text-xs font-extrabold text-[#24307B]">
                                    {formatDecimal(displayPrice, lang)}
                                  </span>
                                </div>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {/* Customer */}
              <div className="col-span-1 sm:col-span-3">
                <div className="rounded-t-[3px] border border-[#1D286B] bg-gradient-to-b from-[#3E4FB5] to-[#24307B] px-2 py-0.5 text-center text-[10px] font-bold text-white shadow-xs">
                  {isBn ? 'ক্রেতা' : 'Customer'}
                </div>
                <select
                  value={effectiveSavedCustomerUuid}
                  onChange={(e) => setCustomerUuid(e.target.value)}
                  className="w-full border border-t-0 border-[#7E8289] bg-white px-1.5 py-1.5 text-xs font-semibold text-gray-900 shadow-inner focus:bg-[#FFFDE7] focus:outline-none"
                >
                  <option value="">{isBn ? 'সাধারণ ক্রেতা' : 'Walk-in'}</option>
                  {savedCustomers.map((c) => (
                    <option key={c.uuid} value={c.uuid}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Mobile # (or Walk-in Name input when Walk-in) */}
              <div className="col-span-1 sm:col-span-2">
                <div className="rounded-t-[3px] border border-[#1D286B] bg-gradient-to-b from-[#3E4FB5] to-[#24307B] px-2 py-0.5 text-center text-[10px] font-bold text-white shadow-xs">
                  {effectiveSavedCustomerUuid
                    ? isBn
                      ? 'মোবাইল #'
                      : 'Mobile #'
                    : isBn
                      ? 'ক্রেতার নাম'
                      : 'Guest Name'}
                </div>
                {effectiveSavedCustomerUuid ? (
                  <div className="truncate border border-t-0 border-[#7E8289] bg-[#F5F6F8] px-2 py-1.5 font-mono-num text-xs font-semibold text-gray-800 shadow-inner">
                    {selectedCustomerObj?.phone
                      ? localizeDigits(selectedCustomerObj.phone, lang)
                      : '—'}
                  </div>
                ) : (
                  <input
                    type="text"
                    value={walkInName}
                    onChange={(e) => setWalkInName(e.target.value)}
                    placeholder={isBn ? 'ঐচ্ছিক নাম' : 'Walk-in'}
                    className="w-full border border-t-0 border-[#7E8289] bg-white px-2 py-1.5 text-xs font-medium text-gray-900 shadow-inner focus:bg-[#FFFDE7] focus:outline-none"
                  />
                )}
              </div>

              {/* Items Count (echoes Screenshot 9 Points cell) */}
              <div className="col-span-1 sm:col-span-1">
                <div className="rounded-t-[3px] border border-[#1D286B] bg-gradient-to-b from-[#3E4FB5] to-[#24307B] px-1 py-0.5 text-center text-[10px] font-bold text-white shadow-xs">
                  {isBn ? 'আইটেম' : 'Items'}
                </div>
                <div className="border border-t-0 border-[#7E8289] bg-[#F5F6F8] px-1.5 py-1.5 text-right font-mono-num text-xs font-bold text-[#1F2735] shadow-inner">
                  {localizeDigits(cart.length, lang)}
                </div>
              </div>

              {/* Amount (echoes Screenshot 9 Amount cell) */}
              <div className="col-span-1 sm:col-span-1">
                <div className="rounded-t-[3px] border border-[#1D286B] bg-gradient-to-b from-[#3E4FB5] to-[#24307B] px-1 py-0.5 text-center text-[10px] font-bold text-white shadow-xs">
                  {isBn ? 'টাকা' : 'Amount'}
                </div>
                <div className="truncate border border-t-0 border-[#7E8289] bg-[#F5F6F8] px-1.5 py-1.5 text-right font-mono-num text-xs font-bold text-[#1F2735] shadow-inner">
                  {localizeDigits(grandTotal.toFixed(0), lang)}
                </div>
              </div>
            </div>

            {cartBanner && (
              <div
                className={`border px-2.5 py-1 text-[11px] font-bold ${
                  cartBanner.ok
                    ? 'border-emerald-500 bg-emerald-50 text-emerald-900'
                    : 'border-red-500 bg-red-50 text-red-800'
                }`}
              >
                {cartBanner.text}
              </div>
            )}

            {/* MAIN SPREADSHEET BILLING TABLE (Exact Screenshot 9 Mint-Green Alternating Rows) */}
            <div className="flex-1 overflow-x-auto border border-[#787C84] bg-white shadow-inner">
              <table className="w-full min-w-[560px] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#8B8F96] bg-gradient-to-b from-[#EAECEF] to-[#D2D5DA] text-[#1F2329]">
                    <th className="w-8 border-r border-[#9FA3AA] px-1.5 py-1 text-center text-[11px] font-bold">
                      #
                    </th>
                    <th className="w-24 border-r border-[#9FA3AA] px-2 py-1 text-center text-[11px] font-bold">
                      {isBn ? 'কোড' : 'Code'}
                    </th>
                    <th className="border-r border-[#9FA3AA] px-2 py-1 text-center text-[11px] font-bold">
                      {isBn ? 'পণ্যের বিবরণ' : 'Description'}
                    </th>
                    <th className="w-24 border-r border-[#9FA3AA] px-2 py-1 text-center text-[11px] font-bold">
                      {isBn ? 'দর' : 'Unit Price'}
                    </th>
                    <th className="w-28 border-r border-[#9FA3AA] px-2 py-1 text-center text-[11px] font-bold">
                      {isBn ? 'পরিমাণ' : 'Quantity'}
                    </th>
                    <th className="w-28 border-r border-[#9FA3AA] px-2 py-1 text-center text-[11px] font-bold">
                      {isBn ? 'মোট' : 'Gross Total'}
                    </th>
                    <th className="w-7 px-1 py-1 text-center text-[11px] font-bold" aria-label={t.delete}>
                      ×
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {cart.map((line, idx) => {
                    const isHighlighted = lastAddedUuid === line.product.uuid;
                    const codeLabel = line.product.barcode || line.product.sku || '—';
                    return (
                      <tr
                        key={line.product.uuid}
                        className={`h-9 border-b border-[#98AF94] transition-colors ${
                          isHighlighted
                            ? 'bg-[#AEE0A6]'
                            : idx % 2 === 0
                              ? 'bg-[#D6ECD1] hover:bg-[#C6E6BF]'
                              : 'bg-[#F5FAF4] hover:bg-[#E4F4E0]'
                        }`}
                      >
                        <td className="border-r border-[#A6B2A4] bg-[#F3F4F6] px-1.5 py-1 text-center font-mono-num text-[13px] font-bold text-[#1A1D24]">
                          {localizeDigits(idx + 1, lang)}
                        </td>
                        <td className="border-r border-[#A6B2A4] px-2 py-1 font-mono-num text-[12px] font-semibold text-[#1A1D24]">
                          <span className="block max-w-[92px] truncate" title={codeLabel}>
                            {codeLabel}
                          </span>
                        </td>
                        <td className="border-r border-[#A6B2A4] px-2.5 py-1 text-[13px] font-bold text-[#111827]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate">{line.product.name}</span>
                            {line.product.warrantyPeriod && (
                              <span className="shrink-0 rounded bg-white/75 px-1 py-0.5 text-[9px] font-semibold text-gray-700 border border-[#A6B2A4]/60">
                                {line.product.warrantyPeriod}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="border-r border-[#A6B2A4] px-2 py-1 text-right font-mono-num text-[13px] font-bold text-[#111827]">
                          {formatDecimal(line.unitPrice, lang)}
                        </td>
                        <td className="border-r border-[#A6B2A4] px-1.5 py-0.5">
                          <div className="flex items-center justify-center gap-0.5">
                            <button
                              type="button"
                              aria-label="Decrease quantity"
                              onClick={() => {
                                setQtyDrafts((prev) => {
                                  const next = { ...prev };
                                  delete next[line.product.uuid];
                                  return next;
                                });
                                setCart((prev) => {
                                  const next = prev
                                    .map((i) =>
                                      i.product.uuid === line.product.uuid
                                        ? { ...i, quantity: i.quantity - 1 }
                                        : i
                                    )
                                    .filter((i) => i.quantity > 0);
                                  cartRef.current = next;
                                  return next;
                                });
                              }}
                              className="border border-gray-400/70 bg-white/85 px-1 py-1 text-gray-700 hover:bg-white"
                            >
                              <Minus className="h-2.5 w-2.5" />
                            </button>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label={`${line.product.name} quantity`}
                              value={qtyDrafts[line.product.uuid] ?? String(line.quantity)}
                              onChange={(e) => {
                                const raw = e.target.value.replace(/[^0-9]/g, '').slice(0, 5);
                                if (raw === '') {
                                  setQtyDrafts((prev) => ({ ...prev, [line.product.uuid]: '' }));
                                  return;
                                }
                                const parsed = parseInt(raw, 10);
                                if (!Number.isFinite(parsed) || parsed < 1) {
                                  setQtyDrafts((prev) => ({ ...prev, [line.product.uuid]: '' }));
                                  return;
                                }
                                const res = setCartQuantity(
                                  line.product.uuid,
                                  parsed,
                                  line.product.currentStock
                                );
                                if (res.clamped) {
                                  setQtyDrafts((prev) => ({
                                    ...prev,
                                    [line.product.uuid]: String(res.applied),
                                  }));
                                  setCartBanner({
                                    ok: false,
                                    text: `${t.stockLimitReachedMsg}: ${line.product.name} (${line.product.currentStock})`,
                                  });
                                } else {
                                  setQtyDrafts((prev) => ({ ...prev, [line.product.uuid]: raw }));
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.currentTarget.blur();
                                  barcodeInputRef.current?.focus();
                                }
                              }}
                              onBlur={() => {
                                const raw = qtyDrafts[line.product.uuid];
                                if (raw !== undefined) {
                                  const parsed = parseInt(raw, 10);
                                  if (Number.isFinite(parsed) && parsed >= 1) {
                                    setCartQuantity(
                                      line.product.uuid,
                                      parsed,
                                      line.product.currentStock
                                    );
                                  }
                                  setQtyDrafts((prev) => {
                                    const next = { ...prev };
                                    delete next[line.product.uuid];
                                    return next;
                                  });
                                }
                              }}
                              className="w-12 border border-gray-500/70 bg-white/95 py-0.5 text-center font-mono-num text-[13px] font-bold text-[#111827] focus:border-[#24307B] focus:bg-[#FFFDE7] focus:outline-none"
                            />
                            <button
                              type="button"
                              aria-label="Increase quantity"
                              onClick={() => {
                                setQtyDrafts((prev) => {
                                  const next = { ...prev };
                                  delete next[line.product.uuid];
                                  return next;
                                });
                                if (line.quantity >= line.product.currentStock) {
                                  setCartBanner({
                                    ok: false,
                                    text: `${t.stockLimitReachedMsg}: ${line.product.name} (${line.product.currentStock})`,
                                  });
                                  return;
                                }
                                setCart((prev) => {
                                  const next = prev.map((i) =>
                                    i.product.uuid === line.product.uuid &&
                                    i.quantity < line.product.currentStock
                                      ? { ...i, quantity: i.quantity + 1 }
                                      : i
                                  );
                                  cartRef.current = next;
                                  return next;
                                });
                              }}
                              className="border border-gray-400/70 bg-white/85 px-1 py-1 text-gray-700 hover:bg-white"
                            >
                              <Plus className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        </td>
                        <td className="border-r border-[#A6B2A4] px-2 py-1 text-right font-mono-num text-[13px] font-extrabold text-[#111827]">
                          {formatDecimal(line.unitPrice * line.quantity, lang)}
                        </td>
                        <td className="px-0.5 py-0.5 text-center">
                          <button
                            type="button"
                            aria-label={`${t.delete} ${line.product.name}`}
                            onClick={() => {
                              setQtyDrafts((prev) => {
                                const next = { ...prev };
                                delete next[line.product.uuid];
                                return next;
                              });
                              setCart((prev) => {
                                const next = prev.filter((i) => i.product.uuid !== line.product.uuid);
                                cartRef.current = next;
                                return next;
                              });
                            }}
                            className="p-1 text-red-700 hover:bg-red-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}

                  {/* Empty state overlay inside first filler space when cart has 0 items */}
                  {cart.length === 0 && (
                    <tr>
                      <td colSpan={7} className="bg-white px-4 py-20 text-center">
                        <div className="mx-auto flex max-w-xs flex-col items-center gap-1.5 text-gray-400">
                          <ScanBarcode className="h-8 w-8 text-emerald-600/60" />
                          <p className="text-xs font-bold text-gray-600">
                            {isBn ? 'বিক্রির তালিকা ফাঁকা' : 'Sales list is empty'}
                          </p>
                          <p className="text-[11px] text-gray-400">
                            {isBn
                              ? 'বারকোড স্ক্যান করুন অথবা উপরে সার্চ বক্সে পণ্য লিখে সিলেক্ট করুন'
                              : 'Scan a barcode or search above to add products'}
                          </p>
                        </div>
                      </td>
                    </tr>
                  )}

                  {/* Authentic blank spreadsheet filler lines when cart has few rows */}
                  {cart.length > 0 &&
                    Array.from({ length: fillerRowsCount }).map((_, idx) => (
                      <tr key={`filler-${idx}`} className="h-9 border-b border-gray-200 bg-white">
                        <td className="border-r border-gray-200 bg-[#F9FAFB]" />
                        <td className="border-r border-gray-200" />
                        <td className="border-r border-gray-200" />
                        <td className="border-r border-gray-200" />
                        <td className="border-r border-gray-200" />
                        <td className="border-r border-gray-200" />
                        <td />
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            {/* BOTTOM UTILITY STRIP (echoing Screenshot 9's lower controls area) */}
            <div className="grid grid-cols-1 gap-1.5 border border-[#8A8E96] bg-[#E6E7EA] p-2 text-[11px] sm:grid-cols-12 sm:items-center">
              <div className="flex items-center gap-1.5 sm:col-span-5">
                <label className="shrink-0 font-bold text-[#1A1D24]">{t.notes}:</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={isBn ? 'ঐচ্ছিক মন্তব্য...' : 'Optional remarks...'}
                  className="w-full border border-[#8A8E96] bg-white px-2 py-1 text-[11px] text-gray-900 shadow-inner focus:bg-[#FFFDE7] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-7 sm:justify-end">
                <span
                  className="inline-flex items-center gap-1 border border-emerald-400 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800"
                  title={hidDeviceNames.join(', ') || t.scannerAutoReadyLabel}
                >
                  <ScanBarcode className="h-3 w-3 shrink-0" />
                  {isBn ? 'স্ক্যানার রেডি' : 'Scanner Ready'}
                  {hidDeviceNames.length > 0 ? ` (${localizeDigits(hidDeviceNames.length, lang)})` : ''}
                </span>

                <button
                  type="button"
                  onClick={() => {
                    const nextWholesale = !wholesaleMode;
                    setWholesaleMode(nextWholesale);
                    setCart((prev) => {
                      const next = prev.map((line) => ({
                        ...line,
                        unitPrice:
                          nextWholesale && line.product.wholesalePrice > 0
                            ? line.product.wholesalePrice
                            : line.product.sellingPrice,
                      }));
                      cartRef.current = next;
                      return next;
                    });
                  }}
                  className={`border px-2.5 py-1 text-[10px] font-bold shadow-xs ${
                    wholesaleMode
                      ? 'border-[#1D286B] bg-[#24307B] text-[#FFE066]'
                      : 'border-[#8A8E96] bg-gradient-to-b from-white to-[#DFE1E5] text-[#1A1D24] hover:to-[#D0D3D8]'
                  }`}
                >
                  {wholesaleMode ? t.wholesaleMode : t.retailMode}
                </button>

                <div className="flex items-center gap-1 border border-[#8A8E96] bg-white px-1.5 py-0.5">
                  <Languages className="h-3 w-3 text-[#24307B]" />
                  <button
                    type="button"
                    onClick={() => onSetInvoiceLanguage('bn')}
                    className={`px-1.5 py-0.5 text-[10px] font-bold ${
                      state.settings.invoiceLanguage === 'bn'
                        ? 'bg-[#24307B] text-white'
                        : 'text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    বাংলা
                  </button>
                  <button
                    type="button"
                    onClick={() => onSetInvoiceLanguage('en')}
                    className={`px-1.5 py-0.5 text-[10px] font-bold ${
                      state.settings.invoiceLanguage === 'en'
                        ? 'bg-[#24307B] text-white'
                        : 'text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    EN
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT PANEL (EXACT Screenshot 9 Structure starting from the very top!) */}
          <div className="flex min-w-0 flex-col gap-1.5 lg:col-span-4 xl:col-span-3">
            {/* No. of Items Counter */}
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-xs font-extrabold text-[#1A1D24]">
                {isBn ? 'আইটেম সংখ্যা :' : 'No. of Items :'}
              </span>
              <span className="min-w-[68px] border border-[#111827] bg-[#222A38] px-3 py-0.5 text-center font-mono-num text-xl font-extrabold text-white shadow-inner">
                {localizeDigits(totalUnits, lang)}
              </span>
            </div>

            {/* Hold Invoice | Recall Invoice | Slot Selector */}
            <div className="grid grid-cols-[1fr_1fr_56px] gap-1">
              <button
                type="button"
                disabled={cart.length === 0 || !canCreateSales}
                onClick={handleHoldBill}
                className="border border-[#8E9299] bg-gradient-to-b from-[#F5F6F7] to-[#D4D7DC] px-1.5 py-1.5 text-[10px] font-bold text-[#1A1D24] shadow-xs hover:to-[#C5C8CE] disabled:opacity-45"
              >
                {isBn ? 'হোল্ড বিল' : 'Hold Invoice'}
              </button>
              <button
                type="button"
                disabled={heldBills.length === 0}
                onClick={handleRecallSelected}
                className="border border-[#8E9299] bg-gradient-to-b from-[#F5F6F7] to-[#D4D7DC] px-1.5 py-1.5 text-[10px] font-bold text-[#1A1D24] shadow-xs hover:to-[#C5C8CE] disabled:opacity-45"
              >
                {isBn ? 'রিকল বিল' : 'Recall Invoice'}
              </button>
              <select
                value={selectedHeldId}
                onChange={(e) => setSelectedHeldId(e.target.value)}
                aria-label={isBn ? 'হোল্ড করা বিল' : 'Held invoice slot'}
                disabled={heldBills.length === 0}
                className="border border-[#8E9299] bg-white px-1 py-1 font-mono-num text-[11px] font-bold text-[#1A1D24] shadow-inner disabled:opacity-50"
              >
                {heldBills.length === 0 ? (
                  <option value="">{localizeDigits(0, lang)}</option>
                ) : (
                  heldBills.map((b) => (
                    <option key={b.id} value={b.id}>
                      #{localizeDigits(b.slot, lang)}
                    </option>
                  ))
                )}
              </select>
            </div>

            {/* Dark Navy Totals Summary Ledger (EXACT Screenshot 9 Style) */}
            <div className="border border-[#111827] bg-[#222A38] px-3 py-2 text-white shadow-inner">
              <div className="space-y-1 text-xs font-bold">
                <div className="grid grid-cols-[1fr_14px_auto] items-center">
                  <span className="text-gray-200">{isBn ? 'মোট (MRP)' : 'MRP Total'}</span>
                  <span className="text-center text-gray-300">:</span>
                  <span className="font-mono-num text-right text-[14px] text-white">
                    {formatDecimal(subtotal, lang)}
                  </span>
                </div>
                <div className="grid grid-cols-[1fr_14px_auto] items-center">
                  <span className="text-gray-200">{isBn ? '(+) বাকি' : '(+) Due'}</span>
                  <span className="text-center text-gray-300">:</span>
                  <span className="font-mono-num text-right text-[13px] text-amber-300">
                    {formatDecimal(dueAmount, lang)}
                  </span>
                </div>
                <div className="grid grid-cols-[1fr_14px_auto] items-center">
                  <span className="text-gray-200">{isBn ? '(-) ছাড়' : '(-) Discount'}</span>
                  <span className="text-center text-gray-300">:</span>
                  <span className="font-mono-num text-right text-[13px] text-emerald-300">
                    {formatDecimal(discount, lang)}
                  </span>
                </div>
              </div>
              <div className="my-1.5 border-t border-white/25" />
              <div className="grid grid-cols-[1fr_14px_auto] items-center">
                <span className="text-sm font-extrabold tracking-wide text-white">
                  {isBn ? 'সর্বমোট' : 'TOTAL'}
                </span>
                <span className="text-center text-sm font-extrabold text-white">:</span>
                <span className="font-mono-num text-right text-xl font-extrabold text-white">
                  {formatDecimal(grandTotal, lang)}
                </span>
              </div>
            </div>

            {/* EXACT Spreadsheet Tender Details | Amount Table */}
            <div className="flex-1 overflow-hidden border border-[#7E8289] bg-white shadow-inner">
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="border-b border-[#8B8F96] bg-gradient-to-b from-[#EAECEF] to-[#D2D5DA] text-[#1F2329]">
                    <th className="border-r border-[#9FA3AA] px-2 py-1 text-left font-bold">
                      {isBn ? 'পেমেন্ট মাধ্যম' : 'Tender Details'}
                    </th>
                    <th className="w-24 px-2 py-1 text-right font-bold">
                      {isBn ? 'পরিমাণ' : 'Amount'}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {PAYMENT_METHODS.map((code, idx) => {
                    const selected = paymentMethod === code;
                    return (
                      <tr
                        key={code}
                        onClick={() => setPaymentMethod(code)}
                        className={`cursor-pointer border-b border-gray-300 transition-colors ${
                          selected
                            ? 'bg-[#CFE9C8] font-bold text-[#0D2B5C]'
                            : idx % 2 === 0
                              ? 'bg-white text-gray-800 hover:bg-blue-50'
                              : 'bg-[#F3F6F2] text-gray-800 hover:bg-blue-50'
                        }`}
                      >
                        <td className="border-r border-gray-300 px-2 py-1">
                          {localizePaymentMethod(code, '', lang)}
                        </td>
                        <td className="px-2 py-1 text-right font-mono-num">
                          {selected && grandTotal > 0 ? formatDecimal(paidAmount, lang) : ''}
                        </td>
                      </tr>
                    );
                  })}

                  {paymentMethod === 'CUSTOM' && (
                    <tr className="border-b border-gray-300 bg-[#FFFDE7]">
                      <td colSpan={2} className="p-1">
                        <input
                          type="text"
                          value={customMethod}
                          onChange={(e) => setCustomMethod(e.target.value)}
                          placeholder={t.customPaymentPlaceholder}
                          className="w-full border border-gray-400 bg-white px-1.5 py-1 text-[11px] focus:border-[#24307B] focus:outline-none"
                        />
                      </td>
                    </tr>
                  )}

                  {/* Bottom 4 Dark Calculation Rows (EXACT Screenshot 9 Style) */}
                  <tr className="border-b border-gray-400">
                    <td className="border-r border-gray-300 bg-[#F3F4F6] px-2 py-1 font-bold text-gray-800">
                      {isBn ? 'ছাড় (Discount)' : 'Discount'}
                    </td>
                    <td className="bg-[#1F2735] p-0">
                      <input
                        type="number"
                        min={0}
                        value={discountInput}
                        onChange={(e) => setDiscountInput(e.target.value)}
                        aria-label={t.discount}
                        className="w-full bg-transparent px-2 py-1 text-right font-mono-num text-[11px] font-bold text-white focus:bg-[#0D2B5C] focus:outline-none"
                      />
                    </td>
                  </tr>
                  <tr className="border-b border-gray-400">
                    <td className="border-r border-gray-300 bg-[#F3F4F6] px-2 py-1 font-bold text-gray-800">
                      {isBn ? 'প্রদেয় টাকা' : 'Payable Amount'}
                    </td>
                    <td className="bg-[#1F2735] px-2 py-1 text-right font-mono-num font-extrabold text-white">
                      {formatDecimal(grandTotal, lang)}
                    </td>
                  </tr>
                  <tr className="border-b border-gray-400">
                    <td className="border-r border-gray-300 bg-[#F3F4F6] px-2 py-1 font-bold text-gray-800">
                      <div className="flex items-center justify-between gap-1">
                        <span>{isBn ? 'জমা টাকা' : 'Cash Receive'}</span>
                        {paidInput !== '' && grandTotal > 0 && (
                          <button
                            type="button"
                            onClick={() => setPaidInput('')}
                            className="text-[9px] font-extrabold text-[#24307B] underline"
                          >
                            {isBn ? 'পুরো' : 'Full'}
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="bg-[#1F2735] p-0">
                      <input
                        type="number"
                        min={0}
                        placeholder={grandTotal.toFixed(2)}
                        value={paidInput}
                        onChange={(e) => setPaidInput(e.target.value)}
                        aria-label={t.paidAmount}
                        className="w-full bg-transparent px-2 py-1 text-right font-mono-num text-[11px] font-bold text-[#FFE066] placeholder:text-gray-400 focus:bg-[#0D2B5C] focus:outline-none"
                      />
                    </td>
                  </tr>
                  <tr>
                    <td className="border-r border-gray-300 bg-[#F3F4F6] px-2 py-1 font-bold text-gray-800">
                      {dueAmount > 0
                        ? isBn
                          ? 'বাকি টাকা'
                          : 'Due Amount'
                        : isBn
                          ? 'ফেরত টাকা'
                          : 'Change Amount'}
                    </td>
                    <td
                      className={`bg-[#1F2735] px-2 py-1 text-right font-mono-num font-extrabold ${
                        dueAmount > 0 ? 'text-amber-300' : 'text-emerald-300'
                      }`}
                    >
                      {formatDecimal(dueAmount > 0 ? dueAmount : changeAmount, lang)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Classic Action Buttons Block (EXACT Screenshot 9 Layout: PRINT / Reprint Last Invoice | Reprint / VOID | EXIT) */}
            <div className="space-y-1">
              <button
                type="button"
                disabled={cart.length === 0 || !canCreateSales}
                onClick={handleCheckout}
                className="flex w-full items-center justify-center gap-1.5 border border-[#7C8087] bg-gradient-to-b from-[#F9FAFB] via-[#E5E7EB] to-[#C8CCD2] py-2 text-sm font-black tracking-widest text-[#111827] shadow-sm hover:from-white hover:to-[#B8BDC5] disabled:opacity-45"
              >
                <Printer className="h-4 w-4 text-[#24307B]" />
                {isBn ? 'প্রিন্ট ও সেভ (PRINT)' : 'PRINT'}
              </button>

              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  disabled={!lastSale}
                  onClick={() => {
                    if (lastSale) setActiveInvoice(lastSale);
                  }}
                  className="border border-[#7C8087] bg-gradient-to-b from-[#F5F6F7] to-[#D1D5DB] px-2 py-1.5 text-[10px] font-bold leading-tight text-[#111827] shadow-xs hover:to-[#C0C5CC] disabled:opacity-45"
                >
                  {isBn ? 'সর্বশেষ ইনভয়েস' : 'Reprint Last Invoice'}
                </button>
                <button
                  type="button"
                  disabled={visibleSales.length === 0}
                  onClick={() => setReprintModalOpen(true)}
                  className="border border-[#7C8087] bg-gradient-to-b from-[#F5F6F7] to-[#D1D5DB] px-2 py-1.5 text-[10px] font-bold leading-tight text-[#111827] shadow-xs hover:to-[#C0C5CC] disabled:opacity-45"
                >
                  {isBn ? 'রিপ্রিন্ট তালিকা' : 'Reprint'}
                </button>
                <button
                  type="button"
                  disabled={cart.length === 0}
                  onClick={handleVoidBill}
                  className={`border px-2 py-1.5 text-xs font-extrabold tracking-wide shadow-xs disabled:opacity-45 ${
                    confirmVoid
                      ? 'border-red-700 bg-red-600 text-white hover:bg-red-700'
                      : 'border-[#7C8087] bg-gradient-to-b from-[#F5F6F7] to-[#D1D5DB] text-[#111827] hover:bg-red-100 hover:text-red-800'
                  }`}
                >
                  {confirmVoid ? (isBn ? 'নিশ্চিত?' : 'CONFIRM?') : 'VOID'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (onExit) onExit();
                  }}
                  disabled={!onExit}
                  className="border border-[#7C8087] bg-gradient-to-b from-[#F5F6F7] to-[#D1D5DB] px-2 py-1.5 text-xs font-extrabold tracking-wide text-[#111827] shadow-xs hover:to-[#C0C5CC] disabled:opacity-45"
                >
                  {isBn ? 'বের হন (EXIT)' : 'EXIT'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Reprint Any Recent Invoice Modal */}
      {reprintModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-hidden border border-[#7E8289] bg-[#ECEEF1] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#7E8289] bg-gradient-to-b from-[#3E4FB5] to-[#24307B] px-4 py-2 text-white">
              <h3 className="text-sm font-bold">{t.recentSales}</h3>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setReprintModalOpen(false)}
                className="p-1 text-white/90 hover:bg-white/15"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[65vh] overflow-y-auto bg-white">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="sticky top-0 border-b border-gray-300 bg-[#E2E4E8] text-left text-[#1A1D24]">
                    <th className="px-3 py-2 font-bold">{isBn ? 'ইনভয়েস #' : 'Invoice #'}</th>
                    <th className="px-3 py-2 font-bold">{t.customer}</th>
                    <th className="px-3 py-2 font-bold">{isBn ? 'সময়' : 'Date'}</th>
                    <th className="px-3 py-2 text-right font-bold">{isBn ? 'মোট' : 'Total'}</th>
                    <th className="px-3 py-2 text-right font-bold">{t.printInvoice}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {visibleSales.map((s, idx) => (
                    <tr
                      key={s.uuid}
                      className={idx % 2 === 0 ? 'bg-[#F5FAF4]' : 'bg-white'}
                    >
                      <td className="px-3 py-2 font-mono-num font-bold text-[#1A1D24]">
                        {localizeDigits(s.invoiceNumber, lang)}
                      </td>
                      <td className="px-3 py-2 font-medium text-gray-800">
                        {localizeInvoiceCustomerName(s.customerName, lang)}
                      </td>
                      <td className="px-3 py-2 text-gray-600">
                        {formatDateTime(s.saleDate, lang)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num font-bold text-[#1A1D24]">
                        {formatDecimal(s.grandTotal, lang)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setReprintModalOpen(false);
                            setActiveInvoice(s);
                          }}
                          className="inline-flex items-center gap-1 border border-[#7C8087] bg-gradient-to-b from-white to-[#D8DCE2] px-2.5 py-1 text-[11px] font-bold text-[#24307B] hover:to-[#C5CAD2]"
                        >
                          <Printer className="h-3 w-3" />
                          {isBn ? 'প্রিন্ট' : 'Print'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {scannerOpen && (
        <Suspense fallback={null}>
          <LazyBarcodeScannerModal
            title={t.cameraScan}
            t={t}
            continuousDefault={false}
            cartCount={totalUnits}
            cartTotalFormatted={formatDecimal(grandTotal, lang)}
            cartItems={cart.map((item) => ({
              uuid: item.product.uuid,
              name: item.product.name,
              quantity: item.quantity,
              lineTotal: formatDecimal(item.unitPrice * item.quantity, lang),
            }))}
            lastFeedback={scanFeedback}
            onDetected={(code, keepOpen) => handleBarcodeMatchCandidates([code], keepOpen)}
            onCandidatesDetected={handleBarcodeMatchCandidates}
            onClose={() => {
              setScannerOpen(false);
              setScanFeedback(null);
            }}
          />
        </Suspense>
      )}

      {activeInvoice && (
        <InvoiceModal
          sale={activeInvoice}
          settings={state.settings}
          lang={lang}
          onChangeInvoiceLanguage={onSetInvoiceLanguage}
          onClose={() => setActiveInvoice(null)}
        />
      )}
    </div>
  );
}
