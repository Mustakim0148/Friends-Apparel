import { CartItem, Order, PixelSettings, Product } from '../types';
import { getProductCode } from './productCode';

declare global {
  interface Window {
    fbq?: ((...args: any[]) => void) & {
      callMethod?: (...args: any[]) => void;
      queue?: any[];
      loaded?: boolean;
      version?: string;
      push?: (...args: any[]) => void;
    };
    _fbq?: any;
    ttq?: any;
    TiktokAnalyticsObject?: string;
  }
}

const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

export const DEFAULT_PIXEL_SETTINGS: PixelSettings = {
  metaPixelId: (viteEnv.VITE_META_PIXEL_ID || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64),
  tiktokPixelId: (viteEnv.VITE_TIKTOK_PIXEL_ID || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64),
  enableMetaPixel: true,
  enableTiktokPixel: true,
};

const loadedMetaIds = new Set<string>();
const loadedTiktokIds = new Set<string>();
let activeSettings: PixelSettings = { ...DEFAULT_PIXEL_SETTINGS };

export function sanitizePixelId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

function ensureMetaScript(pixelId: string) {
  if (typeof window === 'undefined' || !pixelId) return;

  if (!window.fbq) {
    const n: any = function (...args: any[]) {
      if (n.callMethod) {
        n.callMethod.apply(n, args);
      } else {
        n.queue.push(args);
      }
    };
    if (!window._fbq) window._fbq = n;
    n.push = n;
    n.loaded = true;
    n.version = '2.0';
    n.queue = [];
    window.fbq = n;

    const existingScript = document.querySelector('script[data-fa-pixel="meta"]');
    if (!existingScript) {
      const script = document.createElement('script');
      script.async = true;
      script.src = 'https://connect.facebook.net/en_US/fbevents.js';
      script.setAttribute('data-fa-pixel', 'meta');
      const firstScript = document.getElementsByTagName('script')[0];
      if (firstScript && firstScript.parentNode) {
        firstScript.parentNode.insertBefore(script, firstScript);
      } else {
        document.head.appendChild(script);
      }
    }
  }

  if (!loadedMetaIds.has(pixelId)) {
    window.fbq?.('init', pixelId);
    window.fbq?.('track', 'PageView');
    loadedMetaIds.add(pixelId);
  }
}

function ensureTiktokScript(pixelId: string) {
  if (typeof window === 'undefined' || !pixelId) return;

  if (!window.ttq) {
    window.TiktokAnalyticsObject = 'ttq';
    const ttq: any = (window.ttq = window.ttq || []);
    ttq.methods = [
      'page',
      'track',
      'identify',
      'instances',
      'debug',
      'on',
      'off',
      'once',
      'ready',
      'alias',
      'group',
      'enableCookie',
      'disableCookie',
      'holdConsent',
      'revokeConsent',
      'grantConsent',
    ];
    ttq.setAndDefer = function (t: any, e: string) {
      t[e] = function (...args: any[]) {
        t.push([e, ...args]);
      };
    };
    for (let i = 0; i < ttq.methods.length; i++) {
      ttq.setAndDefer(ttq, ttq.methods[i]);
    }
    ttq.instance = function (t: string) {
      const e = ttq._i[t] || [];
      for (let n = 0; n < ttq.methods.length; n++) {
        ttq.setAndDefer(e, ttq.methods[n]);
      }
      return e;
    };
    ttq.load = function (e: string, n?: any) {
      const r = 'https://analytics.tiktok.com/i18n/pixel/events.js';
      ttq._i = ttq._i || {};
      ttq._i[e] = [];
      ttq._i[e]._u = r;
      ttq._t = ttq._t || {};
      ttq._t[e] = +new Date();
      ttq._o = ttq._o || {};
      ttq._o[e] = n || {};

      const existingScript = document.querySelector(`script[data-fa-tiktok-id="${e}"]`);
      if (!existingScript) {
        const script = document.createElement('script');
        script.type = 'text/javascript';
        script.async = true;
        script.src = `${r}?sdkid=${encodeURIComponent(e)}&lib=ttq`;
        script.setAttribute('data-fa-pixel', 'tiktok');
        script.setAttribute('data-fa-tiktok-id', e);
        const firstScript = document.getElementsByTagName('script')[0];
        if (firstScript && firstScript.parentNode) {
          firstScript.parentNode.insertBefore(script, firstScript);
        } else {
          document.head.appendChild(script);
        }
      }
    };
  }

  if (!loadedTiktokIds.has(pixelId)) {
    window.ttq?.load(pixelId);
    window.ttq?.page();
    loadedTiktokIds.add(pixelId);
  }
}

export function initPixels(settings: PixelSettings) {
  const cleanMeta = sanitizePixelId(settings.metaPixelId);
  const cleanTiktok = sanitizePixelId(settings.tiktokPixelId);

  activeSettings = {
    metaPixelId: cleanMeta,
    tiktokPixelId: cleanTiktok,
    enableMetaPixel: settings.enableMetaPixel !== false,
    enableTiktokPixel: settings.enableTiktokPixel !== false,
    updatedAt: settings.updatedAt,
  };

  if (activeSettings.enableMetaPixel && cleanMeta) {
    ensureMetaScript(cleanMeta);
  }
  if (activeSettings.enableTiktokPixel && cleanTiktok) {
    ensureTiktokScript(cleanTiktok);
  }
}

