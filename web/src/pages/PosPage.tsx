import { Suspense, lazy, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  Languages,
  Minus,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  RotateCcw,
  ScanBarcode,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import { InvoiceModal } from '../components/InvoiceModal';
import {
  formatBdt,
  formatDateTime,
  localizeDigits,
  localizeInvoiceCustomerName,
  localizePaymentMethod,
  type WebStrings,
} from '../i18n/strings';
import type { LanguageCode, Product, Sale, ShopAccount, ShopState } from '../types';
import { attachHardwareBarcodeScanner, queryHidScannerSupport } from '../utils/hardwareScanner';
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

function loadHeldBills(): HeldBill[] {
  try {
    const raw = window.localStorage.getItem(HELD_BILLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (b): b is HeldBill =>
          Boolean(b && typeof b === 'object' && typeof (b as HeldBill).id === 'string' && Array.isArray((b as HeldBill).items))
      )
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
}

export function PosPage({ state, currentAccount, t, onSetInvoiceLanguage, onCompleteSale }: Props) {
  const lang: LanguageCode = state.settings.language;
  const isBn = lang === 'bn';
  const canCreateSales = hasPermission(currentAccount, 'CREATE_SALES');
  const canViewAllSales = hasPermission(currentAccount, 'VIEW_ALL_SALES');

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
  const [hidDeviceNames, setHidDeviceNames] = useState<string[]>([]);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [heldBills, setHeldBills] = useState<HeldBill[]>(() => loadHeldBills());
  const [recallMenuOpen, setRecallMenuOpen] = useState(false);
  const recallWrapRef = useRef<HTMLDivElement | null>(null);
  const scanCallbackRef = useRef<(codes: string[], keepOpen?: boolean) => void>(() => undefined);

  useEffect(() => {
    persistHeldBills(heldBills);
  }, [heldBills]);

  useEffect(() => {
    if (!lastAddedUuid) return;
    const id = window.setTimeout(() => setLastAddedUuid(null), 1800);
    return () => window.clearTimeout(id);
  }, [lastAddedUuid, cart]);

  useEffect(() => {
    if (!cartBanner) return;
    const id = window.setTimeout(() => setCartBanner(null), 2800);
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
      if (recallWrapRef.current && !recallWrapRef.current.contains(target)) {
        setRecallMenuOpen(false);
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
      enabled: canCreateSales && !scannerOpen,
      onBarcode: (code) => {
        scanCallbackRef.current([code], true);
      },
    });
    return () => {
      active = false;
      cleanup();
    };
  }, [canCreateSales, scannerOpen]);

  const savedCustomers = useMemo(
    () => state.customers.filter((c) => !c.isDefault),
    [state.customers]
  );

  // Only show dropdown suggestions when user types a search query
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
    paidInput === ''
      ? grandTotal
      : Math.max(0, Number.isFinite(rawPaid) ? rawPaid : 0);
  const paidAmount = Math.min(grandTotal, cashReceived);
  const dueAmount = Math.max(0, grandTotal - paidAmount);
  const changeAmount = Math.max(0, cashReceived - grandTotal);

  const visibleSales = useMemo(() => {
    if (canViewAllSales || !currentAccount) return state.sales.slice(0, 10);
    const idCandidates = new Set(
      [currentAccount.fullName, currentAccount.username, state.settings.operatorName]
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean)
    );
    return state.sales
      .filter((s) => idCandidates.has((s.userId || '').trim().toLowerCase()))
      .slice(0, 10);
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
      const fb = { ok: false, text: `${t.stockLimitReachedMsg}: ${prod.name} (${prod.currentStock})` };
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
      text: isBn ? 'বর্তমান বিল বাতিল করা হয়েছে।' : 'Current bill cleared.',
    });
  }

  function handleHoldBill() {
    if (cart.length === 0) return;
    const newBill: HeldBill = {
      id: `hold-${Date.now()}`,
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
    resetCurrentBill();
    setCartBanner({
      ok: true,
      text: isBn ? 'বিলটি হোল্ড করে রাখা হয়েছে।' : 'Invoice placed on hold.',
    });
  }

  function handleRecallBill(bill: HeldBill) {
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
    setRecallMenuOpen(false);
    setCartBanner({
      ok: restored.length > 0,
      text:
        skipped > 0
          ? isBn
            ? `হোল্ড বিল ফেরত আনা হয়েছে (${localizeDigits(skipped, lang)}টি পণ্য স্টকে নেই)।`
            : `Held invoice recalled (${skipped} item(s) unavailable).`
          : isBn
            ? 'হোল্ড বিল ফেরত আনা হয়েছে।'
            : 'Held invoice recalled.',
    });
  }

  function handleDeleteHeldBill(id: string) {
    setHeldBills((prev) => prev.filter((b) => b.id !== id));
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

  return (
    <div className="space-y-4">
      {!canCreateSales && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-bold text-amber-900">
          {t.permissionRestrictedNotice}
        </div>
      )}

      {/* Main Supermarket POS Terminal Layout — Left: Search + Billing Table, Right: Full-height Checkout from Top */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        {/* LEFT: Barcode/Search Bar + Empty-by-Default Sales Table */}
        <div className="flex flex-col overflow-visible rounded-2xl border border-gray-300 bg-white shadow-sm lg:col-span-8">
          {/* Terminal Top Info Strip (inspired by Screenshots 8 & 9) */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-2xl bg-[#0D2B5C] px-4 py-2 text-[11px] font-semibold text-white">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-1.5 font-bold text-[#FFC400]">
                <ShoppingCart className="h-3.5 w-3.5" />
                {t.cart}
              </span>
              <span className="text-blue-100">
                {isBn ? 'অপারেটর' : 'Cashier'}:{' '}
                <strong className="text-white">
                  {currentAccount?.fullName || state.settings.operatorName || 'Admin'}
                </strong>
              </span>
              {lastSale && (
                <span className="hidden text-blue-100 sm:inline">
                  {isBn ? 'সর্বশেষ বিল' : 'Last Invoice'}:{' '}
                  <strong className="font-mono-num text-white">
                    {localizeDigits(lastSale.invoiceNumber, lang)}
                  </strong>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span
                className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-200 ring-1 ring-inset ring-emerald-400/30"
                title={hidDeviceNames.join(', ') || t.scannerAutoReadyLabel}
              >
                <ScanBarcode className="h-3 w-3 shrink-0" />
                <span>
                  {isBn ? 'স্ক্যানার রেডি' : 'Scanner Ready'}
                  {hidDeviceNames.length > 0 ? ` (${localizeDigits(hidDeviceNames.length, lang)})` : ''}
                </span>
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
                className={`rounded-md px-2.5 py-1 text-[10px] font-bold transition ${
                  wholesaleMode
                    ? 'bg-[#FFC400] text-[#0D2B5C]'
                    : 'bg-white/15 text-white hover:bg-white/25'
                }`}
              >
                {wholesaleMode ? t.wholesaleMode : t.retailMode}
              </button>
            </div>
          </div>

          {/* Search / Barcode Input Bar + Floating Suggestion Dropdown */}
          <div className="border-b border-gray-200 bg-gray-50 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <div ref={searchWrapRef} className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#0D2B5C]/70" />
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
                      const candidate = searchSuggestions[activeSuggestionIdx] ?? searchSuggestions[0];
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
                  className="w-full rounded-lg border-2 border-[#0D2B5C]/25 bg-white py-2.5 pl-9 pr-8 text-sm font-medium text-gray-900 shadow-xs placeholder:text-gray-400 focus:border-[#1565C0] focus:outline-none"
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
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}

                {/* Floating Search Suggestions Dropdown */}
                {dropdownOpen && search.trim().length > 0 && (
                  <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-30 max-h-72 overflow-y-auto rounded-xl border border-[#1565C0]/30 bg-white shadow-xl">
                    {searchSuggestions.length === 0 ? (
                      <div className="px-4 py-4 text-center text-xs font-medium text-gray-500">
                        {isBn ? 'কোনো পণ্য পাওয়া যায়নি' : 'No matching products found'}
                      </div>
                    ) : (
                      <ul role="listbox" className="divide-y divide-gray-100">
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
                                className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition ${
                                  outOfStock
                                    ? 'cursor-not-allowed bg-gray-50 opacity-60'
                                    : isActive
                                      ? 'bg-[#DCFCE7] text-[#0D2B5C]'
                                      : 'hover:bg-[#F0FDF4]'
                                }`}
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="truncate font-bold text-[#0D2B5C]">{p.name}</p>
                                  <p className="mt-0.5 truncate font-mono-num text-[10px] text-gray-500">
                                    {[p.barcode || p.sku, p.brand, p.warrantyPeriod]
                                      .filter(Boolean)
                                      .join(' • ') || (isBn ? 'কোড নেই' : 'No code')}
                                  </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-2.5">
                                  <span
                                    className={`rounded-md px-1.5 py-0.5 font-mono-num text-[10px] font-bold ${
                                      outOfStock
                                        ? 'bg-red-100 text-red-700'
                                        : isLow
                                          ? 'bg-amber-100 text-amber-800'
                                          : 'bg-emerald-100 text-emerald-700'
                                    }`}
                                  >
                                    {isBn ? 'স্টক' : 'Stock'}: {localizeDigits(p.currentStock, lang)}
                                  </span>
                                  <span className="font-mono-num text-sm font-extrabold text-[#1565C0]">
                                    {formatBdt(displayPrice, lang)}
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

              <button
                type="button"
                onClick={() => {
                  setScanFeedback(null);
                  setScannerOpen(true);
                }}
                className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[#FFC400] px-3.5 py-2.5 text-xs font-extrabold text-[#0D2B5C] shadow-xs transition hover:bg-[#E5AE00]"
              >
                <Camera className="h-4 w-4" />
                {t.cameraScan}
              </button>
            </div>

            {cartBanner && (
              <div
                className={`mt-2 rounded-lg px-3 py-1.5 text-xs font-bold ${
                  cartBanner.ok
                    ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border border-red-200 bg-red-50 text-red-700'
                }`}
              >
                {cartBanner.text}
              </div>
            )}
          </div>

          {/* Customer/Summary Context Row (subtle echo of Screenshot 9's info strip) */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-slate-50 px-3 py-1.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-3 text-gray-600">
              <span>
                {t.customer}:{' '}
                <strong className="text-[#0D2B5C]">
                  {selectedCustomerObj
                    ? selectedCustomerObj.name
                    : walkInName.trim() || localizeInvoiceCustomerName('', lang)}
                </strong>
              </span>
              {selectedCustomerObj?.phone && (
                <span className="font-mono-num">
                  {isBn ? 'ফোন' : 'Mobile'}:{' '}
                  <strong className="text-gray-800">
                    {localizeDigits(selectedCustomerObj.phone, lang)}
                  </strong>
                </span>
              )}
            </div>
            <div className="font-mono-num text-gray-600">
              {isBn ? 'আইটেম' : 'Items'}:{' '}
              <strong className="text-[#0D2B5C]">{localizeDigits(cart.length, lang)}</strong>
              <span className="mx-1.5 text-gray-300">|</span>
              {isBn ? 'মোট পরিমাণ' : 'Total Qty'}:{' '}
              <strong className="text-[#0D2B5C]">{localizeDigits(totalUnits, lang)}</strong>
            </div>
          </div>

          {/* Main Full-Height Supermarket Billing Table (Shwapno POS style from Screenshots 8 & 9) */}
          <div className="overflow-x-auto bg-white lg:min-h-[430px] flex-1">
            <table className="w-full min-w-[560px] border-collapse text-xs">
              <thead>
                <tr className="bg-slate-200/85 text-[#0D2B5C] border-b border-gray-300">
                  <th className="w-9 border-r border-gray-300 px-2 py-2.5 text-center font-bold">#</th>
                  <th className="w-28 border-r border-gray-300 px-2 py-2.5 text-left font-bold">
                    {isBn ? 'কোড' : 'Code'}
                  </th>
                  <th className="border-r border-gray-300 px-2.5 py-2.5 text-left font-bold">
                    {isBn ? 'পণ্যের বিবরণ' : 'Description'}
                  </th>
                  <th className="w-24 border-r border-gray-300 px-2.5 py-2.5 text-right font-bold">
                    {isBn ? 'দর' : 'Unit Price'}
                  </th>
                  <th className="w-32 border-r border-gray-300 px-2 py-2.5 text-center font-bold">
                    {isBn ? 'পরিমাণ' : 'Quantity'}
                  </th>
                  <th className="w-28 border-r border-gray-300 px-2.5 py-2.5 text-right font-bold">
                    {isBn ? 'মোট' : 'Gross Total'}
                  </th>
                  <th className="w-10 px-1.5 py-2.5 text-center font-bold" aria-label={t.delete}>
                    ×
                  </th>
                </tr>
              </thead>
              <tbody>
                {cart.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-24 text-center align-middle">
                      <div className="mx-auto flex max-w-sm flex-col items-center gap-2 text-gray-400">
                        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600/80 ring-1 ring-emerald-200">
                          <ScanBarcode className="h-6 w-6" />
                        </div>
                        <p className="text-sm font-bold text-gray-600">
                          {isBn ? 'বিক্রির তালিকা এখন ফাঁকা' : 'Sales list is empty'}
                        </p>
                        <p className="text-xs leading-relaxed text-gray-400">
                          {isBn
                            ? 'বারকোড স্ক্যান করুন অথবা উপরে সার্চ বক্সে পণ্যের নাম/কোড লিখে সিলেক্ট করুন—এখানেই লিস্ট তৈরি হবে।'
                            : 'Scan a barcode or search by product name/code above to add items to the billing table.'}
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  cart.map((line, idx) => {
                    const isHighlighted = lastAddedUuid === line.product.uuid;
                    const codeLabel = line.product.barcode || line.product.sku || '—';
                    return (
                      <tr
                        key={line.product.uuid}
                        className={`border-b border-emerald-200/90 transition-colors ${
                          isHighlighted
                            ? 'bg-emerald-200/90 ring-1 ring-inset ring-emerald-500'
                            : idx % 2 === 0
                              ? 'bg-[#DCFCE7]/85 hover:bg-[#BBF7D0]/80'
                              : 'bg-[#F0FDF4] hover:bg-[#DCFCE7]/75'
                        }`}
                      >
                        <td className="border-r border-emerald-200/80 px-2 py-2 text-center font-mono-num font-bold text-gray-600">
                          {localizeDigits(idx + 1, lang)}
                        </td>
                        <td className="border-r border-emerald-200/80 px-2 py-2 font-mono-num text-[11px] font-semibold text-gray-700">
                          <span className="block max-w-[104px] truncate" title={codeLabel}>
                            {codeLabel}
                          </span>
                        </td>
                        <td className="border-r border-emerald-200/80 px-2.5 py-2">
                          <div className="font-bold text-gray-900 leading-snug">
                            {line.product.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-gray-600">
                            <span className="font-mono-num">
                              {isBn ? 'স্টক' : 'Stock'}: {localizeDigits(line.product.currentStock, lang)}
                            </span>
                            {line.product.warrantyPeriod && (
                              <span className="rounded bg-white/80 px-1 py-0.5 text-[9px] font-semibold text-gray-700 ring-1 ring-emerald-200">
                                {line.product.warrantyPeriod}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="border-r border-emerald-200/80 px-2.5 py-2 text-right font-mono-num font-bold text-gray-800">
                          {formatBdt(line.unitPrice, lang)}
                        </td>
                        <td className="border-r border-emerald-200/80 px-2 py-1.5">
                          <div className="flex items-center justify-center gap-1">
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
                              className="rounded border border-emerald-300 bg-white p-1 text-gray-700 hover:bg-gray-100"
                            >
                              <Minus className="h-3 w-3" />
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
                              className="w-12 rounded border border-emerald-400 bg-white py-1 text-center font-mono-num text-xs font-extrabold text-[#0D2B5C] focus:border-[#1565C0] focus:outline-none"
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
                              className="rounded border border-emerald-300 bg-white p-1 text-gray-700 hover:bg-gray-100"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                        <td className="border-r border-emerald-200/80 px-2.5 py-2 text-right font-mono-num text-[13px] font-extrabold text-[#0D2B5C]">
                          {formatBdt(line.unitPrice * line.quantity, lang)}
                        </td>
                        <td className="px-1 py-1.5 text-center">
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
                            className="rounded p-1 text-red-600 hover:bg-red-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Table Bottom Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-2xl border-t border-gray-300 bg-slate-100 px-3.5 py-2 text-xs">
            <span className="font-semibold text-gray-600">
              {isBn ? 'মোট লাইন' : 'Lines'}:{' '}
              <strong className="font-mono-num text-[#0D2B5C]">
                {localizeDigits(cart.length, lang)}
              </strong>
              <span className="mx-2 text-gray-300">•</span>
              {isBn ? 'মোট পিস' : 'Total Units'}:{' '}
              <strong className="font-mono-num text-[#0D2B5C]">
                {localizeDigits(totalUnits, lang)}
              </strong>
            </span>
            <span className="font-mono-num text-sm font-extrabold text-[#0D2B5C]">
              {t.invoiceSubtotalLabel}: {formatBdt(subtotal, lang)}
            </span>
          </div>
        </div>

        {/* RIGHT: Full-Height Checkout Sidebar starting from the very top (Screenshots 7, 8 & 9) */}
        <div className="space-y-3 rounded-2xl border border-gray-300 bg-white p-3.5 shadow-sm lg:sticky lg:top-4 lg:col-span-4">
          {/* No. of Items Counter + Hold / Recall Buttons (echoing Screenshot 9) */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-gray-700">
                {isBn ? 'আইটেম সংখ্যা:' : 'No. of Items:'}
              </span>
              <span className="min-w-[44px] rounded-md bg-[#111827] px-2.5 py-1 text-center font-mono-num text-base font-extrabold text-white">
                {localizeDigits(totalUnits, lang)}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={cart.length === 0 || !canCreateSales}
                onClick={handleHoldBill}
                className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-gray-50 px-2 py-1.5 text-[11px] font-bold text-gray-700 transition hover:bg-gray-100 disabled:opacity-40"
                title={isBn ? 'বিল হোল্ড করে রাখুন' : 'Hold current invoice'}
              >
                <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                {isBn ? 'হোল্ড' : 'Hold'}
              </button>
              <div ref={recallWrapRef} className="relative">
                <button
                  type="button"
                  disabled={heldBills.length === 0}
                  onClick={() => setRecallMenuOpen((o) => !o)}
                  className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-gray-50 px-2 py-1.5 text-[11px] font-bold text-gray-700 transition hover:bg-gray-100 disabled:opacity-40"
                >
                  <PlayCircle className="h-3.5 w-3.5 text-[#1565C0]" />
                  {isBn ? 'রিকল' : 'Recall'}
                  {heldBills.length > 0 && (
                    <span className="rounded bg-[#1565C0] px-1 text-[9px] text-white font-mono-num">
                      {localizeDigits(heldBills.length, lang)}
                    </span>
                  )}
                  <ChevronDown className="h-3 w-3" />
                </button>
                {recallMenuOpen && heldBills.length > 0 && (
                  <div className="absolute right-0 top-[calc(100%+4px)] z-30 w-64 overflow-hidden rounded-xl border border-gray-300 bg-white shadow-xl">
                    <div className="border-b border-gray-100 bg-slate-50 px-3 py-1.5 text-[11px] font-bold text-[#0D2B5C]">
                      {isBn ? 'হোল্ড করা বিলসমূহ' : 'Held Invoices'}
                    </div>
                    <div className="max-h-56 divide-y divide-gray-100 overflow-y-auto">
                      {heldBills.map((b) => {
                        const qtySum = b.items.reduce((s, it) => s + it.quantity, 0);
                        const amtSum = b.items.reduce((s, it) => s + it.quantity * it.unitPrice, 0);
                        return (
                          <div key={b.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-blue-50/50">
                            <button
                              type="button"
                              onClick={() => handleRecallBill(b)}
                              className="min-w-0 flex-1 text-left"
                            >
                              <p className="truncate font-bold text-[#0D2B5C]">
                                {b.walkInName.trim() || (isBn ? 'সাধারণ ক্রেতা' : 'Walk-in')} •{' '}
                                {localizeDigits(qtySum, lang)} {isBn ? 'টি' : 'pcs'}
                              </p>
                              <p className="font-mono-num text-[10px] text-gray-500">
                                {formatBdt(amtSum, lang)} • {formatDateTime(b.heldAt, lang)}
                              </p>
                            </button>
                            <button
                              type="button"
                              aria-label="Delete held invoice"
                              onClick={() => handleDeleteHeldBill(b.id)}
                              className="rounded p-1 text-red-500 hover:bg-red-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Dark Navy Totals Ledger Box (directly matching Screenshot 9) */}
          <div className="overflow-hidden rounded-xl border border-[#0D2B5C] bg-[#0F2342] text-white shadow-inner">
            <div className="space-y-1.5 px-3.5 py-2.5 text-xs">
              <div className="flex items-center justify-between text-blue-100">
                <span>{t.invoiceSubtotalLabel}</span>
                <span className="font-mono-num font-bold text-white">
                  {formatBdt(subtotal, lang)}
                </span>
              </div>
              <div className="flex items-center justify-between text-blue-100">
                <span>(-) {t.invoiceDiscountLabel}</span>
                <span className="font-mono-num font-bold text-emerald-300">
                  {formatBdt(discount, lang)}
                </span>
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-white/20 bg-[#0A1931] px-3.5 py-2.5">
              <span className="text-sm font-extrabold tracking-wide text-white">
                {t.invoiceGrandTotalLabel}
              </span>
              <span className="font-mono-num text-2xl font-extrabold text-[#FFC400]">
                {formatBdt(grandTotal, lang)}
              </span>
            </div>
            {(dueAmount > 0 || changeAmount > 0) && (
              <div
                className={`flex items-center justify-between border-t border-white/15 px-3.5 py-1.5 text-xs font-bold ${
                  dueAmount > 0 ? 'bg-amber-500/20 text-amber-200' : 'bg-emerald-500/20 text-emerald-200'
                }`}
              >
                <span>{dueAmount > 0 ? t.dueAmount : isBn ? 'ফেরত (চেঞ্জ)' : 'Change Return'}</span>
                <span className="font-mono-num">
                  {formatBdt(dueAmount > 0 ? dueAmount : changeAmount, lang)}
                </span>
              </div>
            )}
          </div>

          {/* Customer Selector */}
          <div className="space-y-1.5 text-xs">
            <label className="block font-bold text-gray-700">{t.customer}</label>
            <select
              value={effectiveSavedCustomerUuid}
              onChange={(e) => setCustomerUuid(e.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-2.5 py-2 text-xs focus:border-[#1565C0] focus:outline-none"
            >
              <option value="">{t.walkInDropdownOption}</option>
              {savedCustomers.map((c) => (
                <option key={c.uuid} value={c.uuid}>
                  {c.name} {c.phone ? `(${c.phone})` : ''}
                </option>
              ))}
            </select>
            {!effectiveSavedCustomerUuid && (
              <input
                type="text"
                value={walkInName}
                onChange={(e) => setWalkInName(e.target.value)}
                placeholder={t.walkInNamePlaceholder}
                className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-[#1565C0] focus:outline-none"
              />
            )}
          </div>

          {/* Discount & Paid / Cash Receive */}
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div>
              <label className="mb-1 block font-bold text-gray-700">{t.discount}</label>
              <input
                type="number"
                min={0}
                value={discountInput}
                onChange={(e) => setDiscountInput(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-2.5 py-2 font-mono-num text-xs font-bold text-gray-900 focus:border-[#1565C0] focus:outline-none"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-1">
                <label className="font-bold text-gray-700">{t.paidAmount}</label>
                {grandTotal > 0 && paidInput !== '' && (
                  <button
                    type="button"
                    onClick={() => setPaidInput('')}
                    className="text-[10px] font-bold text-[#1565C0] hover:underline"
                  >
                    {isBn ? 'পুরো' : 'Full'}
                  </button>
                )}
              </div>
              <input
                type="number"
                min={0}
                placeholder={String(grandTotal)}
                value={paidInput}
                onChange={(e) => setPaidInput(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-2.5 py-2 font-mono-num text-xs font-bold text-emerald-700 focus:border-[#1565C0] focus:outline-none"
              />
            </div>
          </div>

          {/* Tender Details / Payment Methods Box (echoing Screenshot 9's tender list) */}
          <div className="text-xs">
            <div className="mb-1 flex items-center justify-between">
              <span className="font-bold text-gray-700">{t.paymentMethod}</span>
              <span className="text-[10px] font-semibold text-gray-500">
                {localizePaymentMethod(paymentMethod, customMethod, lang)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-gray-300 bg-slate-50 p-1.5">
              {PAYMENT_METHODS.map((code) => {
                const selected = paymentMethod === code;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setPaymentMethod(code)}
                    className={`rounded-md border px-2 py-1.5 text-left text-[11px] font-bold transition ${
                      selected
                        ? 'border-[#1565C0] bg-[#1565C0] text-white shadow-xs'
                        : 'border-gray-200 bg-white text-gray-700 hover:border-blue-300 hover:bg-blue-50/50'
                    } ${code === 'CUSTOM' ? 'col-span-2' : ''}`}
                  >
                    {localizePaymentMethod(code, '', lang)}
                  </button>
                );
              })}
            </div>
            {paymentMethod === 'CUSTOM' && (
              <input
                type="text"
                placeholder={t.customPaymentPlaceholder}
                value={customMethod}
                onChange={(e) => setCustomMethod(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-[#1565C0] focus:outline-none"
              />
            )}
          </div>

          {/* Notes */}
          <div className="text-xs">
            <label className="mb-1 block font-bold text-gray-700">{t.notes}</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={isBn ? 'ঐচ্ছিক নোট / মন্তব্য' : 'Optional note...'}
              className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-[#1565C0] focus:outline-none"
            />
          </div>

          {/* Invoice Language Switcher */}
          <div className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs">
            <span className="flex items-center gap-1.5 font-bold text-gray-700">
              <Languages className="h-3.5 w-3.5 text-[#1565C0]" />
              {t.invoiceLanguageLabel}
            </span>
            <div className="inline-flex rounded-md bg-white p-0.5 ring-1 ring-gray-200 text-[11px] font-bold">
              <button
                type="button"
                onClick={() => onSetInvoiceLanguage('bn')}
                className={`rounded px-2 py-0.5 transition ${
                  state.settings.invoiceLanguage === 'bn'
                    ? 'bg-[#1565C0] text-white shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                বাংলা
              </button>
              <button
                type="button"
                onClick={() => onSetInvoiceLanguage('en')}
                className={`rounded px-2 py-0.5 transition ${
                  state.settings.invoiceLanguage === 'en'
                    ? 'bg-[#1565C0] text-white shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                English
              </button>
            </div>
          </div>

          {/* Action Buttons Block (inspired by Screenshot 9: PRINT / Reprint Last Invoice / VOID) */}
          <div className="space-y-2 pt-1">
            <button
              type="button"
              disabled={cart.length === 0 || !canCreateSales}
              onClick={handleCheckout}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#1565C0] py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-[#0D2B5C] disabled:opacity-40"
            >
              <Printer className="h-4 w-4" />
              {isBn ? 'বিক্রি সম্পন্ন ও প্রিন্ট' : t.completeSale}
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!lastSale}
                onClick={() => {
                  if (lastSale) setActiveInvoice(lastSale);
                }}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-gray-300 bg-gray-50 px-2 py-2 text-[11px] font-bold text-[#0D2B5C] transition hover:bg-gray-100 disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {isBn ? 'সর্বশেষ ইনভয়েস' : 'Last Invoice'}
              </button>
              <button
                type="button"
                disabled={cart.length === 0}
                onClick={handleVoidBill}
                className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-2 text-[11px] font-bold transition disabled:opacity-40 ${
                  confirmVoid
                    ? 'border-red-600 bg-red-600 text-white hover:bg-red-700'
                    : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {confirmVoid
                  ? isBn
                    ? 'নিশ্চিত বাতিল?'
                    : 'Confirm Void?'
                  : isBn
                    ? 'বাতিল (VOID)'
                    : 'VOID'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Recent Invoices */}
      {visibleSales.length > 0 && (
        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
          <h3 className="mb-3 text-sm font-bold text-[#0D2B5C]">{t.recentSales}</h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-xs">
              <thead>
                <tr className="border-y border-gray-200 bg-slate-50 text-left text-[#0D2B5C]">
                  <th className="px-3 py-2 font-bold">{isBn ? 'ইনভয়েস' : 'Invoice'}</th>
                  <th className="px-3 py-2 font-bold">{t.customer}</th>
                  <th className="px-3 py-2 font-bold">{isBn ? 'তারিখ ও সময়' : 'Date & Time'}</th>
                  <th className="px-3 py-2 text-right font-bold">{t.invoiceGrandTotalLabel}</th>
                  <th className="px-3 py-2 text-right font-bold">{t.printInvoice}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {visibleSales.map((s) => (
                  <tr key={s.uuid} className="hover:bg-gray-50">
                    <td className="px-3 py-2 font-mono-num font-bold text-[#0D2B5C]">
                      {localizeDigits(s.invoiceNumber, lang)}
                    </td>
                    <td className="px-3 py-2 font-medium text-gray-800">
                      {localizeInvoiceCustomerName(s.customerName, lang)}
                    </td>
                    <td className="px-3 py-2 text-gray-500">
                      {formatDateTime(s.saleDate, lang)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono-num font-bold text-gray-900">
                      {formatBdt(s.grandTotal, lang)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => setActiveInvoice(s)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#DCE8FF] px-2.5 py-1.5 font-semibold text-[#1565C0] transition hover:bg-[#1565C0] hover:text-white"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        {t.printInvoice}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
            cartTotalFormatted={formatBdt(grandTotal, lang)}
            cartItems={cart.map((item) => ({
              uuid: item.product.uuid,
              name: item.product.name,
              quantity: item.quantity,
              lineTotal: formatBdt(item.unitPrice * item.quantity, lang),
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
