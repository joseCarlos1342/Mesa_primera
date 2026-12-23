import { type JSX } from "react";

export function Card({
  className,
  title,
  children,
  href,
}: {
  className?: string;
  title: string;
  children: React.ReactNode;
  href: string;
}): JSX.Element {
  const [destination, fragment = ""] = href.split(/#(.*)/s);
  const [path, query] = destination.split(/\?(.*)/s);
  const params = new URLSearchParams(query);
  params.set("utm_source", "create-turbo");
  params.set("utm_medium", "basic");
  params.set("utm_campaign", "create-turbo");

  return (
    <a
      className={className}
      href={`${path}?${params}${fragment && `#${fragment}`}`}
      rel="noopener noreferrer"
      target="_blank"
    >
      <h2>
        {title} <span>-&gt;</span>
      </h2>
      <p>{children}</p>
    </a>
  );
}
