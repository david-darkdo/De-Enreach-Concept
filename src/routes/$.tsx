// @ts-nocheck
import { createFileRoute, Link, notFound, redirect } from "@tanstack/react-router";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AppShell } from "@/components/AppShell";
import { ProductCard } from "@/components/ProductCard";
import { publicImageUrl } from "@/components/ImageUploader";
import { ArrowRight, Layers } from "lucide-react";
import { slugify } from "@/lib/slug";
import { getCanonicalProductUrl } from "@/lib/product-url";

type ResolvedHierarchy = {
  type: any;
  category: any;
  subcategory: any;
  family: any;
  products: any[];
  childCategories: any[];
  childSubcategories: any[];
  childFamilies: any[];
  origin: string;
};

const hierarchyQuery = (splat: string, origin: string) =>
  queryOptions({
    queryKey: ["hierarchy", splat],
    queryFn: async (): Promise<ResolvedHierarchy> => {
      const parts = splat.split("/").filter(Boolean);
      if (parts.length === 0 || parts.length > 5) {
        throw notFound();
      }

      // Check if last segment is a product slug (malformed legacy URLs like /doors/exterior-doors/Right door /copper-door)
      if (parts.length >= 3) {
        const lastPartSlug = slugify(parts[parts.length - 1]);
        if (lastPartSlug) {
          const { data: matchedProduct } = await supabase
            .from("products")
            .select("id, slug, name")
            .or(`slug.eq.${lastPartSlug},slug.eq.${parts[parts.length - 1]}`)
            .eq("status", "published")
            .eq("hidden", false)
            .is("deleted_at", null)
            .maybeSingle();

          if (matchedProduct) {
            throw redirect({
              href: getCanonicalProductUrl(matchedProduct, origin),
              statusCode: 301,
            });
          }
        }
      }

      const typeSlug = parts[0];
      const categorySlug = parts[1] || null;
      const slug3 = parts[2] || null;
      const slug4 = parts[3] || null;

      // 1. Resolve Type
      const { data: type } = await supabase
        .from("product_types")
        .select("id, name, slug, code_prefix")
        .eq("slug", typeSlug)
        .maybeSingle();

      if (!type) throw notFound();

      // 2. Resolve Category if provided
      let category = null;
      if (categorySlug) {
        const { data: cat } = await supabase
          .from("categories")
          .select("id, name, slug, type_id")
          .eq("type_id", type.id)
          .eq("slug", categorySlug)
          .maybeSingle();
        if (!cat) throw notFound();
        category = cat;
      }

      // 3 & 4. Resolve Subcategory and Family Group based on parts length
      let subcategory = null;
      let family = null;

      if (category && parts.length === 3 && slug3) {
        // 3-part URL: /type/category/slug3
        // Check if slug3 is a Subcategory first
        const { data: sub } = await supabase
          .from("subcategories")
          .select("id, name, slug, category_id")
          .eq("category_id", category.id)
          .eq("slug", slug3)
          .maybeSingle();

        if (sub) {
          subcategory = sub;
        } else {
          // If not a subcategory, check if slug3 is a Family Group under this category
          const { data: subsForCat } = await supabase
            .from("subcategories")
            .select("id")
            .eq("category_id", category.id);

          const subIds = (subsForCat || []).map((s) => s.id);

          let famQuery = supabase.from("family_groups").select("id, name, slug, subcategory_id, custom_ai_prompt_override").eq("slug", slug3);
          if (subIds.length > 0) {
            famQuery = famQuery.or(`subcategory_id.in.(${subIds.join(",")}),category_id.eq.${category.id}`);
          } else {
            famQuery = famQuery.eq("category_id", category.id);
          }

          const { data: fam } = await famQuery.maybeSingle();
          if (!fam) throw notFound();

          family = fam;
          if (fam.subcategory_id) {
            const { data: parentSub } = await supabase
              .from("subcategories")
              .select("id, name, slug, category_id")
              .eq("id", fam.subcategory_id)
              .maybeSingle();
            if (parentSub) subcategory = parentSub;
          }
        }
      } else if (category && parts.length === 4 && slug3 && slug4) {
        // 4-part URL: /type/category/subcategory/family
        const { data: sub } = await supabase
          .from("subcategories")
          .select("id, name, slug, category_id")
          .eq("category_id", category.id)
          .eq("slug", slug3)
          .maybeSingle();

        if (!sub) throw notFound();
        subcategory = sub;

        const { data: fam } = await supabase
          .from("family_groups")
          .select("id, name, slug, subcategory_id, custom_ai_prompt_override")
          .eq("subcategory_id", sub.id)
          .eq("slug", slug4)
          .maybeSingle();

        if (!fam) throw notFound();
        family = fam;
      }

      // 5. Fetch Products
      let productsQuery = supabase
        .from("products")
        .select("id, slug, name, code, price, brand, image_url, generated_studio_image, generated_installed_image, short_description, color, material, finish, alt_text")
        .eq("processing_state", "completed")
        .eq("status", "published")
        .eq("hidden", false)
        .is("deleted_at", null);

      if (family) {
        productsQuery = productsQuery.eq("family_id", family.id);
      } else if (subcategory) {
        productsQuery = productsQuery.eq("subcategory_id", subcategory.id);
      } else if (category) {
        productsQuery = productsQuery.eq("category_id", category.id);
      } else {
        productsQuery = productsQuery.eq("type_id", type.id);
      }

      const { data: products } = await productsQuery.order("created_at", { ascending: false });

      // 6. Fetch Child taxonomy nodes
      let childCategories: any[] = [];
      let childSubcategories: any[] = [];
      let childFamilies: any[] = [];

      if (!category) {
        const { data } = await supabase
          .from("categories")
          .select("id, name, slug")
          .eq("type_id", type.id)
          .order("name");
        childCategories = data ?? [];
      } else if (!subcategory) {
        const { data: subs } = await supabase
          .from("subcategories")
          .select("id, name, slug")
          .eq("category_id", category.id)
          .order("name");
        childSubcategories = subs ?? [];

        const { data: fams } = await (supabase.from("family_groups") as any)
          .select("id, name, slug")
          .eq("category_id", category.id)
          .order("name");
        childFamilies = fams ?? [];
      } else if (!family) {
        const { data: fams } = await supabase
          .from("family_groups")
          .select("id, name, slug")
          .eq("subcategory_id", subcategory.id)
          .order("name");
        childFamilies = fams ?? [];
      }

      return {
        type,
        category,
        subcategory,
        family,
        products: products ?? [],
        childCategories,
        childSubcategories,
        childFamilies,
        origin,
      };
    },
  });


