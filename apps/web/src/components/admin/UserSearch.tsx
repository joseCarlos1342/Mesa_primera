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

  const raw = searchParams.get("q") || "";
  const legacy = !searchParams.has("device") && raw.trim().toLowerCase() === "fraud";
  const current = legacy ? "" : raw;
  const [query, setQuery] = useState(current);

  useEffect(() => {
    if (query === current) return;
    const timer = setTimeout(() => {
      startTransition(() => {
        const params = new URLSearchParams(searchParams.toString());
        params.delete("before");
        params.delete("at");
        if (legacy) params.set("device", "shared");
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
  }, [query, current, legacy, searchParams, pathname, router]);

  return (
    <Input
      leading={<Search className={isPending ? "animate-pulse" : undefined} />}
      type="search"
      maxLength={160}
      aria-label="Buscar usuario"
      placeholder="Nombre, @apodo o teléfono"
      className="md:w-64"
      value={query}
      onChange={(e) => setQuery(e.target.value)}
    />
  );
}
