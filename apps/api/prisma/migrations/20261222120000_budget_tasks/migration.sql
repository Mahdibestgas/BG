-- CreateTable
CREATE TABLE "budget_tasks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "cycle_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "department" TEXT,
    "assignee_id" UUID,
    "title" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "due_date" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "outcome" TEXT,
    "reply" TEXT NOT NULL DEFAULT '',
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "done_by" UUID,
    "done_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "budget_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "budget_tasks_tenant_id_cycle_id_idx" ON "budget_tasks"("tenant_id", "cycle_id");

-- AddForeignKey
ALTER TABLE "budget_tasks" ADD CONSTRAINT "budget_tasks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budget_tasks" ADD CONSTRAINT "budget_tasks_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "budget_cycles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

