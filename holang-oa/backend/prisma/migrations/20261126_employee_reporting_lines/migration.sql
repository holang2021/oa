CREATE TABLE "employee_reporting_lines" (
    "employee_id" TEXT NOT NULL PRIMARY KEY REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "wecom_manager_id" TEXT REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "override_active" BOOLEAN NOT NULL DEFAULT false,
    "override_manager_id" TEXT REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK ("wecom_manager_id" IS NULL OR "wecom_manager_id" <> "employee_id"),
    CHECK ("override_manager_id" IS NULL OR ("override_active" AND "override_manager_id" <> "employee_id"))
);
CREATE INDEX "employee_reporting_lines_wecom_manager_id_idx" ON "employee_reporting_lines"("wecom_manager_id");
CREATE INDEX "employee_reporting_lines_override_manager_id_idx" ON "employee_reporting_lines"("override_manager_id");
