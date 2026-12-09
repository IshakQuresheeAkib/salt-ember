"use client";

import {
  Flame,
  ImagePlus,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { AdminShell } from "@/components/admin/admin-shell";
import {
  formatMenuItemPrice,
  slugifyMenuText,
  type AdminMenuResponseDto,
  type CloudinaryUploadSignatureDto,
  type MenuCategoryDto,
  type MenuItemDto,
} from "@/shared/menu";

interface VariantDraft {
  id?: string;
  label: string;
  priceBdt: string;
  isDefault: boolean;
  isAvailable: boolean;
}

interface CategoryFormState {
  id: string | null;
  name: string;
  slug: string;
  shortName: string;
  description: string;
  pageReference: string;
  sortOrder: string;
  isActive: boolean;
}

interface DishFormState {
  id: string | null;
  categoryId: string;
  name: string;
  slug: string;
  description: string;
  portion: string;
  basePriceBdt: string;
  imageUrl: string;
  isPopular: boolean;
  isSpicy: boolean;
  isAvailable: boolean;
  sortOrder: string;
  variants: VariantDraft[];
}

function emptyCategoryForm(nextSort: number): CategoryFormState {
  return {
    id: null,
    name: "",
    slug: "",
    shortName: "",
    description: "",
    pageReference: "",
    sortOrder: String(nextSort),
    isActive: true,
  };
}

function emptyDishForm(defaultCategoryId: string, nextSort: number): DishFormState {
  return {
    id: null,
    categoryId: defaultCategoryId,
    name: "",
    slug: "",
    description: "",
    portion: "",
    basePriceBdt: "",
    imageUrl: "",
    isPopular: false,
    isSpicy: false,
    isAvailable: true,
    sortOrder: String(nextSort),
    variants: [],
  };
}

function AdminMenuManager() {
  const router = useRouter();
  const [menu, setMenu] = useState<AdminMenuResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [availabilityFilter, setAvailabilityFilter] = useState<"all" | "available" | "sold_out">("all");
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [categoryModal, setCategoryModal] = useState<CategoryFormState | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  const [categoryError, setCategoryError] = useState<string | null>(null);

  const [dishModal, setDishModal] = useState<DishFormState | null>(null);
  const [savingDish, setSavingDish] = useState(false);
  const [dishError, setDishError] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);

  const loadMenu = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/menu", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      if (!res.ok) {
        setNotice({ ok: false, text: "Could not load menu catalog." });
        return;
      }
      const data = (await res.json()) as AdminMenuResponseDto;
      setMenu(data);
    } catch {
      setNotice({ ok: false, text: "Network error while loading menu catalog." });
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetch("/api/admin/menu", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!active || controller.signal.aborted) return;
        if (res.status === 401) {
          router.replace("/admin/login");
          return;
        }
        if (!res.ok) {
          setNotice({ ok: false, text: "Could not load menu catalog." });
          return;
        }
        const data = (await res.json()) as AdminMenuResponseDto;
        if (!active || controller.signal.aborted) return;
        setMenu(data);
      })
      .catch(() => {
        if (active && !controller.signal.aborted) {
          setNotice({ ok: false, text: "Network error while loading menu catalog." });
        }
      })
      .finally(() => {
        if (active && !controller.signal.aborted) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [router]);

  useEffect(() => {
    if (!categoryModal && !dishModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCategoryModal(null);
        setDishModal(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [categoryModal, dishModal]);

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of menu?.items ?? []) {
      map.set(item.categoryId, (map.get(item.categoryId) ?? 0) + 1);
    }
    return map;
  }, [menu]);

  const categoryNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of menu?.categories ?? []) {
      map.set(cat.id, cat.name);
    }
    return map;
  }, [menu]);

  const filteredItems = useMemo(() => {
    const items = menu?.items ?? [];
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (selectedCategoryId !== "all" && item.categoryId !== selectedCategoryId) return false;
      if (availabilityFilter === "available" && !item.isAvailable) return false;
      if (availabilityFilter === "sold_out" && item.isAvailable) return false;
      if (q) {
        const hay = `${item.name} ${item.slug} ${item.description ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [menu, selectedCategoryId, availabilityFilter, search]);

  async function handleQuickAvailability(item: MenuItemDto) {
    setBusyId(item.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/dishes/${encodeURIComponent(item.id)}/availability`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isAvailable: !item.isAvailable }),
      });
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        dish?: MenuItemDto;
        revalidated?: boolean;
        message?: string;
        error?: string;
      } | null;
      if (!res.ok || !body?.dish) {
        setNotice({ ok: false, text: body?.message ?? body?.error ?? "Could not toggle availability." });
        return;
      }
      setMenu((prev) =>
        prev
          ? { ...prev, items: prev.items.map((d) => (d.id === body.dish!.id ? body.dish! : d)) }
          : prev,
      );
      setNotice({
        ok: true,
        text: `${body.dish.name} marked ${body.dish.isAvailable ? "Available" : "Sold Out"}${
          body.revalidated ? " · Storefront updated" : ""
        }.`,
      });
    } catch {
      setNotice({ ok: false, text: "Network error while toggling availability." });
    } finally {
      setBusyId(null);
    }
  }

  function openEditCategory(cat: MenuCategoryDto) {
    setCategoryError(null);
    setCategoryModal({
      id: cat.id,
      name: cat.name,
      slug: cat.slug,
      shortName: cat.shortName ?? "",
      description: cat.description,
      pageReference: cat.pageReference,
      sortOrder: String(cat.sortOrder),
      isActive: cat.isActive,
    });
  }

  async function handleSaveCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!categoryModal) return;
    setCategoryError(null);
    setSavingCategory(true);
    try {
      const payload = {
        name: categoryModal.name.trim(),
        slug: (categoryModal.slug.trim() || slugifyMenuText(categoryModal.name)) || undefined,
        shortName: categoryModal.shortName.trim() || null,
        description: categoryModal.description.trim(),
        pageReference: categoryModal.pageReference.trim(),
        sortOrder: Math.max(0, Math.trunc(Number(categoryModal.sortOrder) || 0)),
        isActive: categoryModal.isActive,
      };
      const isEdit = categoryModal.id !== null;
      const res = await fetch(
        isEdit
          ? `/api/admin/categories/${encodeURIComponent(categoryModal.id!)}`
          : "/api/admin/categories",
        {
          method: isEdit ? "PATCH" : "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        category?: MenuCategoryDto;
        revalidated?: boolean;
        message?: string;
        error?: string;
      } | null;
      if (!res.ok || !body?.category) {
        setCategoryError(body?.message ?? body?.error ?? "Could not save category.");
        return;
      }
      setCategoryModal(null);
      await loadMenu();
      setNotice({
        ok: true,
        text: `Category "${body.category.name}" ${isEdit ? "updated" : "created"}${
          body.revalidated ? " · Storefront refreshed" : ""
        }.`,
      });
    } catch {
      setCategoryError("Network error while saving category.");
    } finally {
      setSavingCategory(false);
    }
  }

  async function handleDeleteCategory(cat: MenuCategoryDto) {
    if (!window.confirm(`Delete category "${cat.name}"? This only works when it has no dishes.`)) {
      return;
    }
    setBusyId(cat.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/categories/${encodeURIComponent(cat.id)}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        message?: string;
        error?: string;
      } | null;
      if (!res.ok) {
        setNotice({ ok: false, text: body?.message ?? body?.error ?? "Could not delete category." });
        return;
      }
      if (selectedCategoryId === cat.id) setSelectedCategoryId("all");
      await loadMenu();
      setNotice({ ok: true, text: `Category "${cat.name}" deleted.` });
    } catch {
      setNotice({ ok: false, text: "Network error while deleting category." });
    } finally {
      setBusyId(null);
    }
  }

  function openEditDish(item: MenuItemDto) {
    setDishError(null);
    setDishModal({
      id: item.id,
      categoryId: item.categoryId,
      name: item.name,
      slug: item.slug,
      description: item.description ?? "",
      portion: item.portion ?? "",
      basePriceBdt: String(item.basePriceBdt),
      imageUrl: item.imageUrl ?? "",
      isPopular: item.isPopular,
      isSpicy: item.isSpicy,
      isAvailable: item.isAvailable,
      sortOrder: String(item.sortOrder),
      variants: item.variants.map((v) => ({
        id: v.id,
        label: v.label,
        priceBdt: String(v.priceBdt),
        isDefault: v.isDefault,
        isAvailable: v.isAvailable,
      })),
    });
  }

  async function handleCloudinaryUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !dishModal) return;

    setDishError(null);
    setUploadingImage(true);
    try {
      const signRes = await fetch("/api/admin/uploads/sign", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (signRes.status === 401) {
        router.replace("/admin/login");
        return;
      }
      const signBody = (await signRes.json().catch(() => null)) as
        | (CloudinaryUploadSignatureDto & { message?: string; error?: string })
        | null;
      if (!signRes.ok || !signBody?.uploadUrl) {
        setDishError(
          signBody?.message ?? signBody?.error ?? "Cloudinary signing failed. You can paste an image URL instead.",
        );
        return;
      }

      const formData = new FormData();
      formData.append("file", file);
      formData.append("api_key", signBody.apiKey);
      formData.append("timestamp", String(signBody.timestamp));
      formData.append("signature", signBody.signature);
      formData.append("folder", signBody.folder);

      const uploadRes = await fetch(signBody.uploadUrl, {
        method: "POST",
        body: formData,
      });
      const uploadBody = (await uploadRes.json().catch(() => null)) as {
        secure_url?: string;
        error?: { message?: string };
      } | null;
      if (!uploadRes.ok || !uploadBody?.secure_url) {
        setDishError(uploadBody?.error?.message ?? "Cloudinary image upload failed.");
        return;
      }
      setDishModal((prev) => (prev ? { ...prev, imageUrl: uploadBody.secure_url! } : prev));
    } catch {
      setDishError("Network error while uploading image to Cloudinary.");
    } finally {
      setUploadingImage(false);
    }
  }

  async function handleSaveDish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dishModal) return;
    setDishError(null);
    setSavingDish(true);
    try {
      const variantsPayload = dishModal.variants.map((v, idx) => ({
        ...(v.id ? { id: v.id } : {}),
        label: v.label.trim(),
        priceBdt: Math.max(0, Math.trunc(Number(v.priceBdt))),
        isDefault: v.isDefault,
        isAvailable: v.isAvailable,
        sortOrder: idx,
      }));

      const computedBasePrice =
        variantsPayload.length > 0
          ? Math.min(...variantsPayload.map((v) => v.priceBdt))
          : Math.max(0, Math.trunc(Number(dishModal.basePriceBdt)));

      const payload = {
        categoryId: dishModal.categoryId,
        name: dishModal.name.trim(),
        slug: (dishModal.slug.trim() || slugifyMenuText(dishModal.name)) || undefined,
        description: dishModal.description.trim() || null,
        portion: dishModal.portion.trim() || null,
        basePriceBdt: computedBasePrice,
        imageUrl: dishModal.imageUrl.trim() || null,
        isPopular: dishModal.isPopular,
        isSpicy: dishModal.isSpicy,
        isAvailable: dishModal.isAvailable,
        sortOrder: Math.max(0, Math.trunc(Number(dishModal.sortOrder) || 0)),
      };

      const isEdit = dishModal.id !== null;
      const dishRes = await fetch(
        isEdit ? `/api/admin/dishes/${encodeURIComponent(dishModal.id!)}` : "/api/admin/dishes",
        {
          method: isEdit ? "PATCH" : "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (dishRes.status === 401) {
        router.replace("/admin/login");
        return;
      }
      const dishBody = (await dishRes.json().catch(() => null)) as {
        dish?: MenuItemDto;
        revalidated?: boolean;
        message?: string;
        error?: string;
      } | null;
      if (!dishRes.ok || !dishBody?.dish) {
        setDishError(dishBody?.message ?? dishBody?.error ?? "Could not save dish.");
        return;
      }

      const savedDishId = dishBody.dish.id;
      if (!isEdit) {
        setDishModal((prev) => (prev ? { ...prev, id: savedDishId, slug: dishBody.dish!.slug } : prev));
      }
      let revalidated = dishBody.revalidated;
      if (isEdit || variantsPayload.length > 0) {
        const varRes = await fetch(`/api/admin/dishes/${encodeURIComponent(savedDishId)}/variants`, {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ variants: variantsPayload }),
        });
        const varBody = (await varRes.json().catch(() => null)) as {
          revalidated?: boolean;
          message?: string;
          error?: string;
        } | null;
        if (!varRes.ok) {
          setDishError(
            `Dish saved, but variants failed: ${varBody?.message ?? varBody?.error ?? "Invalid variants"}`,
          );
          await loadMenu();
          return;
        }
        revalidated = varBody?.revalidated ?? revalidated;
      }

      setDishModal(null);
      await loadMenu();
      setNotice({
        ok: true,
        text: `Dish "${dishBody.dish.name}" ${isEdit ? "updated" : "created"}${
          revalidated ? " · Storefront refreshed" : ""
        }.`,
      });
    } catch {
      setDishError("Network error while saving dish.");
    } finally {
      setSavingDish(false);
    }
  }

  async function handleDeleteDish(item: MenuItemDto) {
    if (!window.confirm(`Delete "${item.name}"? Past orders keep their dish snapshot safely.`)) {
      return;
    }
    setBusyId(item.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/dishes/${encodeURIComponent(item.id)}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      if (!res.ok) {
        setNotice({ ok: false, text: "Could not delete dish." });
        return;
      }
      await loadMenu();
      setNotice({ ok: true, text: `Dish "${item.name}" deleted.` });
    } catch {
      setNotice({ ok: false, text: "Network error while deleting dish." });
    } finally {
      setBusyId(null);
    }
  }

  function addVariantRow() {
    setDishModal((prev) => {
      if (!prev) return prev;
      const isFirst = prev.variants.length === 0;
      return {
        ...prev,
        variants: [
          ...prev.variants,
          {
            label: isFirst ? '10"' : '12"',
            priceBdt: prev.basePriceBdt || "0",
            isDefault: isFirst,
            isAvailable: true,
          },
        ],
      };
    });
  }

  function removeVariantRow(index: number) {
    setDishModal((prev) => {
      if (!prev) return prev;
      const next = prev.variants.filter((_, i) => i !== index);
      if (next.length > 0 && !next.some((v) => v.isDefault)) {
        next[0] = { ...next[0], isDefault: true };
      }
      return { ...prev, variants: next };
    });
  }

  const categories = menu?.categories ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-[var(--font-title)] text-3xl text-foreground">Menu CMS</h1>
          <p className="text-xs text-muted-foreground">
            {categories.length} categories · {menu?.items.length ?? 0} dishes · Changes refresh the live storefront immediately
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setCategoryError(null);
              setCategoryModal(emptyCategoryForm(categories.length));
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border/60 bg-surface px-3.5 py-2 text-xs font-semibold text-foreground transition-colors hover:border-orange"
          >
            <Plus className="h-3.5 w-3.5" />
            New Category
          </button>
          <button
            type="button"
            disabled={categories.length === 0}
            onClick={() => {
              setDishError(null);
              const targetCat =
                selectedCategoryId !== "all" ? selectedCategoryId : categories[0]?.id ?? "";
              setDishModal(emptyDishForm(targetCat, (categoryCounts.get(targetCat) ?? 0)));
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            New Dish
          </button>
        </div>
      </div>

      {notice && (
        <div
          role={notice.ok ? "status" : "alert"}
          aria-live="polite"
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm text-foreground ${
            notice.ok ? "border-silver/50 bg-surface" : "border-orange bg-orange/15"
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="cursor-pointer text-xs underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-border/30 bg-surface p-10 text-center text-sm text-muted-foreground">
          Loading menu catalog...
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-[240px_minmax(0,1fr)] lg:grid-cols-[260px_minmax(0,1fr)]">
          {/* Categories Sidebar */}
          <aside className="space-y-2 rounded-2xl border border-border/40 bg-surface p-3.5">
            <h2 className="px-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Categories
            </h2>
            <button
              type="button"
              onClick={() => setSelectedCategoryId("all")}
              className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition-colors ${
                selectedCategoryId === "all"
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground/85 hover:bg-background"
              }`}
            >
              <span>All Dishes</span>
              <span className="font-mono">{menu?.items.length ?? 0}</span>
            </button>

            <ul className="space-y-1">
              {categories.map((cat) => {
                const active = selectedCategoryId === cat.id;
                const count = categoryCounts.get(cat.id) ?? 0;
                return (
                  <li key={cat.id} className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSelectedCategoryId(cat.id)}
                      className={`flex min-w-0 flex-1 cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                        active
                          ? "bg-primary text-primary-foreground"
                          : "text-foreground/85 hover:bg-background"
                      }`}
                    >
                      <span className="truncate">
                        {cat.name}
                        {!cat.isActive ? " (Hidden)" : ""}
                      </span>
                      <span className="ml-2 shrink-0 font-mono text-[11px] opacity-80">{count}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Edit ${cat.name}`}
                      onClick={() => openEditCategory(cat)}
                      className="cursor-pointer rounded p-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${cat.name}`}
                      disabled={busyId === cat.id}
                      onClick={() => handleDeleteCategory(cat)}
                      className="cursor-pointer rounded p-1.5 text-muted-foreground hover:bg-background hover:text-orange disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          {/* Dishes Pane */}
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-border/40 bg-surface p-3">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter dishes by name, slug, or description..."
                  aria-label="Search dishes"
                  className="w-full rounded-lg border border-border/50 bg-background py-2 pr-3 pl-9 text-xs text-foreground placeholder:text-muted-foreground/70"
                />
              </div>
              <select
                aria-label="Availability filter"
                value={availabilityFilter}
                onChange={(e) =>
                  setAvailabilityFilter(e.target.value as "all" | "available" | "sold_out")
                }
                className="w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-xs text-foreground sm:w-auto"
              >
                <option value="all">All Availability</option>
                <option value="available">Available Only</option>
                <option value="sold_out">Sold Out Only</option>
              </select>
            </div>

            {filteredItems.length === 0 ? (
              <div className="rounded-2xl border border-border/30 bg-surface p-10 text-center text-sm text-muted-foreground">
                No dishes match this filter.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredItems.map((item) => {
                  const isBusy = busyId === item.id;
                  return (
                    <article
                      key={item.id}
                      className={`flex flex-col gap-3 rounded-xl border bg-surface p-3.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between ${
                        item.isAvailable ? "border-border/40" : "border-orange/60 opacity-85"
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-border/30 bg-background">
                          {item.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={item.imageUrl}
                              alt={item.name}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-[10px] text-muted-foreground">
                              No img
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="truncate text-sm font-semibold text-foreground">
                              {item.name}
                            </h3>
                            {item.isPopular && (
                              <span className="inline-flex items-center gap-0.5 rounded-full border border-orange/60 bg-orange/15 px-1.5 py-0.5 text-[10px] font-semibold text-foreground">
                                <Sparkles className="h-2.5 w-2.5 text-orange" />
                                Popular
                              </span>
                            )}
                            {item.isSpicy && (
                              <span className="inline-flex items-center gap-0.5 rounded-full border border-orange/60 bg-background px-1.5 py-0.5 text-[10px] font-semibold text-orange">
                                <Flame className="h-2.5 w-2.5" />
                                Spicy
                              </span>
                            )}
                            {item.variants.length > 0 && (
                              <span className="rounded-full border border-border/50 bg-background px-2 py-0.5 text-[10px] text-muted-foreground">
                                {item.variants.length} sizes
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {categoryNameById.get(item.categoryId) ?? item.categoryId}
                            {" · "}
                            <span className="font-mono font-semibold text-foreground">
                              {formatMenuItemPrice(item)}
                            </span>
                            {item.portion ? ` · ${item.portion}` : ""}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2 sm:justify-start">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleQuickAvailability(item)}
                          className={`cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                            item.isAvailable
                              ? "border-silver/50 bg-silver/15 text-foreground hover:border-orange"
                              : "border-orange bg-orange/20 text-foreground hover:bg-orange/30"
                          }`}
                        >
                          {item.isAvailable ? "In Stock" : "Sold Out"}
                        </button>
                        <button
                          type="button"
                          aria-label={`Edit ${item.name}`}
                          onClick={() => openEditDish(item)}
                          className="cursor-pointer rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs font-medium text-foreground hover:border-orange"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${item.name}`}
                          disabled={isBusy}
                          onClick={() => handleDeleteDish(item)}
                          className="cursor-pointer rounded-lg border border-border/40 p-1.5 text-muted-foreground hover:border-orange hover:text-orange disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Category Modal */}
      {categoryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="category-modal-title"
            className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-border/60 bg-surface p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 id="category-modal-title" className="text-lg font-semibold text-foreground">
                {categoryModal.id ? "Edit Category" : "New Category"}
              </h2>
              <button
                type="button"
                aria-label="Close category modal"
                onClick={() => setCategoryModal(null)}
                className="cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCategory} className="mt-4 space-y-3.5 text-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block font-medium text-foreground">Name *</label>
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={categoryModal.name}
                    onChange={(e) =>
                      setCategoryModal((p) => (p ? { ...p, name: e.target.value } : p))
                    }
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-sm text-foreground"
                  />
                </div>
                <div>
                  <label className="block font-medium text-foreground">Short Tab Label</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={categoryModal.shortName}
                    onChange={(e) =>
                      setCategoryModal((p) => (p ? { ...p, shortName: e.target.value } : p))
                    }
                    placeholder="Mobile tab short name"
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-sm text-foreground"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block font-medium text-foreground">Slug</label>
                  <input
                    type="text"
                    maxLength={80}
                    value={categoryModal.slug}
                    onChange={(e) =>
                      setCategoryModal((p) => (p ? { ...p, slug: e.target.value } : p))
                    }
                    placeholder="Auto from name"
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 font-mono text-xs text-foreground"
                  />
                </div>
                <div>
                  <label className="block font-medium text-foreground">Page Reference</label>
                  <input
                    type="text"
                    maxLength={60}
                    value={categoryModal.pageReference}
                    onChange={(e) =>
                      setCategoryModal((p) => (p ? { ...p, pageReference: e.target.value } : p))
                    }
                    placeholder="e.g., Page 1"
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-xs text-foreground"
                  />
                </div>
                <div>
                  <label className="block font-medium text-foreground">Sort Order</label>
                  <input
                    type="number"
                    min={0}
                    value={categoryModal.sortOrder}
                    onChange={(e) =>
                      setCategoryModal((p) => (p ? { ...p, sortOrder: e.target.value } : p))
                    }
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 font-mono text-xs text-foreground"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-foreground">Description</label>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={categoryModal.description}
                  onChange={(e) =>
                    setCategoryModal((p) => (p ? { ...p, description: e.target.value } : p))
                  }
                  className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={categoryModal.isActive}
                  onChange={(e) =>
                    setCategoryModal((p) => (p ? { ...p, isActive: e.target.checked } : p))
                  }
                  className="accent-orange"
                />
                Visible on storefront
              </label>

              {categoryError && (
                <p role="alert" className="rounded-lg border border-orange bg-orange/15 px-3 py-2 text-xs text-foreground">
                  {categoryError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCategoryModal(null)}
                  className="cursor-pointer rounded-lg border border-border/50 px-3.5 py-2 text-xs font-medium text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingCategory}
                  className="cursor-pointer rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                >
                  {savingCategory ? "Saving..." : "Save Category"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Dish + Variants + Cloudinary Modal */}
      {dishModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-background/80 p-4 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="dish-modal-title"
            className="my-auto max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border/60 bg-surface p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 id="dish-modal-title" className="text-lg font-semibold text-foreground">
                {dishModal.id ? "Edit Dish" : "New Dish"}
              </h2>
              <button
                type="button"
                aria-label="Close dish modal"
                onClick={() => setDishModal(null)}
                className="cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveDish} className="mt-4 space-y-4 text-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block font-medium text-foreground">Dish Name *</label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={dishModal.name}
                    onChange={(e) => setDishModal((p) => (p ? { ...p, name: e.target.value } : p))}
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-sm text-foreground"
                  />
                </div>
                <div>
                  <label className="block font-medium text-foreground">Category *</label>
                  <select
                    required
                    value={dishModal.categoryId}
                    onChange={(e) =>
                      setDishModal((p) => (p ? { ...p, categoryId: e.target.value } : p))
                    }
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-sm text-foreground"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block font-medium text-foreground">
                    Base Price (৳) {dishModal.variants.length > 0 ? "(auto min)" : "*"}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    required={dishModal.variants.length === 0}
                    disabled={dishModal.variants.length > 0}
                    value={dishModal.basePriceBdt}
                    onChange={(e) =>
                      setDishModal((p) => (p ? { ...p, basePriceBdt: e.target.value } : p))
                    }
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 font-mono text-sm text-foreground disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="block font-medium text-foreground">Portion</label>
                  <input
                    type="text"
                    maxLength={60}
                    value={dishModal.portion}
                    onChange={(e) =>
                      setDishModal((p) => (p ? { ...p, portion: e.target.value } : p))
                    }
                    placeholder="e.g., 6 pcs / 1:1"
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-sm text-foreground"
                  />
                </div>
                <div>
                  <label className="block font-medium text-foreground">Sort Order</label>
                  <input
                    type="number"
                    min={0}
                    value={dishModal.sortOrder}
                    onChange={(e) =>
                      setDishModal((p) => (p ? { ...p, sortOrder: e.target.value } : p))
                    }
                    className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 font-mono text-sm text-foreground"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-foreground">Description</label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={dishModal.description}
                  onChange={(e) =>
                    setDishModal((p) => (p ? { ...p, description: e.target.value } : p))
                  }
                  className="mt-1 w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>

              {/* Image URL + Cloudinary Upload */}
              <div className="space-y-2 rounded-xl border border-border/40 bg-background/60 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="font-medium text-foreground">Dish Image</label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-orange bg-orange/15 px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-orange/25">
                    <ImagePlus className="h-3.5 w-3.5 text-orange" />
                    {uploadingImage ? "Uploading..." : "Upload to Cloudinary"}
                    <input
                      type="file"
                      accept="image/*"
                      disabled={uploadingImage}
                      onChange={handleCloudinaryUpload}
                      className="sr-only"
                    />
                  </label>
                </div>
                <input
                  type="text"
                  maxLength={500}
                  value={dishModal.imageUrl}
                  onChange={(e) =>
                    setDishModal((p) => (p ? { ...p, imageUrl: e.target.value } : p))
                  }
                  placeholder="https://res.cloudinary.com/... or /images/..."
                  className="w-full rounded-lg border border-border/50 bg-background px-3 py-2 font-mono text-xs text-foreground"
                />
              </div>

              {/* Badges & Availability */}
              <div className="flex flex-wrap gap-5 text-sm text-foreground">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={dishModal.isAvailable}
                    onChange={(e) =>
                      setDishModal((p) => (p ? { ...p, isAvailable: e.target.checked } : p))
                    }
                    className="accent-orange"
                  />
                  Available
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={dishModal.isPopular}
                    onChange={(e) =>
                      setDishModal((p) => (p ? { ...p, isPopular: e.target.checked } : p))
                    }
                    className="accent-orange"
                  />
                  Popular
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={dishModal.isSpicy}
                    onChange={(e) =>
                      setDishModal((p) => (p ? { ...p, isSpicy: e.target.checked } : p))
                    }
                    className="accent-orange"
                  />
                  Spicy
                </label>
              </div>

              {/* Variants Editor */}
              <div className="space-y-2 rounded-xl border border-border/40 bg-background/60 p-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-semibold text-foreground">Size / Portion Variants</p>
                    <p className="text-[11px] text-muted-foreground">
                      Leave empty for single-price dishes. Add rows for dual/multi-priced items (e.g. 10&quot; / 12&quot;).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addVariantRow}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border/60 px-2.5 py-1 text-xs font-semibold text-foreground hover:border-orange"
                  >
                    <Plus className="h-3 w-3" />
                    Add Size
                  </button>
                </div>

                {dishModal.variants.length > 0 && (
                  <div className="space-y-2 pt-1">
                    {dishModal.variants.map((v, idx) => (
                      <div key={v.id ?? `new-${idx}`} className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          required
                          maxLength={40}
                          placeholder='Label (e.g. 10")'
                          value={v.label}
                          onChange={(e) =>
                            setDishModal((p) =>
                              p
                                ? {
                                    ...p,
                                    variants: p.variants.map((row, i) =>
                                      i === idx ? { ...row, label: e.target.value } : row,
                                    ),
                                  }
                                : p,
                            )
                          }
                          className="min-w-[110px] flex-1 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs text-foreground"
                        />
                        <input
                          type="number"
                          required
                          min={0}
                          step={1}
                          placeholder="Price ৳"
                          value={v.priceBdt}
                          onChange={(e) =>
                            setDishModal((p) =>
                              p
                                ? {
                                    ...p,
                                    variants: p.variants.map((row, i) =>
                                      i === idx ? { ...row, priceBdt: e.target.value } : row,
                                    ),
                                  }
                                : p,
                            )
                          }
                          className="w-24 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 font-mono text-xs text-foreground"
                        />
                        <label className="inline-flex cursor-pointer items-center gap-1 text-xs text-foreground">
                          <input
                            type="radio"
                            name="defaultVariant"
                            checked={v.isDefault}
                            onChange={() =>
                              setDishModal((p) =>
                                p
                                  ? {
                                      ...p,
                                      variants: p.variants.map((row, i) => ({
                                        ...row,
                                        isDefault: i === idx,
                                      })),
                                    }
                                  : p,
                              )
                            }
                            className="accent-orange"
                          />
                          Default
                        </label>
                        <label className="inline-flex cursor-pointer items-center gap-1 text-xs text-foreground">
                          <input
                            type="checkbox"
                            checked={v.isAvailable}
                            onChange={(e) =>
                              setDishModal((p) =>
                                p
                                  ? {
                                      ...p,
                                      variants: p.variants.map((row, i) =>
                                        i === idx ? { ...row, isAvailable: e.target.checked } : row,
                                      ),
                                    }
                                  : p,
                              )
                            }
                            className="accent-orange"
                          />
                          In Stock
                        </label>
                        <button
                          type="button"
                          aria-label={`Remove variant ${v.label || idx + 1}`}
                          onClick={() => removeVariantRow(idx)}
                          className="cursor-pointer rounded p-1 text-muted-foreground hover:text-orange"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {dishError && (
                <p role="alert" className="rounded-lg border border-orange bg-orange/15 px-3 py-2 text-xs text-foreground">
                  {dishError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDishModal(null)}
                  className="cursor-pointer rounded-lg border border-border/50 px-3.5 py-2 text-xs font-medium text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingDish || uploadingImage}
                  className="cursor-pointer rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                >
                  {savingDish ? "Saving..." : "Save Dish"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminMenuPage() {
  return <AdminShell activeNav="menu">{() => <AdminMenuManager />}</AdminShell>;
}
