ALTER TABLE "review_log" ADD COLUMN "lesson" text;--> statement-breakpoint
CREATE INDEX "review_log_lesson_idx" ON "review_log" USING btree ("lesson");