const hierarchySeoCopy = (type: any, category: any, subcategory: any, family: any, products: any[] = []) => {
  const brand = "De Enreach Concept";
  const types: Record<string, string[]> = {
    "tiles": ["Floor, Wall & Porcelain Tiles in Nigeria | De Enreach Concept", "Floor & Wall Tiles for Distinctive Spaces", "Explore ceramic tiles, granite and marble surfaces for floors and walls. Compare sizes, finishes and design options in the De Enreach Concept building materials showroom."],
    "doors": ["Interior, Exterior & Security Doors in Nigeria | De Enreach Concept", "Interior, Exterior & Security Doors", "Discover interior and exterior doors, including security-focused steel and imported designs. Explore door styles, opening orientation and options for residential and commercial projects."],
    "sanitary-wares": ["Bathroom & Kitchen Sanitary Wares in Nigeria | De Enreach Concept", "Bathroom & Kitchen Sanitary Wares", "Explore toilets, wash basins, kitchen sinks and shower mixers for considered bathroom and kitchen spaces. Compare practical formats, fittings and finish options."],
    "plumbing": ["Plumbing Materials & Fittings in Nigeria | De Enreach Concept", "Plumbing Materials & Fittings", "Explore the De Enreach Concept plumbing catalogue for building and renovation projects. Review product categories and specifications as the collection develops."],
    "stainless-handrail": ["Stainless Steel Handrails in Nigeria | De Enreach Concept", "Stainless Steel Handrails", "Explore stainless steel handrail solutions for staircases, balconies and architectural edges. Review design directions, installation considerations and project options."]
  };
  const cats: Record<string, string[]> = {
    "tiles/ceramics": ["Ceramic Floor & Wall Tiles in Nigeria | De Enreach Concept", "Ceramic Floor & Wall Tiles", "Browse ceramic floor and wall tiles in a range of formats, including polished and matt looks. Compare tile dimensions and surface styles for kitchens, bathrooms and living areas."],
    "tiles/granite": ["Granite Slabs & Tiles in Nigeria | De Enreach Concept", "Granite Surfaces & Tiles", "Explore granite surfaces with natural stone colour and pattern variation, from champagne tones to distinctive darker shades. Compare formats for floors, counters and architectural finishes."],
    "tiles/marble": ["Marble Slabs & Marble Finishes in Nigeria | De Enreach Concept", "Marble Slabs & Finishes", "Discover marble surface options for refined interiors and architectural detailing. Explore slab formats, natural veining and the character of each stone selection."],
    "doors/exterior-doors": ["Exterior & Steel Security Doors in Nigeria | De Enreach Concept", "Exterior & Security Doors", "Explore exterior doors for entrances that call for presence, durability and added security. Compare steel, imported and security-door styles alongside opening configurations."],
    "doors/interior-doors": ["Interior Wooden & Panel Doors in Nigeria | De Enreach Concept", "Interior Doors for Modern Spaces", "Find interior door styles for bedrooms, living spaces and internal transitions, including wooden and panel designs. Compare appearance, construction and opening direction."],
    "sanitary-wares/kitchen-cabinet": ["Kitchen Cabinets & Storage Units in Nigeria | De Enreach Concept", "Kitchen Cabinets & Storage", "Explore kitchen cabinet formats for organised, functional spaces, from base units and wall cabinets to coordinated kitchen layouts. Review configuration options for your project."],
    "sanitary-wares/shower-mixer": ["Shower Mixers & Bathroom Mixer Taps in Nigeria | De Enreach Concept", "Shower Mixers & Controls", "Compare shower mixer styles for coordinated bathroom fittings, including exposed and concealed configurations. Explore control placement and finish direction for your shower space."],
    "sanitary-wares/sink": ["Kitchen Sinks: Single & Double Bowl in Nigeria | De Enreach Concept", "Kitchen Sinks & Bowl Configurations", "Explore kitchen sinks for everyday food preparation and clean-up, with single-bowl and double-bowl formats. Compare bowl layouts, materials and practical kitchen fit."],
    "sanitary-wares/toilet-seat": ["Floor-Standing & Wall-Hung Toilets in Nigeria | De Enreach Concept", "Toilet Suites & WC Options", "Browse toilet suites in floor-standing and wall-hung formats. Compare installation style, form and bathroom fit across the sanitary-ware collection."],
    "sanitary-wares/wash-hand-basin": ["Wash Hand Basins: Countertop & Wall-Mounted | De Enreach Concept", "Wash Hand Basins for Modern Bathrooms", "Explore wash hand basins for different bathroom layouts, including countertop and wall-mounted designs. Compare basin placement, shape and the space each configuration requires."]
  };
  const subs: Record<string, string[]> = {
    "tiles/ceramics/80x80": ["80×80 cm Ceramic Floor Tiles in Nigeria | De Enreach Concept", "80×80 cm Ceramic Tiles", "Explore 80×80 cm ceramic tiles for expansive floor layouts and a balanced contemporary grid. Compare polished and matt surface looks for living areas and interiors."],
    "tiles/ceramics/70-140": ["70×140 cm Ceramic & Porcelain Tiles | De Enreach Concept", "70×140 cm Large-Format Tiles", "Discover 70×140 cm ceramic and porcelain tile formats for broad visual flow with fewer grout lines. Review surface character for feature floors and walls."],
    "tiles/ceramics/60-120": ["60×120 cm Ceramic Floor & Wall Tiles | De Enreach Concept", "60×120 cm Ceramic Tiles", "Browse 60×120 cm ceramic tiles in polished and matt styles, including marble-inspired looks. Compare floor and wall finishes for modern homes and commercial interiors."],
    "tiles/ceramics/60-60": ["60×60 cm Ceramic Floor Tiles in Nigeria | De Enreach Concept", "60×60 cm Ceramic Tiles", "Compare 60×60 cm ceramic floor tiles across matt, rustic and polished appearances. This versatile square format suits coordinated flooring in living spaces and kitchens."],
    "tiles/ceramics/40x40": ["40×40 cm Ceramic Floor Tiles in Nigeria | De Enreach Concept", "40×40 cm Ceramic Floor Tiles", "Explore 40×40 cm ceramic floor tiles for compact, practical layouts. Compare matt and other surface styles for utility areas, kitchens and everyday interior flooring."],
    "tiles/ceramics/30-60": ["30×60 cm Ceramic Wall Tiles in Nigeria | De Enreach Concept", "30×60 cm Ceramic Wall Tiles", "Discover 30×60 cm ceramic wall tiles for bathrooms, kitchens and feature walls. Compare surface designs and coordinating finishes for clean wall layouts."],
    "tiles/ceramics/25-40": ["25×40 cm Ceramic Wall Tiles | De Enreach Concept", "25×40 cm Ceramic Wall Tiles", "Explore the 25×40 cm ceramic wall-tile format for detailed bathroom and kitchen schemes. Review design and finish options when planning a compact wall layout."],
    "tiles/ceramics/20-120": ["20×120 cm Long-Format Ceramic Tiles | De Enreach Concept", "20×120 cm Long-Format Tiles", "Consider 20×120 cm long-format tiles for linear layouts and wood-inspired flooring effects. Compare the visual direction and finish for your interior."],
    "tiles/granite/60-60": ["60×60 cm Granite Tiles in Nigeria | De Enreach Concept", "60×60 cm Granite Tiles", "Explore 60×60 cm granite tiles with distinctive natural colour and pattern, including champagne, green pearl and other stone tones. Compare options for character-rich surfaces."],
    "tiles/granite/60-120": ["60×120 cm Granite Tiles in Nigeria | De Enreach Concept", "60×120 cm Granite Tiles", "Browse 60×120 cm granite formats with natural variation in tone and pattern. Explore Nigerian granite selections for floors and architectural surfaces."],
    "tiles/granite/30-60": ["30×60 cm Granite Tiles | De Enreach Concept", "30×60 cm Granite Formats", "Review the 30×60 cm granite format for projects requiring a compact stone-tile proportion. Explore granite patterns and finish directions for your design."],
    "tiles/granite/slabs": ["Granite Slabs & Natural Stone Surfaces | De Enreach Concept", "Granite Slabs", "Explore granite slab formats for worktops, counters and bespoke architectural applications. Compare natural stone movement, colour variation and slab selection considerations."],
    "tiles/marble/30-60": ["30×60 cm Marble Tiles in Nigeria | De Enreach Concept", "30×60 cm Marble Formats", "Discover the 30×60 cm marble format for elegant surface layouts and detailed interior finishes. Review stone character, veining and design compatibility."],
    "tiles/marble/slab": ["Marble Slabs & Natural Marble Surfaces | De Enreach Concept", "Marble Slabs", "Explore marble slabs for statement counters, wall features and bespoke interior detailing. Compare natural veining, tonal variation and individual stone character."],
    "doors/exterior-doors/left": ["Left-Hand Exterior & Security Doors | De Enreach Concept", "Left-Hand Exterior Doors", "Explore left-hand opening exterior doors, including security-focused and imported styles. Check handing and frame orientation when matching a door to its entrance."],
    "doors/exterior-doors/Right door ": ["Right-Hand Exterior & Security Doors | De Enreach Concept", "Right-Hand Exterior Doors", "Browse right-hand opening exterior and security doors, with steel and imported design options. Confirm opening direction and frame configuration before selecting a door."],
    "doors/exterior-doors/universal": ["Universal-Fit Exterior Doors | De Enreach Concept", "Universal Exterior Door Options", "Review exterior door options listed with a universal opening configuration. Check the actual frame, handing and installation requirements for your entrance."],
    "doors/interior-doors/universal": ["Universal Interior Doors & Panel Doors | De Enreach Concept", "Universal Interior Door Options", "Explore interior doors listed with a universal configuration, including panel and imported styles. Compare the design and confirm fitting requirements for your doorway."],
    "doors/interior-doors/Left doors": ["Left-Hand Interior Doors | De Enreach Concept", "Left-Hand Interior Doors", "Find interior doors configured for left-hand opening. Verify hinge position and swing direction against the room layout before specifying."],
    "doors/interior-doors/right": ["Right-Hand Wooden Interior Doors | De Enreach Concept", "Right-Hand Interior Doors", "Explore right-hand opening interior door options, including wooden designs. Confirm hinge position, swing direction and frame dimensions for a precise fit."],
    "sanitary-wares/wash-hand-basin/wall-mounted": ["Wall-Mounted Wash Hand Basins in Nigeria | De Enreach Concept", "Wall-Mounted Wash Basins", "Compare wall-mounted wash hand basins that free up floor space and create a streamlined bathroom layout. Review basin proportions, fixing needs and tap compatibility."],
    "sanitary-wares/wash-hand-basin/countertop": ["Countertop Wash Hand Basins in Nigeria | De Enreach Concept", "Countertop Wash Basins", "Explore countertop wash basins designed to sit on a vanity or counter surface. Compare bowl shapes, proportions and the tap arrangement needed for your bathroom."],
    "sanitary-wares/wash-hand-basin/under-mount": ["Under-Mount Bathroom Wash Basins | De Enreach Concept", "Under-Mount Wash Basins", "Discover under-mount basin configurations for a neat counter edge and uncluttered vanity surface. Check counter compatibility, basin dimensions and installation requirements."],
    "sanitary-wares/wash-hand-basin/pedestal": ["Pedestal Wash Hand Basins in Nigeria | De Enreach Concept", "Pedestal Wash Basins", "Explore pedestal wash basins where a coordinated basin and pedestal create a classic, self-contained fitting. Compare footprint and overall proportions."],
    "sanitary-wares/sink/single-bowl": ["Single-Bowl Kitchen Sinks in Nigeria | De Enreach Concept", "Single-Bowl Kitchen Sinks", "Browse single-bowl kitchen sinks for straightforward washing and food-preparation workflows. Compare bowl dimensions, material options and fit with your kitchen worktop."],
    "sanitary-wares/sink/double-bowl": ["Double-Bowl Kitchen Sinks in Nigeria | De Enreach Concept", "Double-Bowl Kitchen Sinks", "Explore double-bowl kitchen sinks that separate washing and rinsing tasks. Compare bowl layout, overall dimensions and installation fit for an organised kitchen."],
    "sanitary-wares/shower-mixer/concealed": ["Concealed Shower Mixers & Bathroom Controls | De Enreach Concept", "Concealed Shower Mixers", "Review concealed shower mixer configurations for a streamlined shower wall. Check valve compatibility and installation depth alongside your chosen bathroom finish."],
    "sanitary-wares/shower-mixer/surface": ["Surface-Mounted Shower Mixers | De Enreach Concept", "Surface-Mounted Shower Mixers", "Explore surface-mounted shower mixer options where controls and fittings remain accessible on the wall. Compare layout, finish and plumbing connection requirements."],
    "sanitary-wares/shower-mixer/exposed": ["Exposed Shower Mixers & Bathroom Taps | De Enreach Concept", "Exposed Shower Mixers", "Compare exposed shower mixers for bathrooms where the fitting remains visible and accessible. Review control style, finish and compatibility with existing plumbing."],
    "sanitary-wares/toilet-seat/wall-hung": ["Wall-Hung Toilets & WC Suites in Nigeria | De Enreach Concept", "Wall-Hung Toilets", "Explore wall-hung toilet formats for a contemporary bathroom with a clear floor line. Check concealed cistern compatibility, support framing and installation specifications."],
    "sanitary-wares/toilet-seat/floor-standing": ["Floor-Standing Toilets & WC Suites in Nigeria | De Enreach Concept", "Floor-Standing Toilets", "Browse floor-standing toilet suites in familiar bathroom configurations. Compare pan shape, cistern style and connection requirements for a new installation or replacement."],
    "sanitary-wares/kitchen-cabinet/base-cabinet": ["Kitchen Base Cabinets & Lower Units | De Enreach Concept", "Kitchen Base Cabinets", "Explore base cabinets that anchor kitchen storage and worktop layouts. Consider unit dimensions, door arrangement and coordination with sinks and other components."],
    "sanitary-wares/kitchen-cabinet/wall-cabinet": ["Kitchen Wall Cabinets & Upper Storage | De Enreach Concept", "Kitchen Wall Cabinets", "Review wall-mounted kitchen cabinet formats for accessible upper storage. Compare cabinet proportions and coordination with base units and the overall kitchen design."],
    "sanitary-wares/kitchen-cabinet/full-kitchen": ["Complete Kitchen Cabinet & Fitted Kitchen Layouts | De Enreach Concept", "Complete Kitchen Cabinet Layouts", "Explore complete kitchen cabinet configurations for coordinated storage and preparation. Plan the relationship between base units, wall cabinets, appliances and work surfaces."]
  };
  const fallback = (name: string, parent: string, kind: string) => ({
    title: name + " " + parent + " | " + brand,
    heading: name + " " + parent,
    description: "Explore " + name.toLowerCase() + " " + parent.toLowerCase() + " options within the " + kind.toLowerCase() + " collection. Compare product details, design considerations and project specifications at " + brand + "."
  });

  // Abuja is the showroom's verified market location. Prices are calculated
  // from the currently published products on this exact hierarchy page.
  const location = "Abuja, Nigeria";
  const money = (value: number) => "₦" + Math.round(value).toLocaleString("en-NG");
  const prices = (products: any[]) => (products || [])
    .map((p) => Number(p.price))
    .filter((p) => Number.isFinite(p) && p > 0);
  const pricePhrase = (products: any[]) => {
    const values = prices(products);
    if (!values.length) return "";
    const min = Math.min(...values);
    const max = Math.max(...values);
    return min === max ? "priced at " + money(min) : "priced from " + money(min) + " to " + money(max);
  };

  let copy: { title: string; heading: string; description: string };
  if (family) {
    copy = {
      title: family.name + " Collection | " + brand,
      heading: family.name + " Collection",
      description: "Explore the " + family.name + " collection within " + category.name.toLowerCase() + " " + type.name.toLowerCase() + ". Review product details, finishes and specifications from " + brand + "."
    };
  } else if (subcategory) {
    const key = type.slug + "/" + category.slug + "/" + subcategory.slug;
    const item = subs[key];
    copy = item ? { title: item[0], heading: item[1], description: item[2] } : fallback(subcategory.name, category.name, type.name);
  } else if (category) {
    const key = type.slug + "/" + category.slug;
    const item = cats[key];
    copy = item ? { title: item[0], heading: item[1], description: item[2] } : fallback(category.name, type.name, type.name);
  } else {
    const item = types[type.slug];
    copy = item ? { title: item[0], heading: item[1], description: item[2] } : fallback(type.name, "Catalogue", "Building Materials");
  }

  // Build titles from the full taxonomy path so variants such as left/right
  // opening doors remain explicit in search snippets.
  const clean = (value: string) => String(value || "").trim().replace(/\\s+/g, " ");
  const slug = (value: string) => clean(value).toLowerCase().replace(/\\s+/g, "-");
  const titleOverrides: Record<string, string> = {
    "doors/exterior-doors/left": "Left-Hand Exterior Security Door",
    "doors/exterior-doors/right-door": "Right-Hand Exterior Security Door",
    "doors/exterior-doors/universal": "Universal-Fit Exterior Security Door",
    "doors/interior-doors/universal": "Universal-Fit Interior Door",
    "doors/interior-doors/left-doors": "Left-Hand Interior Door",
    "doors/interior-doors/right": "Right-Hand Interior Door",
    "tiles/ceramics/80x80": "80×80 cm Ceramic Floor Tile",
    "tiles/ceramics/70-140": "70×140 cm Large-Format Ceramic Tile",
    "tiles/ceramics/60-120": "60×120 cm Ceramic Floor & Wall Tile",
    "tiles/ceramics/60-60": "60×60 cm Ceramic Floor Tile",
    "tiles/ceramics/40x40": "40×40 cm Ceramic Floor Tile",
    "tiles/ceramics/30-60": "30×60 cm Ceramic Wall Tile",
    "tiles/ceramics/25-40": "25×40 cm Ceramic Wall Tile",
    "tiles/ceramics/20-120": "20×120 cm Long-Format Ceramic Tile",
    "tiles/granite/60-60": "60×60 cm Granite Tile",
    "tiles/granite/60-120": "60×120 cm Granite Tile",
    "tiles/granite/30-60": "30×60 cm Granite Tile",
    "tiles/granite/slabs": "Natural Granite Slabs",
    "tiles/marble/30-60": "30×60 cm Marble Tile",
    "tiles/marble/slab": "Natural Marble Slabs",
    "sanitary-wares/wash-hand-basin/wall-mounted": "Wall-Mounted Wash Basin",
    "sanitary-wares/wash-hand-basin/countertop": "Countertop Wash Basin",
    "sanitary-wares/wash-hand-basin/under-mount": "Under-Mount Wash Basin",
    "sanitary-wares/wash-hand-basin/pedestal": "Pedestal Wash Basin",
    "sanitary-wares/sink/single-bowl": "Single-Bowl Kitchen Sink",
    "sanitary-wares/sink/double-bowl": "Double-Bowl Kitchen Sink",
    "sanitary-wares/shower-mixer/concealed": "Concealed Shower Mixer",
    "sanitary-wares/shower-mixer/surface": "Surface-Mounted Shower Mixer",
    "sanitary-wares/shower-mixer/exposed": "Exposed Shower Mixer",
    "sanitary-wares/toilet-seat/wall-hung": "Wall-Hung Toilet",
    "sanitary-wares/toilet-seat/floor-standing": "Floor-Standing Toilet",
    "sanitary-wares/kitchen-cabinet/base-cabinet": "Kitchen Base Cabinet",
    "sanitary-wares/kitchen-cabinet/wall-cabinet": "Kitchen Wall Cabinet",
    "sanitary-wares/kitchen-cabinet/full-kitchen": "Complete Kitchen Cabinet Set"
  };
  const pathKey = [type?.slug, category?.slug, subcategory?.slug]
    .filter(Boolean).map((part: string) => slug(part)).join("/");
  const typeTitleOverrides: Record<string, string> = {
    "tiles": "Floor & Wall Tile",
    "doors": "Interior, Exterior & Security Door",
    "sanitary-wares": "Bathroom & Kitchen Sanitary Ware",
    "plumbing": "Plumbing Materials & Fittings",
    "stainless-handrail": "Stainless Steel Handrail"
  };
  const categoryTitleOverrides: Record<string, string> = {
    "tiles/ceramics": "Ceramic Floor & Wall Tile",
    "tiles/granite": "Granite Tile & Slab",
    "tiles/marble": "Marble Tile & Slab",
    "doors/exterior-doors": "Exterior & Security Door",
    "doors/interior-doors": "Interior Door",
    "sanitary-wares/kitchen-cabinet": "Kitchen Cabinet",
    "sanitary-wares/shower-mixer": "Shower Mixer",
    "sanitary-wares/sink": "Kitchen Sink",
    "sanitary-wares/toilet-seat": "Toilet & WC",
    "sanitary-wares/wash-hand-basin": "Wash Hand Basin"
  };
  const titleSubject = family
    ? clean(family.name) + " Collection"
    : titleOverrides[pathKey]
      || (subcategory ? clean(copy.heading)
        : category ? categoryTitleOverrides[pathKey] || clean(copy.heading)
        : typeTitleOverrides[slug(type?.slug)] || clean(copy.heading));
  const seoTitle = family
    ? titleSubject + " | " + brand
    : titleSubject + " Prices in Abuja | " + brand;

  return {
    ...copy,
    title: seoTitle,
    heading: family ? titleSubject : `${titleSubject} Prices in Abuja`,
    description: family
      ? copy.description
      : `${copy.description.replace(/[. ]+$/, "")}. Shop ${copy.heading.toLowerCase()} in ${location}. Current listed products are ${pricePhrase(products) || "available to enquire about"}; prices and availability may change. Contact ${brand} for current stock, exact specifications and project quotations.`.slice(0, 320)
  };
};

