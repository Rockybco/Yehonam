-- Harden product image Storage access (REVIEW ONLY — do not run yet).
--
-- Migrations 0001-0002 created the public product-images bucket and allowed
-- authenticated admins to manage objects directly through RLS. The admin
-- dashboard now uploads images through a server-authorized signed upload URL:
-- the Vercel API authenticates the administrator, validates the product ID,
-- MIME type and file size, and creates the signed upload URL with the
-- server-side Supabase client. The browser then uploads only with that signed
-- URL/token and never receives a privileged Supabase key.
--
-- Signed upload URLs are authorized by the storage token generated server-side,
-- not by an authenticated end-user Storage RLS policy. Removing direct
-- authenticated-admin object management therefore preserves the existing
-- server-authorized upload flow while closing the broad client-side write path.

drop policy if exists "Admins manage product images" on storage.objects;

-- Preserve public storefront reads. The bucket remains public and the public
-- read policy from 0002 remains in force. This migration intentionally adds no
-- write policies and grants no new Storage permissions.
