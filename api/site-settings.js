/**
 * GET /api/site-settings — public, read-only.
 * Returns the homepage hero setting. Falls back to the built-in default if
 * the database cannot be reached, so the homepage never goes blank.
 */
const { createClient } = require('@supabase/supabase-js');

const DEFAULT_HERO = { type: 'default' };
const ALLOWED_TYPES = ['default', 'image', 'video'];

function sanitiseHero(value) {
  if (!value || typeof value !== 'object') return DEFAULT_HERO;
  if (!ALLOWED_TYPES.includes(value.type)) return DEFAULT_HERO;
  if (value.type === 'default') return DEFAULT_HERO;
  // Only accept HTTPS URLs from our Supabase storage host.
  if (typeof value.url !== 'string' || !/^https:\/\//.test(value.url)) return DEFAULT_HERO;
  return { type: value.type, url: value.url };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return res.status(200).json({ hero: DEFAULT_HERO });

  try {
    const supabase = createClient(url, key, { auth: { persistSession: false } });
    const { data, error } = await supabase
      .from('site_settings')
      .select('value')
      .eq('key', 'homepage_hero')
      .maybeSingle();
    if (error) throw error;
    return res.status(200).json({ hero: sanitiseHero(data && data.value) });
  } catch (error) {
    console.error('site-settings read failed', error && error.message ? error.message : 'unknown');
    return res.status(200).json({ hero: DEFAULT_HERO });
  }
};