export function getPixelRuntimeStatus() {
  return {
    metaConfigured: Boolean(activeSettings.enableMetaPixel && activeSettings.metaPixelId),
    tiktokConfigured: Boolean(activeSettings.enableTiktokPixel && activeSettings.tiktokPixelId),
    metaPixelId: activeSettings.metaPixelId,
    tiktokPixelId: activeSettings.tiktokPixelId,
    metaScriptLoaded: typeof window !== 'undefined' && Boolean(window.fbq) && loadedMetaIds.size > 0,
    tiktokScriptLoaded: typeof window !== 'undefined' && Boolean(window.ttq) && loadedTiktokIds.size > 0,
  };
}

function isMetaActive(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      activeSettings.enableMetaPixel &&
      activeSettings.metaPixelId &&
      window.fbq
  );
}

function isTiktokActive(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      activeSettings.enableTiktokPixel &&
      activeSettings.tiktokPixelId &&
      window.ttq
  );
}

export function trackPageView() {
  if (isMetaActive()) {
    window.fbq?.('track', 'PageView');
  }
  if (isTiktokActive()) {
    window.ttq?.page();
  }
}

export function trackViewContent(product: Product) {
  const code = getProductCode(product);
  const price = Number(product.price || 0);

  if (isMetaActive()) {
    window.fbq?.('track', 'ViewContent', {
      content_ids: [code],
      content_name: product.name,
      content_type: 'product',
      content_category: product.categoryId,
      value: price,
      currency: 'BDT',
    });
  }

  if (isTiktokActive()) {
    window.ttq?.track('ViewContent', {
      contents: [
        {
          content_id: code,
          content_name: product.name,
          content_type: 'product',
          content_category: product.categoryId,
          price,
        },
      ],
      value: price,
      currency: 'BDT',
    });
  }
}

export function trackAddToCart(product: Product, quantity = 1) {
  const code = getProductCode(product);
  const price = Number(product.price || 0);
  const totalValue = price * quantity;

  if (isMetaActive()) {
    window.fbq?.('track', 'AddToCart', {
      content_ids: [code],
      content_name: product.name,
      content_type: 'product',
      value: totalValue,
      currency: 'BDT',
      contents: [{ id: code, quantity, item_price: price }],
    });
  }

  if (isTiktokActive()) {
    window.ttq?.track('AddToCart', {
      contents: [
        {
          content_id: code,
          content_name: product.name,
          content_type: 'product',
          quantity,
          price,
        },
      ],
      value: totalValue,
      currency: 'BDT',
    });
  }
}

export function trackInitiateCheckout(cart: CartItem[], subtotal: number) {
  if (!cart || cart.length === 0) return;

  const contentIds = cart.map(item => getProductCode(item.product));
  const numItems = cart.reduce((sum, item) => sum + item.quantity, 0);

  if (isMetaActive()) {
    window.fbq?.('track', 'InitiateCheckout', {
      content_ids: contentIds,
      content_type: 'product',
      num_items: numItems,
      value: subtotal,
      currency: 'BDT',
      contents: cart.map(item => ({
        id: getProductCode(item.product),
        quantity: item.quantity,
        item_price: item.product.price,
      })),
    });
  }

  if (isTiktokActive()) {
    window.ttq?.track('InitiateCheckout', {
      contents: cart.map(item => ({
        content_id: getProductCode(item.product),
        content_name: item.product.name,
        content_type: 'product',
        quantity: item.quantity,
        price: item.product.price,
      })),
      value: subtotal,
      currency: 'BDT',
    });
  }
}

export function trackPurchase(order: Order) {
  const contentIds = order.items.map(item => item.productId);
  const numItems = order.items.reduce((sum, item) => sum + item.quantity, 0);

  if (isMetaActive()) {
    window.fbq?.('track', 'Purchase', {
      content_ids: contentIds,
      content_type: 'product',
      num_items: numItems,
      value: order.total,
      currency: 'BDT',
      order_id: order.orderNumber,
      contents: order.items.map(item => ({
        id: item.productId,
        quantity: item.quantity,
        item_price: item.price,
      })),
    });
  }

  if (isTiktokActive()) {
    const ttContents = order.items.map(item => ({
      content_id: item.productId,
      content_name: item.productName,
      content_type: 'product',
      quantity: item.quantity,
      price: item.price,
    }));
    window.ttq?.track('PlaceAnOrder', {
      contents: ttContents,
      value: order.total,
      currency: 'BDT',
    });
    window.ttq?.track('CompletePayment', {
      contents: ttContents,
      value: order.total,
      currency: 'BDT',
    });
  }
}

export function trackSearch(query: string) {
  const cleanQuery = query.trim();
  if (!cleanQuery) return;

  if (isMetaActive()) {
    window.fbq?.('track', 'Search', {
      search_string: cleanQuery,
    });
  }

  if (isTiktokActive()) {
    window.ttq?.track('Search', {
      query: cleanQuery,
    });
  }
}
