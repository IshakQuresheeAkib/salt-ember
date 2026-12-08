CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone_e164" text NOT NULL,
	"name" text NOT NULL,
	"last_address" text,
	"last_is_scc" boolean,
	"last_scc_ward" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_phone_e164_unique" UNIQUE("phone_e164")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"menu_item_id" text,
	"dish_name_snapshot" text NOT NULL,
	"variant_label_snapshot" text,
	"unit_price_bdt" integer NOT NULL,
	"quantity" smallint NOT NULL,
	"line_total_bdt" integer NOT NULL,
	CONSTRAINT "order_items_amounts_check" CHECK ("order_items"."quantity" > 0 AND "order_items"."unit_price_bdt" >= 0 AND "order_items"."line_total_bdt" = "order_items"."unit_price_bdt" * "order_items"."quantity")
);
--> statement-breakpoint
CREATE TABLE "order_status_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"from_status" text,
	"to_status" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_code" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"customer_name" text NOT NULL,
	"customer_phone_e164" text NOT NULL,
	"is_sylhet_city_corp" boolean NOT NULL,
	"scc_ward_number" smallint,
	"delivery_address" text NOT NULL,
	"delivery_notes" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"cancel_reason" text,
	"subtotal_bdt" integer NOT NULL,
	"delivery_fee_bdt" integer NOT NULL,
	"total_bdt" integer NOT NULL,
	"delivery_fee_pending_call" boolean DEFAULT false NOT NULL,
	"payment_method" text DEFAULT 'cod' NOT NULL,
	"paid_at" timestamp with time zone,
	"pending_expires_at" timestamp with time zone NOT NULL,
	"fbp" text,
	"fbc" text,
	"client_ip" text,
	"user_agent" text,
	"purchase_sent_at" timestamp with time zone,
	"alerted_at" timestamp with time zone,
	"alert_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_order_code_unique" UNIQUE("order_code"),
	CONSTRAINT "orders_scc_ward_check" CHECK (("orders"."is_sylhet_city_corp" = false AND "orders"."scc_ward_number" IS NULL) OR ("orders"."is_sylhet_city_corp" = true AND "orders"."scc_ward_number" BETWEEN 1 AND 42)),
	CONSTRAINT "orders_totals_check" CHECK ("orders"."subtotal_bdt" >= 0 AND "orders"."delivery_fee_bdt" >= 0 AND "orders"."total_bdt" = "orders"."subtotal_bdt" + "orders"."delivery_fee_bdt"),
	CONSTRAINT "orders_status_check" CHECK ("orders"."status" IN ('pending', 'accepted', 'rider_on_the_way', 'delivered', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_items_order_id_idx" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_status_events_order_id_idx" ON "order_status_events" USING btree ("order_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_customer_idempotency_uq" ON "orders" USING btree ("customer_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "orders_customer_status_idx" ON "orders" USING btree ("customer_id","status","pending_expires_at");--> statement-breakpoint
CREATE INDEX "orders_status_created_idx" ON "orders" USING btree ("status","created_at");