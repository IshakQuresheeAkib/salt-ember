import { Menu } from "@/components/menu";
import { FoodMenuSection } from "@/components/food-menu-section";
import { HeroSection } from "@/components/hero-section";
import { Footer } from "@/components/footer";
import { MobileBottomNav } from "@/components/mobile-bottom-nav";
import { CartProvider } from "@/components/ordering/cart-provider";
import Testimonials from "@/components/testimonials";
import { siteConfig } from "@/lib/constants/site";
import {
  getCachedMenu,
  toFoodCategoriesAndDishes,
  toOrderableDishes,
} from "@/lib/menu-data";
import { generateMenuStructuredData } from "@/lib/seo-schema";

export const revalidate = 300;

export default async function Home() {
  const menu = await getCachedMenu();
  const { categories, dishes } = toFoodCategoriesAndDishes(menu);
  const orderableDishes = toOrderableDishes(menu);
  const menuStructuredData = {
    "@context": "https://schema.org",
    ...generateMenuStructuredData(categories, dishes, siteConfig),
  };

  return (
    <CartProvider settings={menu.settings} store={menu.store}>
      <main className="min-h-screen overflow-hidden bg-background pb-20 text-foreground desktop:pb-0">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(menuStructuredData).replace(/</g, "\\u003c"),
          }}
        />

        <HeroSection />

        <FoodMenuSection categories={categories} dishes={orderableDishes} />

        <Menu />

        <Testimonials />

        <Footer />
        <MobileBottomNav />
      </main>
    </CartProvider>
  );
}
