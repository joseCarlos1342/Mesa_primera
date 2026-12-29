"use client";

import { Search } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition, useState, useEffect } from "react";
import { Input } from "./ui/field";

export function UserSearch() {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [query, setQuery] = useState(searchParams.get("q") || "");

  useEffect(() => {
    if (query === (searchParams.get("q") ?? "")) return;
    const timer = setTimeout(() => {
      startTransition(() => {
        const params = new URLSearchParams(searchParams.toString());
        params.delete("pagina");
        if (query) {
          params.set("q", query);
        } else {
          params.delete("q");
        }
        const search = params.toString();
        router.replace(search ? `${pathname}?${search}` : pathname);
      });
    }, 300); // 300ms debounce

    return () => clearTimeout(timer);
  }, [query, searchParams, pathname, router]);

  return (
    <Input
      leading={<Search className={isPending ? "animate-pulse" : undefined} />}
      type="search"
      aria-label="Buscar usuario"
      placeholder="Buscar nombre o teléfono..."
      className="md:w-64"
      value={query}
      onChange={(e) => setQuery(e.target.value)}
    />
  );
}
