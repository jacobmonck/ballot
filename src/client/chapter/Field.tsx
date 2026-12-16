import type { ReactNode } from "react";

export function ErrorText({ id, children }: { id?: string; children: ReactNode }) {
  return children ? (
    <p id={id} role="alert" className="mt-2 font-normal text-alert">
      {children}
    </p>
  ) : null;
}

// A labelled form field with its help text and problem tied to the input for screen readers.
export function Field({
  name,
  label,
  help,
  optional,
  problem,
  children,
}: {
  name: string;
  label: string;
  help?: string;
  optional?: boolean;
  problem?: string;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => ReactNode;
}) {
  const id = `field-${name}`;
  const described = [help && `${id}-help`, problem && `${id}-problem`].filter(Boolean).join(" ");

  return (
    <div>
      <label htmlFor={id} className="type-headline block">
        {label} {optional && <span className="type-caption font-normal text-chalk">Optional</span>}
      </label>
      {help && (
        <p id={`${id}-help`} className="mt-0.5 text-chalk">
          {help}
        </p>
      )}
      <div className="mt-2">
        {children({
          id,
          ...(described && { "aria-describedby": described }),
          ...(problem && { "aria-invalid": true }),
        })}
      </div>
      <ErrorText id={`${id}-problem`}>{problem}</ErrorText>
    </div>
  );
}

// The page frame shared by every screen for one person at a time.
export function Narrow({ children }: { children: ReactNode }) {
  return <main className="mx-auto min-h-dvh max-w-md px-6 pt-12 pb-16">{children}</main>;
}
