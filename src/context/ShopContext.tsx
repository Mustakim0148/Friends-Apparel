import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { Product, Category, District, CartItem, Order, User, HeroSlide, PixelSettings } from '../types';
import { api } from '../services/api';
import { auth, googleAuthProvider } from '../lib/firebase';
import {
  registerCustomerInCloud,
  loginCustomerFromCloud,
  subscribeToLiveProducts,
  subscribeToLiveCategories,
  subscribeToLiveHeroSlides,
  seedCatalogToCloudIfEmpty,
  seedHeroSlidesIfEmpty,
  testFirestoreConnection,
} from '../services/firestoreService';
import { INITIAL_CATEGORIES, INITIAL_PRODUCTS } from '../data/initialProducts';
import { INITIAL_HERO_SLIDES } from '../data/initialHeroSlides';
import { getProductCode, getProductUrl } from '../utils/productCode';
import {
  DEFAULT_PIXEL_SETTINGS,
  initPixels,
  trackAddToCart,
  trackPageView,
} from '../utils/pixel';
import {
  signInWithPopup,
  signOut as firebaseSignOut,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';

interface LocalUserRecord {
  user: User;
  password?: string;
}

function getLocalUsers(): LocalUserRecord[] {
  try {
    const saved = localStorage.getItem('fa_local_users');
    if (saved) return JSON.parse(saved);
  } catch {}
  return [];
}

function saveLocalUserRecord(user: User, password?: string) {
  try {
    const records = getLocalUsers();
    const cleanEmail = user.email.toLowerCase().trim();
    const existingIndex = records.findIndex(r => r.user.email.toLowerCase().trim() === cleanEmail);
    const newRecord: LocalUserRecord = { user, password };
    if (existingIndex >= 0) {
      records[existingIndex] = { ...records[existingIndex], user, ...(password ? { password } : {}) };
    } else {
      records.push(newRecord);
    }
    localStorage.setItem('fa_local_users', JSON.stringify(records));
  } catch {}
}

interface ShopContextType {
  // Products & Categories
  products: Product[];
  categories: Category[];
  isLoadingProducts: boolean;
  reloadProducts: () => Promise<void>;
  reloadCategories: () => Promise<void>;

  // Hero Banner Slides
  heroSlides: HeroSlide[];
  isLoadingHeroSlides: boolean;
  reloadHeroSlides: () => Promise<void>;

  // Districts
  districts: District[];
  isLoadingDistricts: boolean;
  reloadDistricts: () => Promise<void>;

  // Cart
  cart: CartItem[];
  addToCart: (product: Product, size: string, color: string, quantity?: number) => void;
  updateCartQuantity: (index: number, quantity: number) => void;
  removeFromCart: (index: number) => void;
  clearCart: () => void;
  cartSubtotal: number;
  cartItemCount: number;

  // Modals & Navigation
  isCartOpen: boolean;
  setIsCartOpen: (open: boolean) => void;
  isCheckoutOpen: boolean;
  setIsCheckoutOpen: (open: boolean) => void;
  quickViewProduct: Product | null;
  setQuickViewProduct: (product: Product | null) => void;
  currentOrder: Order | null;
  setCurrentOrder: (order: Order | null) => void;
  isOrderTrackerOpen: boolean;
  setIsOrderTrackerOpen: (open: boolean) => void;
  trackingOrderQuery: string;
  setTrackingOrderQuery: (query: string) => void;
  openOrderTracker: (query?: string) => void;
  activeView: 'home' | 'catalog' | 'admin' | 'product';
  setActiveView: (view: 'home' | 'catalog' | 'admin' | 'product') => void;
  openProductDetail: (product: Product) => void;

  // Filters & Search
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  selectedCategory: string;
  setSelectedCategory: (category: string) => void;
  sortBy: string;
  setSortBy: (sort: string) => void;
  selectedSize: string;
  setSelectedSize: (size: string) => void;

  // Wishlist
  wishlist: string[];
  toggleWishlist: (productId: string) => void;

  // Toast
  toast: string | null;
  toastMessage: string | null;
  showToast: (msg: string) => void;

  // Customer Authentication (SQL + Firebase)
  currentUser: User | null;
  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;
  authModalTab: 'login' | 'register';
  setAuthModalTab: (tab: 'login' | 'register') => void;
  loginCustomer: (email: string, pass: string) => Promise<void>;
  registerCustomer: (email: string, pass: string, name?: string, phone?: string) => Promise<void>;
  googleSignIn: () => Promise<void>;
  customerLogout: () => void;

  // Admin session
  isAdminLoggedIn: boolean;
  setIsAdminLoggedIn: (logged: boolean) => void;
  adminLogout: () => void;

  // Pixel Tracking Settings
  pixelSettings: PixelSettings;
  updatePixelSettings: (settings: PixelSettings) => Promise<PixelSettings>;
}

const ShopContext = createContext<ShopContextType | undefined>(undefined);

/**
 * Match a product by code, slug, id, or partial match from URL
 */
export function findMatchingProduct(targetCode: string, productList: Product[]): Product | undefined {
  if (!targetCode || !productList || productList.length === 0) return undefined;

  const clean = targetCode.trim().toLowerCase();
  const digitsOnly = clean.replace(/\D/g, '');
  const cleanNoPrefix = clean.replace(/^fa[-_]?/i, '');

  // 1. Exact match on productCode, ID, or slug (case-insensitive)
  let found = productList.find(p => {
    const pCode = (p.productCode || '').trim().toLowerCase();
    const pId = (p.id || '').trim().toLowerCase();
    const pSlug = (p.slug || '').trim().toLowerCase();
    const dynCode = getProductCode(p).toLowerCase();
    return pCode === clean || dynCode === clean || pId === clean || pSlug === clean;
  });
  if (found) return found;

  // 2. Match without "FA-" prefix (e.g. user or external link omitted "FA-" or formatted as "84920")
  found = productList.find(p => {
    const pCodeNoPrefix = (p.productCode || '').trim().toLowerCase().replace(/^fa[-_]?/i, '');
    const dynCodeNoPrefix = getProductCode(p).toLowerCase().replace(/^fa[-_]?/i, '');
    return (
      (pCodeNoPrefix && pCodeNoPrefix === cleanNoPrefix) ||
      (dynCodeNoPrefix && dynCodeNoPrefix === cleanNoPrefix)
    );
  });
  if (found) return found;

  // 3. Match by numeric digits if at least 4 digits
  if (digitsOnly.length >= 4) {
    found = productList.find(p => {
      const pCodeDigits = (p.productCode || '').replace(/\D/g, '');
      const dynDigits = getProductCode(p).replace(/\D/g, '');
      const idDigits = (p.id || '').replace(/\D/g, '');
      return (
        (pCodeDigits && (pCodeDigits.endsWith(digitsOnly) || digitsOnly.endsWith(pCodeDigits))) ||
        (dynDigits && (dynDigits.endsWith(digitsOnly) || digitsOnly.endsWith(dynDigits))) ||
        (idDigits && (idDigits.endsWith(digitsOnly) || digitsOnly.endsWith(idDigits)))
      );
    });
    if (found) return found;
  }

  // 4. Fuzzy match on product name or slug
  found = productList.find(p => {
    const pSlug = (p.slug || '').toLowerCase();
    const pName = (p.name || '').toLowerCase();
    return (
      (pSlug && (clean.includes(pSlug) || pSlug.includes(clean))) ||
      (pName && (clean.includes(pName) || pName.includes(clean)))
    );
  });

  return found;
}

export const ShopProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [products, setProducts] = useState<Product[]>(() => {
    try {
      const saved = localStorage.getItem('fa_catalog_products');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const valid = parsed
            .filter((p: any) => p && typeof p.id === 'string' && !p.id.match(/^prod-[1-9]$|^prod-1[0-8]$/))
            .map((p: any) => ({
              ...p,
              images: Array.isArray(p.images) && p.images.length > 0 ? p.images : ['https://images.unsplash.com/photo-1610030469983-98e550d6193c?auto=format&fit=crop&w=600&q=80'],
              sizes: Array.isArray(p.sizes) && p.sizes.length > 0 ? p.sizes : ['Standard'],
              colors: Array.isArray(p.colors) && p.colors.length > 0 ? p.colors : [{ name: 'Default', hex: '#BE185D' }],
              price: Number(p.price || 0),
              stock: Number(p.stock ?? 10),
            }));
          if (valid.length > 0) return valid;
        }
      }
    } catch {}
    return INITIAL_PRODUCTS;
  });
  const [categories, setCategories] = useState<Category[]>(() => {
    try {
      const saved = localStorage.getItem('fa_catalog_categories');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const valid = parsed.filter((c: any) => c && typeof c.id === 'string' && !['sarees', 'abayas', 'accessories', 'kurtis', 'dresses'].includes(c.id));
          if (valid.length > 0) return valid;
        }
      }
    } catch {}
    return INITIAL_CATEGORIES;
  });
  const [districts, setDistricts] = useState<District[]>([]);
  const [heroSlides, setHeroSlides] = useState<HeroSlide[]>(() => {
    try {
      const saved = localStorage.getItem('fa_hero_slides');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {}
    return INITIAL_HERO_SLIDES;
  });
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);
  const [isLoadingDistricts, setIsLoadingDistricts] = useState(true);
  const [isLoadingHeroSlides, setIsLoadingHeroSlides] = useState(false);

  // Customer User state
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    try {
      const saved = localStorage.getItem('fa_customer_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalTab, setAuthModalTab] = useState<'login' | 'register'>('login');

  // Cart state with localStorage
  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const saved = localStorage.getItem('fa_cart');
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed)
        ? parsed.filter((item: any) => item && item.product && typeof item.product.price === 'number')
        : [];
    } catch {
      return [];
    }
  });

  // Admin auth state
  const [isAdminLoggedIn, setIsAdminLoggedIn] = useState<boolean>(() => {
    try {
      return localStorage.getItem('fa_admin_token') === 'fa-admin-session-authenticated';
    } catch {
      return false;
    }
  });

  // View & Modals: Main Storefront Website only
  const [activeView, setActiveView] = useState<'home' | 'catalog' | 'admin' | 'product'>(() => {
    if (typeof window !== 'undefined') {
      const pathname = window.location.pathname;
      const hash = window.location.hash;
      if (/\/product\/[^/?#]+/i.test(pathname) || /#\/?product\/[^/?#]+/i.test(hash)) {
        return 'product';
      }
    }
    return 'home';
  });
  const [pixelSettings, setPixelSettings] = useState<PixelSettings>(() => api.getLocalPixelSettings());
  const isInitialPageViewRef = useRef(true);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [isOrderTrackerOpen, setIsOrderTrackerOpen] = useState(false);
  const [trackingOrderQuery, setTrackingOrderQuery] = useState('');
  
  // Immediately initialize quickViewProduct from initial or cached catalog if URL is /product/CODE
  const [quickViewProduct, setQuickViewProductState] = useState<Product | null>(() => {
    if (typeof window !== 'undefined') {
      const pathname = window.location.pathname;
      const hash = window.location.hash;
      const pathMatch = pathname.match(/\/product\/([^/?#]+)/i);
      const hashMatch = hash.match(/#\/?product\/([^/?#]+)/i);
      const code = (pathMatch && pathMatch[1]) || (hashMatch && hashMatch[1]);
      if (code) {
        const initialProds = (() => {
          try {
            const saved = localStorage.getItem('fa_catalog_products');
            if (saved) {
              const parsed = JSON.parse(saved);
              if (Array.isArray(parsed) && parsed.length > 0) {
                const valid = parsed.filter((p: any) => p.id && !p.id.match(/^prod-[1-9]$|^prod-1[0-8]$/));
                if (valid.length > 0) return valid;
              }
            }
          } catch {}
          return INITIAL_PRODUCTS;
        })();
        return findMatchingProduct(decodeURIComponent(code), initialProds) || null;
      }
    }
    return null;
  });
  const [currentOrder, setCurrentOrder] = useState<Order | null>(null);

  // Helper to extract product code from URL (path: /product/CODE or hash: #/product/CODE)
  const getProductCodeFromUrl = useCallback((): string | null => {
    try {
      const pathname = window.location.pathname;
      const pathMatch = pathname.match(/\/product\/([^/?#]+)/i);
      if (pathMatch && pathMatch[1]) {
        return decodeURIComponent(pathMatch[1]).trim();
      }
      const hash = window.location.hash;
      const hashMatch = hash.match(/#\/?product\/([^/?#]+)/i);
      if (hashMatch && hashMatch[1]) {
        return decodeURIComponent(hashMatch[1]).trim();
      }
    } catch {}
    return null;
  }, []);

  const openProductDetail = useCallback((product: Product) => {
    setQuickViewProductState(product);
    setActiveView('product');
    const code = getProductCode(product);
    const targetUrl = `/product/${encodeURIComponent(code)}`;
    if (window.location.pathname !== targetUrl) {
      window.history.pushState({ type: 'product', code }, '', targetUrl);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const setQuickViewProduct = useCallback((product: Product | null) => {
    setQuickViewProductState(product);
    if (product) {
      setActiveView('product');
      const code = getProductCode(product);
      const targetUrl = `/product/${encodeURIComponent(code)}`;
      if (window.location.pathname !== targetUrl) {
        window.history.pushState({ type: 'product', code }, '', targetUrl);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const handleSetActiveView = useCallback((view: 'home' | 'catalog' | 'admin' | 'product') => {
    setActiveView(view);
    if (view === 'home') {
      if (window.location.pathname.startsWith('/product') || window.location.hash.startsWith('#admin')) {
        window.history.pushState(null, '', '/');
      }
    } else if (view === 'admin') {
      if (!window.location.hash.includes('admin') && !window.location.pathname.includes('admin')) {
        window.history.pushState(null, '', '/#admin');
      }
    } else if (view === 'catalog') {
      if (window.location.pathname.startsWith('/product')) {
        window.history.pushState(null, '', '/');
      }
    }
  }, []);

  // Listen to browser popstate, hashchange, and synchronize URL on initial load & products updates
  useEffect(() => {
    let isCancelled = false;

    const syncRouteWithUrl = async () => {
      const targetCode = getProductCodeFromUrl();
      if (targetCode) {
        // 1. Try matching with current products in state
        let matched = findMatchingProduct(targetCode, products);

        // 2. If not found, try localStorage cache
        if (!matched) {
          try {
            const saved = localStorage.getItem('fa_catalog_products');
            if (saved) {
              const parsed = JSON.parse(saved);
              if (Array.isArray(parsed)) {
                matched = findMatchingProduct(targetCode, parsed);
              }
            }
          } catch {}
        }

        // 3. If not found, try initial fallback products
        if (!matched) {
          matched = findMatchingProduct(targetCode, INITIAL_PRODUCTS);
        }

        if (matched) {
          if (!isCancelled) {
            setQuickViewProductState(matched);
            setActiveView('product');
          }
        } else {
          // 4. If still not matched, fetch fresh products from database/API
          try {
            const freshProducts = await api.getProducts();
            if (!isCancelled && freshProducts && freshProducts.length > 0) {
              setProducts(freshProducts);
              const liveMatched = findMatchingProduct(targetCode, freshProducts);
              if (liveMatched) {
                setQuickViewProductState(liveMatched);
                setActiveView('product');
              }
            }
          } catch (e) {
            console.warn('Direct product route lookup error:', e);
          }
        }
      } else if (window.location.pathname === '/' || window.location.pathname === '' || window.location.hash === '#admin' || window.location.pathname.includes('/admin')) {
        // Keep storefront home view in main website mode
        if (!isCancelled) setActiveView(prev => (prev === 'product' || prev === 'admin' ? 'home' : prev));
      }
    };

    syncRouteWithUrl();
    window.addEventListener('popstate', syncRouteWithUrl);
    window.addEventListener('hashchange', syncRouteWithUrl);
    return () => {
      isCancelled = true;
      window.removeEventListener('popstate', syncRouteWithUrl);
      window.removeEventListener('hashchange', syncRouteWithUrl);
    };
  }, [products, getProductCodeFromUrl]);

  const openOrderTracker = useCallback((query?: string) => {
    if (query) {
      setTrackingOrderQuery(query);
    }
    setIsOrderTrackerOpen(true);
  }, []);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [sortBy, setSortBy] = useState('featured');
  const [selectedSize, setSelectedSize] = useState('all');

  // Toast Notification
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast(null);
    }, 3200);
  }, []);

  // Save cart to local storage
  useEffect(() => {
    try {
      localStorage.setItem('fa_cart', JSON.stringify(cart));
    } catch (e) {
      console.error(e);
    }
  }, [cart]);

  // Customer user session save
  useEffect(() => {
    if (currentUser) {
      localStorage.setItem('fa_customer_user', JSON.stringify(currentUser));
    } else {
      localStorage.removeItem('fa_customer_user');
    }
  }, [currentUser]);

  // Load districts
  const reloadDistricts = useCallback(async () => {
    setIsLoadingDistricts(true);
    try {
      const data = await api.getDistricts();
      setDistricts(data);
    } catch (err) {
      console.error('Failed to load districts:', err);
    } finally {
      setIsLoadingDistricts(false);
    }
  }, []);

  // Load categories
  const reloadCategories = useCallback(async () => {
    try {
      const data = await api.getCategories();
      setCategories(data);
    } catch (err) {
      console.error('Failed to load categories:', err);
    }
  }, []);

  // Load products
  const reloadProducts = useCallback(async () => {
    setIsLoadingProducts(true);
    try {
      const data = await api.getProducts();
      setProducts(data);
    } catch (err) {
      console.error('Failed to load products:', err);
    } finally {
      setIsLoadingProducts(false);
    }
  }, []);

  // Load hero slides
  const reloadHeroSlides = useCallback(async () => {
    setIsLoadingHeroSlides(true);
    try {
      const data = await api.getHeroSlides();
      if (data && data.length > 0) {
        setHeroSlides(data);
      }
    } catch (err) {
      console.error('Failed to load hero slides:', err);
    } finally {
      setIsLoadingHeroSlides(false);
    }
  }, []);

  // Initial load & Live Cloud Subscriptions for Products & Categories
  useEffect(() => {
    testFirestoreConnection();
    reloadDistricts();
    reloadCategories();
    reloadProducts();
    reloadHeroSlides();

    // Load Pixel Settings and initialize Meta/TikTok Pixels immediately
    api.getPixelSettings().then((settings) => {
      setPixelSettings(settings);
      initPixels(settings);
    }).catch(() => {
      initPixels(DEFAULT_PIXEL_SETTINGS);
    });

    const unsubscribePixels = api.subscribeToPixelSettings((liveSettings) => {
      setPixelSettings(liveSettings);
      initPixels(liveSettings);
    });

    // Ensure Cloud Firestore has categories, products and hero slides seeded for universal access
    seedCatalogToCloudIfEmpty(INITIAL_CATEGORIES, INITIAL_PRODUCTS);
    seedHeroSlidesIfEmpty(INITIAL_HERO_SLIDES);

    // Live Real-Time Listener: Automatically syncs new products to ALL visitors across ALL devices
    const unsubscribeProducts = subscribeToLiveProducts((liveProds) => {
      if (liveProds && liveProds.length > 0) {
        setProducts(liveProds);
        setIsLoadingProducts(false);
        try {
          localStorage.setItem('fa_catalog_products', JSON.stringify(liveProds));
        } catch {}
      }
    });

    // Live Real-Time Listener: Automatically syncs new categories to ALL visitors across ALL devices
    const unsubscribeCategories = subscribeToLiveCategories((liveCats) => {
      if (liveCats && liveCats.length > 0) {
        const filtered = liveCats.filter((c: any) => !['sarees', 'abayas', 'accessories', 'kurtis', 'dresses'].includes(c.id));
        setCategories(filtered);
        try {
          localStorage.setItem('fa_catalog_categories', JSON.stringify(filtered));
        } catch {}
      }
    });

    // Live Real-Time Listener: Automatically syncs hero slider changes to ALL visitors across ALL devices
    const unsubscribeHeroSlides = subscribeToLiveHeroSlides((liveSlides) => {
      if (liveSlides && liveSlides.length > 0) {
        setHeroSlides(liveSlides);
        setIsLoadingHeroSlides(false);
        try {
          localStorage.setItem('fa_hero_slides', JSON.stringify(liveSlides));
        } catch {}
      }
    });

    return () => {
      unsubscribePixels();
      unsubscribeProducts();
      unsubscribeCategories();
      unsubscribeHeroSlides();
    };
  }, [reloadDistricts, reloadCategories, reloadProducts, reloadHeroSlides]);

  // Track PageView on view navigation changes (storefront views only)
  useEffect(() => {
    if (activeView === 'admin') return;
    if (isInitialPageViewRef.current) {
      isInitialPageViewRef.current = false;
      return;
    }
    trackPageView();
  }, [activeView]);

  // Auth operations
  const loginCustomer = useCallback(async (email: string, pass: string) => {
    const cleanEmail = email.toLowerCase().trim();
    if (!cleanEmail || !pass) {
      throw new Error('Please provide both email and password.');
    }

    // 1. First, authenticate against Cloud Firestore (Allows login from ANY device, phone, laptop, or Netlify)
    try {
      const cloudUser = await loginCustomerFromCloud(cleanEmail, pass);
      if (cloudUser) {
        saveLocalUserRecord(cloudUser, pass);
        setCurrentUser(cloudUser);
        setIsAuthModalOpen(false);
        showToast(`Welcome back, ${cloudUser.name || cloudUser.email}!`);
        return;
      }
    } catch (cloudErr: any) {
      // If the error was incorrect password, throw immediately
      if (cloudErr?.message && cloudErr.message.toLowerCase().includes('incorrect password')) {
        throw cloudErr;
      }
    }

    // 2. Check local storage accounts (instant login if offline)
    const localUsers = getLocalUsers();
    const matchedLocal = localUsers.find(r => r.user.email.toLowerCase().trim() === cleanEmail);
    if (matchedLocal && matchedLocal.password === pass) {
      setCurrentUser(matchedLocal.user);
      setIsAuthModalOpen(false);
      showToast(`Welcome back, ${matchedLocal.user.name || matchedLocal.user.email}!`);
      return;
    }

    // 3. Try Firebase Auth (Client-side directly to Google Firebase)
    let firebaseUser: User | null = null;
    try {
      const cred = await signInWithEmailAndPassword(auth, cleanEmail, pass);
      if (cred.user) {
        firebaseUser = {
          id: cred.user.uid as any,
          uid: cred.user.uid,
          email: cred.user.email || cleanEmail,
          name: cred.user.displayName || matchedLocal?.user.name || cleanEmail.split('@')[0],
          phone: matchedLocal?.user.phone || '',
          role: 'customer',
        };
      }
    } catch (firebaseErr: any) {
      const code = firebaseErr?.code;
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        // Will check backend API and local password before erroring
      }
    }

    if (firebaseUser) {
      try {
        await api.firebaseSync({
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          name: firebaseUser.name,
        });
      } catch {}
      saveLocalUserRecord(firebaseUser, pass);
      setCurrentUser(firebaseUser);
      setIsAuthModalOpen(false);
      showToast(`Welcome back, ${firebaseUser.name || firebaseUser.email}!`);
      return;
    }

    // 4. Fallback: Try Backend API (/api/auth/login)
    try {
      const res = await api.login({ email: cleanEmail, password: pass });
      if (res?.user) {
        saveLocalUserRecord(res.user, pass);
        setCurrentUser(res.user);
        setIsAuthModalOpen(false);
        showToast(`Welcome back, ${res.user.name || res.user.email}!`);
        return;
      }
    } catch (apiErr: any) {
      if (apiErr.message && !apiErr.message.includes('non-JSON') && !apiErr.message.includes('unavailable')) {
        throw apiErr;
      }
    }

    if (matchedLocal) {
      throw new Error('Incorrect password. Please check your password and try again.');
    }

    throw new Error('No account found with this email or password incorrect. Please register an account.');
  }, [showToast]);

  const registerCustomer = useCallback(async (email: string, pass: string, name?: string, phone?: string) => {
    const cleanEmail = email.toLowerCase().trim();
    if (!cleanEmail || !pass) {
      throw new Error('Please provide both email and password.');
    }
    if (pass.length < 6) {
      throw new Error('Password must be at least 6 characters long.');
    }

    // 1. Immediately register in Cloud Firestore (Enables login from ANY device, phone, or computer)
    try {
      const cloudUser = await registerCustomerInCloud(cleanEmail, pass, name, phone);
      saveLocalUserRecord(cloudUser, pass);
      setCurrentUser(cloudUser);
      setIsAuthModalOpen(false);
      showToast('Registration successful! Welcome to Friends Apparel.');

      // Also register in Firebase Auth and local/api in the background
      try {
        await createUserWithEmailAndPassword(auth, cleanEmail, pass);
      } catch {}
      try {
        await api.register({ email: cleanEmail, password: pass, name, phone });
      } catch {}

      return;
    } catch (cloudErr: any) {
      if (cloudErr?.message && cloudErr.message.toLowerCase().includes('already exists')) {
        throw cloudErr;
      }
      console.warn('Cloud registration error, proceeding with fallbacks:', cloudErr);
    }

    let createdUser: User | null = null;

    // 2. Fallback: Firebase Authentication (Client-side)
    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, pass);
      if (cred.user) {
        if (name?.trim()) {
          try {
            await updateProfile(cred.user, { displayName: name.trim() });
          } catch {}
        }
        createdUser = {
          id: cred.user.uid as any,
          uid: cred.user.uid,
          email: cred.user.email || cleanEmail,
          name: name?.trim() || cred.user.displayName || cleanEmail.split('@')[0],
          phone: phone?.trim() || '',
          role: 'customer',
          createdAt: new Date().toISOString(),
        };
      }
    } catch (firebaseErr: any) {
      const code = firebaseErr?.code;
      if (code === 'auth/email-already-in-use') {
        throw new Error('An account with this email already exists. Please sign in instead.');
      } else if (code === 'auth/weak-password') {
        throw new Error('Password must be at least 6 characters long.');
      } else if (code === 'auth/invalid-email') {
        throw new Error('Please enter a valid email address.');
      }
    }

    // If Firebase Auth succeeded:
    if (createdUser) {
      try {
        await api.firebaseSync({
          uid: createdUser.uid,
          email: createdUser.email,
          name: createdUser.name,
        });
      } catch {}
      saveLocalUserRecord(createdUser, pass);
      setCurrentUser(createdUser);
      setIsAuthModalOpen(false);
      showToast('Registration successful! Welcome to Friends Apparel.');
      return;
    }

    // 3. Fallback: Try backend API (/api/auth/register)
    try {
      const res = await api.register({ email: cleanEmail, password: pass, name, phone });
      if (res?.user) {
        saveLocalUserRecord(res.user, pass);
        setCurrentUser(res.user);
        setIsAuthModalOpen(false);
        showToast('Registration successful! Welcome to Friends Apparel.');
        return;
      }
    } catch (apiErr: any) {
      if (apiErr.message && !apiErr.message.includes('non-JSON') && !apiErr.message.includes('unavailable')) {
        throw apiErr;
      }
    }

    // 4. Fallback: Local customer account storage
    const localUsers = getLocalUsers();
    const existing = localUsers.find(r => r.user.email.toLowerCase().trim() === cleanEmail);
    if (existing) {
      throw new Error('An account with this email already exists. Please sign in instead.');
    }

    const localUser: User = {
      id: ('usr-' + Date.now()) as any,
      uid: 'usr-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
      email: cleanEmail,
      name: name?.trim() || cleanEmail.split('@')[0],
      phone: phone?.trim() || '',
      role: 'customer',
      createdAt: new Date().toISOString(),
    };

    saveLocalUserRecord(localUser, pass);
    setCurrentUser(localUser);
    setIsAuthModalOpen(false);
    showToast('Registration successful! Welcome to Friends Apparel.');
  }, [showToast]);

  const googleSignIn = useCallback(async () => {
    try {
      const result = await signInWithPopup(auth, googleAuthProvider);
      const user = result.user;
      let userData: User = {
        id: user.uid as any,
        uid: user.uid,
        email: user.email || '',
        name: user.displayName || user.email?.split('@')[0] || 'Customer',
        role: 'customer',
      };
      try {
        const res = await api.firebaseSync({
          uid: user.uid,
          email: user.email || '',
          name: user.displayName || '',
        });
        if (res?.user) {
          userData = res.user;
        }
      } catch {}
      saveLocalUserRecord(userData);
      setCurrentUser(userData);
      setIsAuthModalOpen(false);
      showToast(`Signed in as ${user.displayName || user.email}`);
    } catch (err: any) {
      console.error('Google sign in error:', err);
      let errorMsg = err?.message || 'Google sign-in failed';
      if (err?.code === 'auth/unauthorized-domain' || err?.message?.includes('unauthorized-domain')) {
        errorMsg = 'auth/unauthorized-domain: friendsapparel.shop domain needs to be added to Authorized Domains in Firebase Console -> Authentication -> Settings.';
      }
      showToast(errorMsg);
      throw err;
    }
  }, [showToast]);

  const customerLogout = useCallback(() => {
    setCurrentUser(null);
    try {
      firebaseSignOut(auth);
    } catch (e) {
      console.error(e);
    }
    showToast('You have been logged out.');
  }, [showToast]);

  // Cart operations
  const addToCart = useCallback((product: Product, size: string, color: string, quantity = 1) => {
    setCart(prev => {
      const existingIndex = prev.findIndex(
        item => item.product.id === product.id && item.size === size && item.color === color
      );
      if (existingIndex > -1) {
        const next = [...prev];
        next[existingIndex].quantity += quantity;
        return next;
      }
      return [...prev, { product, size, color, quantity }];
    });
    trackAddToCart(product, quantity);
    showToast(`Added "${product.name}" to cart`);
  }, [showToast]);

  const updateCartQuantity = useCallback((index: number, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(index);
      return;
    }
    setCart(prev => {
      const next = [...prev];
      if (next[index]) {
        next[index].quantity = quantity;
      }
      return next;
    });
  }, []);

  const removeFromCart = useCallback((index: number) => {
    setCart(prev => prev.filter((_, i) => i !== index));
    showToast('Item removed from cart');
  }, [showToast]);

  const clearCart = useCallback(() => {
    setCart([]);
  }, []);

  const cartSubtotal = cart.reduce((sum, item) => sum + (item.product.price * item.quantity), 0);
  const cartItemCount = cart.reduce((sum, item) => sum + item.quantity, 0);

  // Wishlist inert stub
  const wishlist: string[] = [];
  const toggleWishlist = useCallback((_productId: string) => {}, []);

  const adminLogout = useCallback(() => {
    localStorage.removeItem('fa_admin_token');
    setIsAdminLoggedIn(false);
    showToast('Admin logged out');
  }, [showToast]);

  const updatePixelSettings = useCallback(async (newSettings: PixelSettings) => {
    const saved = await api.savePixelSettings(newSettings);
    setPixelSettings(saved);
    initPixels(saved);
    return saved;
  }, []);

  return (
    <ShopContext.Provider
      value={{
        products,
        categories,
        isLoadingProducts,
        reloadProducts,
        reloadCategories,
        heroSlides,
        isLoadingHeroSlides,
        reloadHeroSlides,
        districts,
        isLoadingDistricts,
        reloadDistricts,
        cart,
        addToCart,
        updateCartQuantity,
        removeFromCart,
        clearCart,
        cartSubtotal,
        cartItemCount,
        isCartOpen,
        setIsCartOpen,
        isCheckoutOpen,
        setIsCheckoutOpen,
        isOrderTrackerOpen,
        setIsOrderTrackerOpen,
        trackingOrderQuery,
        setTrackingOrderQuery,
        openOrderTracker,
        quickViewProduct,
        setQuickViewProduct,
        openProductDetail,
        currentOrder,
        setCurrentOrder,
        activeView,
        setActiveView: handleSetActiveView,
        searchQuery,
        setSearchQuery,
        selectedCategory,
        setSelectedCategory,
        sortBy,
        setSortBy,
        selectedSize,
        setSelectedSize,
        wishlist,
        toggleWishlist,
        toast,
        toastMessage: toast,
        showToast,
        currentUser,
        isAuthModalOpen,
        setIsAuthModalOpen,
        authModalTab,
        setAuthModalTab,
        loginCustomer,
        registerCustomer,
        googleSignIn,
        customerLogout,
        isAdminLoggedIn,
        setIsAdminLoggedIn,
        adminLogout,
        pixelSettings,
        updatePixelSettings,
      }}
    >
      {children}
    </ShopContext.Provider>
  );
};

export const useShop = () => {
  const context = useContext(ShopContext);
  if (!context) throw new Error('useShop must be used within a ShopProvider');
  return context;
};
