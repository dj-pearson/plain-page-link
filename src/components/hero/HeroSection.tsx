/**
 * The opening of the landing page and nine marketing pages: a street sign
 * (US-161). Plain markup, so the headline is in the first HTML and nothing
 * moves. It replaced an animated 3D scene that downloaded an animation library
 * and showed an invented agent with invented sales.
 */
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SamplePage } from './SamplePage';

interface HeroSectionProps {
  title: string;
  subtitle: string;
  description: string;
  primaryCta: { text: string; href: string };
  secondaryCta: { text: string; href: string };
}

const BUTTON =
  'inline-flex min-h-[52px] items-center justify-center gap-2 rounded-lg px-6 text-center text-base focus-visible:ring-white focus-visible:ring-offset-brand-600';

export function HeroSection({
  title,
  subtitle,
  description,
  primaryCta,
  secondaryCta,
}: HeroSectionProps) {
  return (
    <section className="bg-brand-600 p-2 text-white sm:p-4 lg:p-5">
      {/* The white line inside the edge of a sign. */}
      <div className="rounded-2xl border-[3px] border-white px-5 pt-9 sm:px-10 sm:pt-12 lg:border-4 lg:px-16">
        <div className="mx-auto grid max-w-6xl items-end gap-10 lg:grid-cols-[1.35fr_1fr]">
          <div className="self-center pb-0 lg:pb-14">
            <h1 className="text-balance text-[2.75rem] font-black leading-[1.02] sm:text-6xl xl:text-[4.75rem]">
              {title}
            </h1>
            <p className="mt-6 max-w-xl text-xl font-semibold leading-snug sm:text-2xl">
              {subtitle}
            </p>
            <p className="mt-4 max-w-[60ch] text-base leading-relaxed text-brand-100 sm:text-lg">
              {description}
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <Link
                to={primaryCta.href}
                className={`${BUTTON} bg-white font-black text-brand-600 hover:bg-brand-50`}
              >
                {primaryCta.text}
                <ArrowRight className="h-5 w-5 shrink-0" aria-hidden="true" />
              </Link>
              <a
                href={secondaryCta.href}
                className={`${BUTTON} border-2 border-white font-bold text-white hover:bg-brand-700`}
              >
                {secondaryCta.text}
              </a>
            </div>
          </div>
          <SamplePage />
        </div>
      </div>
    </section>
  );
}
