ALTER TABLE "maintenance"."work_orders" ADD COLUMN "started_on" date;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD COLUMN "estimated_cost" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD COLUMN "actual_cost" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_costs_check" CHECK (coalesce("maintenance"."work_orders"."estimated_cost", 0) >= 0 and coalesce("maintenance"."work_orders"."actual_cost", 0) >= 0);