CREATE TABLE "menu_categories" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"short_name" text,
	"description" text DEFAULT '' NOT NULL,
	"page_reference" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_categories_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "menu_item_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" text NOT NULL,
	"label" text NOT NULL,
	"price_bdt" integer NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "menu_item_variants_price_non_negative" CHECK ("menu_item_variants"."price_bdt" >= 0)
);
--> statement-breakpoint
CREATE TABLE "menu_items" (
	"id" text PRIMARY KEY NOT NULL,
	"category_id" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"portion" text,
	"base_price_bdt" integer NOT NULL,
	"image_url" text,
	"is_popular" boolean DEFAULT false NOT NULL,
	"is_spicy" boolean DEFAULT false NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_items_slug_unique" UNIQUE("slug"),
	CONSTRAINT "menu_items_base_price_non_negative" CHECK ("menu_items"."base_price_bdt" >= 0)
);
--> statement-breakpoint
CREATE TABLE "restaurant_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"store_status_mode" text DEFAULT 'auto' NOT NULL,
	"closed_message" text,
	"store_hours" jsonb DEFAULT '{"sat":{"open":"11:00","close":"23:00"},"sun":{"open":"11:00","close":"23:00"},"mon":{"open":"11:00","close":"23:00"},"tue":{"open":"11:00","close":"23:00"},"wed":{"open":"11:00","close":"23:00"},"thu":{"open":"11:00","close":"23:00"},"fri":{"open":"14:00","close":"23:00"}}'::jsonb NOT NULL,
	"scc_delivery_fee_bdt" integer DEFAULT 60 NOT NULL,
	"free_delivery_min_bdt" integer,
	"min_order_bdt" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "restaurant_settings_singleton_id" CHECK ("restaurant_settings"."id" = 1),
	CONSTRAINT "restaurant_settings_status_mode_check" CHECK ("restaurant_settings"."store_status_mode" IN ('auto', 'force_open', 'force_closed')),
	CONSTRAINT "restaurant_settings_fees_non_negative" CHECK ("restaurant_settings"."scc_delivery_fee_bdt" >= 0 AND ("restaurant_settings"."free_delivery_min_bdt" IS NULL OR "restaurant_settings"."free_delivery_min_bdt" >= 0) AND "restaurant_settings"."min_order_bdt" >= 0)
);
--> statement-breakpoint
ALTER TABLE "menu_item_variants" ADD CONSTRAINT "menu_item_variants_item_id_menu_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."menu_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_category_id_menu_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."menu_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "menu_item_variants_item_label_uq" ON "menu_item_variants" USING btree ("item_id","label");--> statement-breakpoint
CREATE UNIQUE INDEX "menu_item_variants_one_default_uq" ON "menu_item_variants" USING btree ("item_id") WHERE "menu_item_variants"."is_default" = true;--> statement-breakpoint
CREATE INDEX "menu_items_category_sort_idx" ON "menu_items" USING btree ("category_id","sort_order");