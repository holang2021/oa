DO $verify$
BEGIN
  PERFORM customers.id, orders."amountWithoutTax"
    FROM public.customers
    JOIN public.orders ON orders."customerId" = customers.id
    LIMIT 0;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint fk
    JOIN pg_attribute child ON child.attrelid = fk.conrelid AND ARRAY[child.attnum] = fk.conkey
    JOIN pg_attribute parent ON parent.attrelid = fk.confrelid AND ARRAY[parent.attnum] = fk.confkey
    WHERE fk.contype = 'f' AND fk.convalidated
      AND fk.conrelid = 'public.orders'::regclass AND child.attname = 'customerId'
      AND fk.confrelid = 'public.customers'::regclass AND parent.attname = 'id'
  ) THEN
    RAISE EXCEPTION 'Missing validated order-to-customer foreign key';
  END IF;
END
$verify$;