export const Route = createFileRoute("/$")({
  loader: async ({ context, params }) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://www.deenreachconcept.com.ng';
    const data = await context.queryClient.ensureQueryData(hierarchyQuery((params as any)._splat ?? "", origin));
    return data;
  },
  head: ({ loaderData }: any): any => {
    if (!loaderData) return {};
    const { type, category, subcategory, family, origin } = loaderData;

    const seo = hierarchySeoCopy(type, category, subcategory, family, loaderData.products);
    const { title, description } = seo;

    const firstImage = loaderData.products[0]?.generated_studio_image || loaderData.products[0]?.image_url || "";
    const metaImageUrl = firstImage ? publicImageUrl(firstImage) : "";
    const canonical = family
      ? `${origin}/${type.slug}` + (category ? `/${category.slug}` : "") + (subcategory ? `/${subcategory.slug}` : "")
      : `${origin}/${type.slug}` + 
      (category ? `/${category.slug}` : "") + 
      (subcategory ? `/${subcategory.slug}` : "") + 
      (family ? `/${family.slug}` : "");

    return {
      meta: [
        { title },
        { name: "description", content: description },
        ...(family ? [{ name: "robots", content: "noindex,follow" }] : []),
        { property: "og:type", content: "website" },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:image", content: metaImageUrl },
        { property: "og:url", content: canonical },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: metaImageUrl },
      ],
      links: [
        { rel: "canonical", href: canonical },
      ],
    };
  },
  component: HierarchyLandingPage,
});

