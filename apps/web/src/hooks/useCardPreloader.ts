"use client"

import { useEffect } from 'react'

const SUITS = ['oros', 'copas', 'espadas', 'bastos'] as const;
const VALUES = [1, 2, 3, 4, 5, 6, 7] as const;

let preloaded = false;

export function useCardPreloader() {
  useEffect(() => {
    if (preloaded) return;

    for (const suit of SUITS) {
      for (const value of VALUES) {
        const src = `/cards/${value.toString().padStart(2, '0')}-${suit}.webp?v=4`;
        const img = new Image();
        img.src = src;
      }
    }

    const back = new Image();
    back.src = '/cards/dorso.svg';
    preloaded = true;
  }, []);
}
