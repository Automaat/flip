CREATE TABLE "lesson_retries" (
	"review_id" uuid PRIMARY KEY NOT NULL,
	"round" integer NOT NULL,
	"correct" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lesson_retries" ADD CONSTRAINT "lesson_retries_review_id_review_log_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."review_log"("id") ON DELETE cascade ON UPDATE no action;