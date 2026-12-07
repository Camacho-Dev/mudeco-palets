import Link from "next/link";
import { BrandLogo } from "@/components/logo";
import { STORE_HOURS, storeWhatsApp } from "@/lib/store-info";
import { STORE_CATEGORIES, STORE_SOCIAL, formatStoreCategory } from "@/lib/store-brand";
import { ShieldCheck, Truck, CreditCard, Ruler } from "lucide-react";
import { getStoreCategories } from "@/lib/store";

const formatCategory = formatStoreCategory;

export async function StoreFooter({
  company,
}: {
  company: {
    name: string;
    slogan: string;
    phone: string;
    email: string;
    address: string;
    taxId?: string | null;
  };
}) {
  // Solo categorías con piezas activas, en el orden de la tienda
  const withProducts = new Set(await getStoreCategories());
  const footerCategories =
    withProducts.size > 0
      ? [
          ...STORE_CATEGORIES.filter((c) => withProducts.has(c)),
          ...[...withProducts].filter(
            (c) => !(STORE_CATEGORIES as readonly string[]).includes(c),
          ),
        ]
      : [...STORE_CATEGORIES];

  const wa = storeWhatsApp(company.phone);

  return (
    <footer className="mt-auto border-t border-white/[0.08] bg-[#0f0f0f] text-white">
      <div className="mx-auto grid w-full max-w-[1920px] gap-12 px-4 py-16 sm:px-8 md:grid-cols-2 lg:grid-cols-4 lg:px-12 xl:px-16 2xl:px-20">
        <div>
          <BrandLogo
            width={160}
            height={135}
            className="mb-6 h-[5.5rem] w-auto"
          />
          <p className="mt-2 max-w-xs text-sm leading-relaxed text-white/55">
            {company.slogan}. Diseño, creatividad y sostenibilidad en cada
            detalle.
          </p>
          <div className="mt-5 flex flex-wrap gap-3 text-sm">
            <a
              href={STORE_SOCIAL.facebook}
              target="_blank"
              rel="noreferrer"
              className="text-white/60 transition hover:text-white"
            >
              Facebook
            </a>
            <a
              href={STORE_SOCIAL.instagram}
              target="_blank"
              rel="noreferrer"
              className="text-white/60 transition hover:text-white"
            >
              Instagram
            </a>
            <a
              href={STORE_SOCIAL.tiktok}
              target="_blank"
              rel="noreferrer"
              className="text-white/60 transition hover:text-white"
            >
              TikTok
            </a>
          </div>
        </div>
        <div>
          <p className="mb-4 text-[0.65rem] font-semibold tracking-[0.18em] text-white/70 uppercase">
            Navegación
          </p>
          <ul className="space-y-3 text-sm text-white/70">
            <li>
              <Link href="/" className="transition hover:text-white">
                Inicio
              </Link>
            </li>
            <li>
              <Link href="/catalogo" className="transition hover:text-white">
                Catálogo
              </Link>
            </li>
            <li>
              <Link href="/nosotros" className="transition hover:text-white">
                Nosotros
              </Link>
            </li>
            <li>
              <Link href="/contacto" className="transition hover:text-white">
                Contáctanos
              </Link>
            </li>
          </ul>
        </div>
        <div>
          <p className="mb-4 text-[0.65rem] font-semibold tracking-[0.18em] text-white/70 uppercase">
            Categorías
          </p>
          <ul className="space-y-2 text-sm text-white/70">
            {footerCategories.map((cat) => (
              <li key={cat}>
                <Link
                  href={`/catalogo?cat=${encodeURIComponent(cat)}`}
                  prefetch={false}
                  className="transition hover:text-white"
                >
                  {formatCategory(cat)}
                </Link>
              </li>
            ))}
            <li className="pt-1">
              <Link
                href="/catalogo"
                className="text-brand-gold transition hover:text-white"
              >
                Ver todas →
              </Link>
            </li>
          </ul>
        </div>
        <div>
          <p className="mb-4 text-[0.65rem] font-semibold tracking-[0.18em] text-white/70 uppercase">
            Contacto
          </p>
          <ul className="space-y-3 text-sm text-white/70">
            <li>
              <a
                href={wa}
                target="_blank"
                rel="noreferrer"
                className="transition hover:text-white"
              >
                {company.phone}
              </a>
            </li>
            <li>
              <a
                href={`mailto:${company.email}`}
                className="transition hover:text-white"
              >
                {company.email}
              </a>
            </li>
            <li className="leading-relaxed text-white/50">{company.address}</li>
          </ul>
          <a
            href={wa}
            target="_blank"
            rel="noreferrer"
            className="mt-6 inline-flex w-full items-center justify-center border border-brand-gold/55 px-4 py-3.5 text-[0.68rem] font-semibold tracking-[0.14em] text-brand-gold uppercase transition duration-300 hover:bg-brand-gold hover:text-[#0a0a0a]"
          >
            Escríbenos por WhatsApp
          </a>
          <p className="mt-6 text-[0.65rem] font-semibold tracking-[0.18em] text-white/70 uppercase">
            Horario
          </p>
          <ul className="mt-2 space-y-1 text-sm text-white/60">
            {STORE_HOURS.map((h) => (
              <li key={h.day}>
                {h.day}: {h.hours}
              </li>
            ))}
          </ul>
        </div>
      </div>
      {/* Franja de Confianza y Métodos de Pago */}
      <div className="border-t border-white/[0.08] bg-[#0c0c0c] py-8">
        <div className="mx-auto w-full max-w-[1920px] px-4 sm:px-8 lg:px-12 xl:px-16 2xl:px-20">
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div className="flex items-start gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-gold/10 text-brand-gold border border-brand-gold/25">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <div>
                <p className="font-semibold text-white uppercase tracking-wider text-[0.68rem]">
                  Garantía de Calidad
                </p>
                <p className="mt-1 text-white/50 text-[0.72rem] leading-relaxed">
                  Madera de pino 100% curada contra humedad y plagas. Ensamble reforzado para décadas de uso.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-gold/10 text-brand-gold border border-brand-gold/25">
                <Truck className="h-4 w-4" />
              </span>
              <div>
                <p className="font-semibold text-white uppercase tracking-wider text-[0.68rem]">
                  Envíos a Domicilio
                </p>
                <p className="mt-1 text-white/50 text-[0.72rem] leading-relaxed">
                  Entrega coordinada en Santo Domingo y envíos a todo el territorio nacional.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-gold/10 text-brand-gold border border-brand-gold/25">
                <CreditCard className="h-4 w-4" />
              </span>
              <div>
                <p className="font-semibold text-white uppercase tracking-wider text-[0.68rem]">
                  Transferencias & Pagos
                </p>
                <p className="mt-1 text-white/50 text-[0.72rem] leading-relaxed">
                  Banco Popular, Banreservas, BHD, APAP, Banesco y pago contra entrega / en taller coordinado.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-gold/10 text-brand-gold border border-brand-gold/25">
                <Ruler className="h-4 w-4" />
              </span>
              <div>
                <p className="font-semibold text-white uppercase tracking-wider text-[0.68rem]">
                  Diseño a la Medida
                </p>
                <p className="mt-1 text-white/50 text-[0.72rem] leading-relaxed">
                  ¿Viste un modelo en fotos o Pinterest? Envíanos tus medidas para cotizarte sin compromiso.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="border-t border-white/[0.08] bg-[#0a0a0a]">
        <div className="mx-auto flex w-full max-w-[1920px] flex-col items-center gap-4 px-4 pt-5 pb-20 sm:pb-5 text-[0.7rem] tracking-wide text-white/60 sm:px-8 md:flex-row md:justify-between lg:px-12 xl:px-16 2xl:px-20">
          <p className="text-center md:text-left">
            © {new Date().getFullYear()} {company.name} ·{" "}
            {company.taxId ? `RNC ${company.taxId}` : "República Dominicana"} · Todos los derechos
            reservados ·{" "}
            <Link href="/privacidad" className="hover:text-white transition">
              Privacidad
            </Link>{" "}
            ·{" "}
            <Link href="/terminos" className="hover:text-white transition">
              Términos
            </Link>
          </p>

          {/* Créditos del desarrollador */}
          <div className="group flex items-center gap-3 rounded-full border border-white/[0.08] bg-white/[0.02] py-1.5 pl-1.5 pr-4 transition duration-300 hover:border-brand-gold/40 hover:bg-brand-gold/[0.04]">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-[#e4c284] via-brand-gold to-[#8a6a34] font-serif text-[0.68rem] font-bold tracking-tight text-[#0a0a0a] shadow-[0_0_0_3px_rgba(201,161,90,0.12)] transition duration-300 group-hover:shadow-[0_0_0_4px_rgba(201,161,90,0.22)]"
            >
              BC
            </span>
            <span className="flex flex-col leading-tight">
              <span className="text-[0.56rem] font-semibold uppercase tracking-[0.22em] text-white/60">
                Diseño &amp; Desarrollo
              </span>
              <span className="text-[0.78rem] font-semibold tracking-wide text-white/85 transition group-hover:text-[#e4c284]">
                Brayan Camacho
                <span className="ml-1.5 font-normal text-white/60">· Software Developer</span>
              </span>
            </span>
          </div>
        </div>
      </div>
    </footer>
  );
}
