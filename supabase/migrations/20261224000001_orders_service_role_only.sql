-- Stop the public (anon) key from reading every order.
--
-- The first migration's policy "Read order by id" uses USING (true), which means
-- all rows, not only the one whose id you know. The app reads orders with the
-- service role, which bypasses these policies, so nothing needs this one.
DROP POLICY IF EXISTS "Read order by id" ON orders;
