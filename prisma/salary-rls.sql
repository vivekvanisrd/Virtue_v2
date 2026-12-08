-- Run once on Supabase right after the salary tables are created.
-- Supabase publishes the public schema through its API using the anon key, so without
-- this anyone holding that key could read bank details. No policies are added on purpose:
-- only the app's own database connection, which owns these tables, can reach them.
ALTER TABLE "SalaryEmployee" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SalaryMonth" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SalaryEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SalaryChange" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SalaryBankFile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SalaryBankReference" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SalaryIfscCode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SalaryRecovery" ENABLE ROW LEVEL SECURITY;
