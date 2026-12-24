import { nextJsConfig } from "@repo/eslint-config/next";

/** @type {import("eslint").Linter.Config[]} */
export default [
  ...nextJsConfig,
  { ignores: ["**/.stryker-tmp/**"] },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "react/no-unescaped-entities": "off",
      "@next/next/no-img-element": "off",
      "react-hooks/exhaustive-deps": "warn",
      "@typescript-eslint/no-unused-vars": ["warn", {
        "argsIgnorePattern": "^_",
        "varsIgnorePattern": "^_",
        "destructuredArrayIgnorePattern": "^_"
      }]
    }
  },
  // Dual-UI: la PWA del jugador y el panel admin no se importan entre sí.
  // Lo compartido va en src/components/ui, src/lib o packages/.
  {
    files: ["src/app/(player)/**", "src/components/player/**"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          group: ["**/(admin)/**", "@/app/(admin)/**", "@/components/admin", "@/components/admin/**", "**/components/admin/**"],
          message: "Dual-UI: la interfaz del jugador no importa código del admin. Mueve lo compartido a src/components/ui o src/lib.",
        }],
      }],
    },
  },
  {
    files: ["src/app/(admin)/**", "src/components/admin/**"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          group: ["**/(player)/**", "@/app/(player)/**", "@/components/player", "@/components/player/**", "**/components/player/**"],
          message: "Dual-UI: el panel admin no importa código del jugador. Mueve lo compartido a src/components/ui o src/lib.",
        }],
      }],
    },
  }
];
