import { createContext, useContext, type ReactNode } from "react";

const PhotoContext = createContext<{ image: string; position?: string | undefined } | null>(null);

/**
 * Wraps a service page so its hero sits on a photo that runs behind the top of
 * the form, then fades into a soft blue-to-warm tint instead of plain white.
 */
export function PhotoBackdrop({
  image,
  position,
  children,
}: {
  image: string;
  position?: string | undefined;
  children: ReactNode;
}) {
  return (
    <PhotoContext.Provider value={{ image, position }}>
      <div className="relative isolate bg-[linear-gradient(180deg,#e8f0fc_0%,#f1eefb_45%,#fcefe5_100%)]">
        {children}
      </div>
    </PhotoContext.Provider>
  );
}

export function PageHero({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  const photo = useContext(PhotoContext);

  if (photo) {
    return (
      <section className="relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 -bottom-40 -z-10 overflow-hidden md:-bottom-48"
        >
          <img
            src={photo.image}
            alt=""
            className="h-full w-full object-cover"
            style={photo.position ? { objectPosition: photo.position } : undefined}
          />
          <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(8,33,77,0.86)_0%,rgba(8,33,77,0.72)_55%,rgba(8,33,77,0.35)_78%,rgba(232,240,252,0)_100%)]" />
          <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-b from-transparent to-[#e8f0fc]" />
        </div>
        <div className="container-page py-16 md:py-20">
          {eyebrow ? (
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#ffb48f]">{eyebrow}</p>
          ) : null}
          <h1 className="mt-4 max-w-3xl text-3xl font-extrabold leading-tight text-white md:text-5xl">
            {title}
          </h1>
          {description ? (
            <p className="mt-5 max-w-2xl text-base leading-relaxed text-white/85 md:text-lg">
              {description}
            </p>
          ) : null}
          {children ? (
            <div className="mt-8 text-white/90 [&_.text-muted-foreground]:text-white/90 [&_.text-orange]:text-[#ffb48f]">
              {children}
            </div>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section className="border-b border-border bg-navy-tint">
      <div className="container-page py-16 md:py-20">
        {eyebrow ? (
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-orange">{eyebrow}</p>
        ) : null}
        <h1 className="mt-4 max-w-3xl text-3xl font-extrabold leading-tight md:text-5xl">
          {title}
        </h1>
        {description ? (
          <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted-foreground md:text-lg">
            {description}
          </p>
        ) : null}
        {children ? <div className="mt-8">{children}</div> : null}
      </div>
    </section>
  );
}

export function Prose({ children }: { children: ReactNode }) {
  return (
    <div className="container-page section-y">
      <div className="max-w-3xl space-y-6 text-base leading-relaxed text-muted-foreground [&_h2]:pt-4 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:md:text-2xl [&_li]:pl-1 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5 [&_h2]:text-navy [&_strong]:text-navy [&_a]:font-semibold [&_a]:text-navy [&_a]:underline [&_a]:underline-offset-4">
        {children}
      </div>
    </div>
  );
}

export function Disclaimer({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-orange/30 bg-orange-tint p-5">
      <p className="text-sm font-medium leading-relaxed text-navy">{children}</p>
    </div>
  );
}
