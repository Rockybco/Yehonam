
-- Yehonam: atomic product metadata creation and initial inventory history.
-- Apply to STAGING only.

CREATE OR REPLACE FUNCTION public.create_product_metadata(
  p_stripe_product_id text,
  p_product_name text,
  p_category_id uuid,
  p_stock integer,
  p_low_stock_threshold integer,
  p_featured boolean,
  p_hidden boolean,
  p_image_url text,
  p_display_order integer,
  p_admin_user_id uuid
)
RETURNS TABLE (
  stripe_product_id text,
  stock integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Validate product details.
  IF p_stripe_product_id IS NULL
     OR p_stripe_product_id !~ '^prod_[A-Za-z0-9]+$' THEN
    RAISE EXCEPTION 'Invalid Stripe product ID'
      USING ERRCODE = '22023';
  END IF;

  IF p_product_name IS NULL
     OR char_length(trim(p_product_name)) < 3 THEN
    RAISE EXCEPTION 'Product name must contain at least 3 characters'
      USING ERRCODE = '22023';
  END IF;

  IF p_category_id IS NULL THEN
    RAISE EXCEPTION 'A product category is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_stock IS NULL OR p_stock < 0
     OR p_low_stock_threshold IS NULL OR p_low_stock_threshold < 0
     OR p_display_order IS NULL OR p_display_order < 0 THEN
    RAISE EXCEPTION 'Stock, threshold and display order must be non-negative integers'
      USING ERRCODE = '22023';
  END IF;

  IF p_featured IS NULL OR p_hidden IS NULL THEN
    RAISE EXCEPTION 'Featured and hidden values are required'
      USING ERRCODE = '22023';
  END IF;

  IF p_image_url IS NOT NULL
     AND p_image_url !~ '^https?://' THEN
    RAISE EXCEPTION 'Image URL must use HTTP or HTTPS'
      USING ERRCODE = '22023';
  END IF;

  -- Require a valid active administrator for the initial movement.
  IF p_admin_user_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.admin_profiles
    WHERE user_id = p_admin_user_id
      AND active = true
      AND role IN ('owner', 'admin')
  ) THEN
    RAISE EXCEPTION 'Active administrator required'
      USING ERRCODE = '42501';
  END IF;

  -- Create metadata first at zero stock.
  INSERT INTO public.product_metadata (
    stripe_product_id,
    product_name,
    category_id,
    stock,
    low_stock_threshold,
    featured,
    hidden,
    image_url,
    display_order
  )
  VALUES (
    p_stripe_product_id,
    trim(p_product_name),
    p_category_id,
    0,
    p_low_stock_threshold,
    p_featured,
    p_hidden,
    p_image_url,
    p_display_order
  );

  -- Record initial stock atomically.
  IF p_stock > 0 THEN
    INSERT INTO public.inventory_movements (
      stripe_product_id,
      previous_quantity,
      new_quantity,
      quantity_change,
      reason,
      movement_type,
      admin_user_id
    )
    VALUES (
      p_stripe_product_id,
      0,
      p_stock,
      p_stock,
      'Initial stock on product creation',
      'correction',
      p_admin_user_id
    );

    UPDATE public.product_metadata pm
    SET stock = p_stock
    WHERE pm.stripe_product_id = p_stripe_product_id;
  END IF;

  RETURN QUERY
    SELECT pm.stripe_product_id, pm.stock
    FROM public.product_metadata pm
    WHERE pm.stripe_product_id = p_stripe_product_id;
END;
$$;

-- Restrict execution to the server-side service role.
REVOKE ALL ON FUNCTION public.create_product_metadata(
  text, text, uuid, integer, integer, boolean, boolean, text, integer, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_product_metadata(
  text, text, uuid, integer, integer, boolean, boolean, text, integer, uuid
) TO service_role;

-- Minimum direct table permissions required by the application.
GRANT SELECT, UPDATE
ON public.product_metadata
TO service_role;

GRANT SELECT
ON public.inventory_movements
TO service_role;
