import { createFileRoute } from '@tanstack/react-router';
import { getProductionOrigin } from "@/lib/origin";
import { supabase } from "@/integrations/supabase/client";

function escapeXml(str: string): string {
  if (!str) return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export const Route = createFileRoute("/sitemap-categories.xml")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const origin = getProductionOrigin(request);
        const urls: { loc: string; lastmod: string; priority: string }[] = [];

        try {
          // Taxonomy nodes are independently addressable hierarchy landing pages.
          const [tRes, cRes, sRes, fRes] = await Promise.all([
            supabase.from("product_types" as any).select("id, slug, created_at"),
            supabase.from("categories" as any).select("id, type_id, slug, created_at"),
            supabase.from("subcategories" as any).select("id, category_id, slug, created_at"),
            supabase.from("family_groups" as any).select("id, category_id, subcategory_id, slug, created_at"),
          ]);

          const types = (tRes.data || []) as any[];
          const categories = (cRes.data || []) as any[];
          const subcategories = (sRes.data || []) as any[];
          const families = (fRes.data || []) as any[];
          const typeMap = new Map(types.map((t) => [t.id, t]));
          const catMap = new Map(categories.map((c) => [c.id, c]));
          const subMap = new Map(subcategories.map((sub) => [sub.id, sub]));

          const addPage = (segments: string[], lastmod: string | null | undefined, priority: string) => {
            const path = segments.map((segment) => encodeURIComponent(segment)).join("/");
            urls.push({ loc: `${origin}/${path}`, lastmod: lastmod || new Date().toISOString(), priority });
          };

          for (const type of types) {
            if (type.slug) addPage([type.slug], type.created_at, "0.9");
          }
          for (const category of categories) {
            const type = typeMap.get(category.type_id);
            if (type?.slug && category.slug) addPage([type.slug, category.slug], category.created_at, "0.85");
          }
          for (const sub of subcategories) {
            const category = catMap.get(sub.category_id);
            const type = category ? typeMap.get(category.type_id) : null;
            if (type?.slug && category?.slug && sub.slug) addPage([type.slug, category.slug, sub.slug], sub.created_at, "0.8");
          }
          for (const family of families) {
            const category = catMap.get(family.category_id);
            const type = category ? typeMap.get(category.type_id) : null;
            const parentSub = family.subcategory_id ? subMap.get(family.subcategory_id) : null;
            if (type?.slug && category?.slug && family.slug) {
              addPage(parentSub ? [type.slug, category.slug, parentSub.slug, family.slug] : [type.slug, category.slug, family.slug], family.created_at, "0.75");
            }
          }
        } catch (err) {
          console.error("Failed to generate sitemap-categories:", err);
        }

        const urlEntries = urls
          .map(
            (u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <lastmod>${escapeXml(u.lastmod)}</lastmod>
    <changefreq>daily</changefreq>
    <priority>${u.priority}</priority>
  </url>`,
          )
          .join("\n");

        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlEntries}
</urlset>`;

        return new Response(xml, {
          headers: {
            "Content-Type": "application/xml; charset=utf-8",
            "Cache-Control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=86400",
          },
        });
      },
    },
  },
});