function HierarchyLandingPage() {
  const params = Route.useParams();
  const { data } = useSuspenseQuery(hierarchyQuery((params as any)._splat, ""));
  const { type, category, subcategory, family, products, childCategories, childSubcategories, childFamilies, origin } = data;

  // Build visual breadcrumbs array
  const breadcrumbs = [
    { label: "Home", path: "/" },
    { label: type.name, path: `/${type.slug}` },
  ];
  if (category) {
    breadcrumbs.push({ label: category.name, path: `/${type.slug}/${category.slug}` });
  }
  if (subcategory) {
    breadcrumbs.push({ label: subcategory.name, path: `/${type.slug}/${category.slug}/${subcategory.slug}` });
  }
  if (family) {
    const parentPath = subcategory
      ? `/${type.slug}/${category.slug}/${subcategory.slug}`
      : `/${type.slug}/${category.slug}`;
    breadcrumbs.push({ label: family.name, path: `${parentPath}/${family.slug}` });
  }

  // Schema BreadcrumbList
  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": breadcrumbs.map((b, i) => ({
      "@type": "ListItem",
      "position": i + 1,
      "name": b.label,
      "item": b.path.startsWith("/") ? `${origin}${b.path}` : b.path,
    })),
  };

  // Derive unique colors and finishes in this collection
  const colors = Array.from(new Set(products.map((p) => p.color).filter(Boolean)));
  const finishes = Array.from(new Set(products.map((p) => p.finish).filter(Boolean)));

  return (
    <AppShell>
      {/* Dynamic Schema Injection */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbSchema) }}
      />
      <div className="container-app pt-4">
        {/* Breadcrumb Trail */}
        <nav className="flex items-center gap-1.5 overflow-x-auto pb-2 text-[10px] uppercase tracking-wider text-muted-foreground">
          {breadcrumbs.map((b, index) => (
            <span key={index} className="flex items-center gap-1.5 shrink-0">
              {index > 0 && <span className="text-muted-foreground/40">/</span>}
              {index === breadcrumbs.length - 1 ? (
                <span className="font-semibold text-foreground">{b.label}</span>
              ) : (
                <Link to={b.path} className="hover:text-primary transition">
                  {b.label}
                </Link>
              )}
            </span>
          ))}
        </nav>

        {/* Landing Page Header */}
        <div className="mt-5 border-b border-border pb-6">
          <p className="font-display text-xs uppercase tracking-[0.2em] text-accent flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5" />
            {type.name}{category && ` · ${category.name}`}{subcategory && ` · ${subcategory.name}`}
          </p>
          <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
            {hierarchySeoCopy(type, category, subcategory, family, products).heading}
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {family?.custom_ai_prompt_override || hierarchySeoCopy(type, category, subcategory, family, products).description}
          </p>
        </div>

        {/* Child Taxonomy Navigation */}
        {(childCategories.length > 0 || childSubcategories.length > 0 || childFamilies.length > 0) && (
          <div className="mt-6">
            <h2 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Explore Related Pages
            </h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {childCategories.map((c) => (
                <Link
                  key={c.id}
                  to={`/${type.slug}/${c.slug}`}
                  className="rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:border-primary hover:text-primary transition shrink-0"
                >
                  {c.name}
                </Link>
              ))}
              {childSubcategories.map((s) => (
                <Link
                  key={s.id}
                  to={`/${type.slug}/${category.slug}/${s.slug}`}
                  className="rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:border-primary hover:text-primary transition shrink-0"
                >
                  {s.name}
                </Link>
              ))}
              {childFamilies.map((f) => {
                const parentPath = subcategory
                  ? `/${type.slug}/${category.slug}/${subcategory.slug}`
                  : `/${type.slug}/${category.slug}`;
                return (
                  <Link
                    key={f.id}
                    to={`${parentPath}/${f.slug}`}
                    className="rounded-full border border-border bg-accent/10 px-3.5 py-1.5 text-xs font-medium text-primary hover:bg-accent/25 transition shrink-0"
                  >
                    {f.name} Collection
                  </Link>
                );
              })}
            </div>
          </div>
        )}

        {/* Collection details for Family Groups */}
        {family && (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {colors.length > 0 && (
              <div className="rounded-xl border border-border bg-card p-4">
                <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Available Colours
                </h3>
                <p className="mt-1 text-sm font-medium text-foreground">
                  {colors.join(" · ")}
                </p>
              </div>
            )}
            {finishes.length > 0 && (
              <div className="rounded-xl border border-border bg-card p-4">
                <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Available Finishes
                </h3>
                <p className="mt-1 text-sm font-medium text-foreground">
                  {finishes.join(" · ")}
                </p>
              </div>
            )}
            <div className="rounded-xl border border-border bg-card p-4">
              <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Specifications
              </h3>
              <p className="mt-1 text-sm font-medium text-foreground">
                Abuja Stock · Premium Import
              </p>
            </div>
          </div>
        )}

        {/* Products Grid */}
        <div className="mt-8">
          <div className="flex items-baseline justify-between border-b border-border pb-3">
            <h2 className="font-display text-lg font-semibold text-foreground">
              Products ({products.length})
            </h2>
            <span className="text-xs text-muted-foreground">
              Showing premium matching assets
            </span>
          </div>

          {products.length === 0 ? (
            <div className="mt-10 rounded-xl border border-dashed border-border p-12 text-center bg-card/40">
              <p className="text-sm text-muted-foreground">
                No active products in this catalog level yet.
              </p>
              <Link
                to="/"
                className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
              >
                Go to Home Catalogue <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          ) : (
            <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {products.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
