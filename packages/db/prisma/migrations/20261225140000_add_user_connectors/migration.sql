-- CreateTable
CREATE TABLE "user_connectors" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_connectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connector_audit_records" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "error_kind" TEXT,
    "duration_ms" INTEGER NOT NULL DEFAULT 0,
    "document_token" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connector_audit_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_connectors_user_id_enabled_idx" ON "user_connectors"("user_id", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "user_connectors_user_id_provider_key" ON "user_connectors"("user_id", "provider");

-- CreateIndex
CREATE INDEX "connector_audit_records_user_id_provider_created_at_idx" ON "connector_audit_records"("user_id", "provider", "created_at");

-- AddForeignKey
ALTER TABLE "user_connectors" ADD CONSTRAINT "user_connectors_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connector_audit_records" ADD CONSTRAINT "connector_audit_records_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
